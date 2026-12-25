"use strict";

const { runReadOnlyTransaction } = require("./read-only-transaction");
const logger = require("firebase-functions/logger");
const { FieldValue } = require("firebase-admin/firestore");
const { confirmationErrorCauses } = require("./confirmation-error-causes");
const { PUBLIC_PAGE_DEFINITIONS, publicPageDefinition, publicPagePath } = require("./public-page-contract");
const {
  listNoBuildPageOwners,
  readNoBuildPageOwner,
  readNoBuildPageCapability,
  digest,
  refuse,
} = require("./no-build-page-ownership");
const { pagePublicationTarget } = require("./no-build-page-target");
const { createHash } = require("node:crypto");
const { capturePageSchedule, assertPageScheduleCapture } = require("./no-build-page-schedule-reader");
const { createHomeProviderCapture } = require("./no-build-home-provider-capture");
const {
  capturePageHomeCodeSourcesIfNeeded,
  readCapturedPageHomeCodeSourcesInTransaction,
} = require("./no-build-page-home-code-capture");
const { readPageAuthorityInTransaction } = require("./no-build-page-serving");
const {
  PUBLIC_PAGE_HTML_MAX_BYTES,
  readPublicPageReceipt,
  recoverNoBuildHomeCatalog,
} = require("./no-build-page-recovery");
const { readNoBuildPageContextDecision } = require("./no-build-page-context-decision");
const { projectPublishedCmsSettings } = require("./cms-settings-contract");
const {
  assertReadbackTarget,
  publicReadbackHeaders,
  withinWakeDeadline,
  endedByWake,
  verifyPublicHtml,
  readPublicPostAfterRefresh,
} = require("./no-build-post-recovery");
const {
  postSettingsCoverage,
  readPostSettingsProof,
  readSettingsProofs,
} = require("./no-build-post-settings-confirmation");

const {
  readRenderedRecordSourceReceipt,
  assertRecordSourceBinding,
  assertRenderedRecordSourceBinding,
} = require("./no-build-page-source-binding");
const { settingsProofScope } = require("./settings-proof-scope");
const { claimPageConsumerProof, proofKey, publicationIdentity } = require("./page-consumer-proof");

const { settingsProofTransaction, currentProofs, readSettingsInputs } = require("./settings-proof-transaction");
const {
  publicContextDigest,
  publicContextDigestInRange,
  readPublicContextRevisionInTransaction,
} = require("./public-context-revision");

const MAX_PAGES = 500 + Object.keys(PUBLIC_PAGE_DEFINITIONS).length;
function unavailablePageConsumers(failures, report) {
  const missingPages = [...new Set(failures.map((failure) => failure.pageId))].sort();
  report({
    missingPages: missingPages.filter((id) => typeof id === "string" && publicPageDefinition(id)).slice(0, 8),
    missingPageCount: missingPages.length,
    failures: failures
      .filter((failure) => typeof failure.pageId === "string" && publicPageDefinition(failure.pageId))
      .slice(0, 8)
      .map(({ pageId, error }) => ({ pageId, causes: confirmationErrorCauses(error) })),
  });
  return {
    confirmed: false,
    missingPages,
    failureReason: {
      code: "page_readback_failed",
      causes: confirmationErrorCauses(failures[0].error, { includeSource: false }),
    },
  };
}
async function readPageRows({ firestore, transaction, homeOnly }) {
  if (homeOnly) return [await transaction.get(firestore.doc("cmsPages/home"))].filter((row) => row.exists);
  const rows = await transaction.get(firestore.collection("cmsPages").limit(MAX_PAGES + 1));
  if (rows.size > MAX_PAGES) refuse("The Page settings proof exceeds its bound.");
  return rows.docs;
}
function requiredPages(rows, capability, homeOnly) {
  if (homeOnly) return new Set(["home"]);
  const required = new Set(Object.keys(PUBLIC_PAGE_DEFINITIONS));
  for (const row of rows) if (row.data().published) required.add(row.id);
  // A gated, unowned route has no public settings consumer to prove. Retained
  // owners are still checked below; an owned route can never bypass its fence.
  if (capability?.dataHubReportingVersion !== 1) required.delete("data-hub");
  return required;
}
async function pageProofPrerequisites({ firestore, transaction, rendererSha, homeOnly }) {
  const [rows, deployment, context, capability] = await Promise.all([
    readPageRows({ firestore, transaction, homeOnly }),
    transaction.get(firestore.doc("system/publicDeployment")),
    transaction.get(firestore.doc("system/publicDeployment/contexts/public")),
    readNoBuildPageCapability({ firestore, transaction }),
  ]);
  const required = requiredPages(rows, capability, homeOnly);
  const pointer = deployment.data();
  const publicContext = context.data();
  if (
    !capability?.servingEnabled ||
    capability.rendererSha !== rendererSha ||
    pointer?.activeCommitSha !== rendererSha ||
    !Number.isSafeInteger(pointer.activeGeneration) ||
    pointer.activeGeneration < 1 ||
    publicContext?.schemaVersion !== 1 ||
    !Number.isSafeInteger(publicContext.revision) ||
    publicContext.revision < 1
  ) {
    return { missingPages: [...required].sort(), repairHomeCatalog: false };
  }
  const missing = new Set();
  if (!publicContext.externalInputs?.schedulePacket) {
    missing.add("schedule");
    missing.add("live");
  }
  for (const row of rows) {
    const published = row.data().published;
    if (published && !Object.hasOwn(PUBLIC_PAGE_DEFINITIONS, row.id) && !publicPagePath(row.id, published.metadata))
      missing.add(row.id);
  }
  return { missingPages: [...missing].sort(), repairHomeCatalog: true };
}

async function pageCoverage({
  firestore,
  transaction,
  rendererSha,
  target,
  scheduleCapture,
  readHomeSource,
  homeCodeCapture,
  homeOnly,
}) {
  const [rows, capability] = await Promise.all([
    readPageRows({ firestore, transaction, homeOnly }),
    readNoBuildPageCapability({ firestore, transaction }),
  ]);
  const required = requiredPages(rows, capability, homeOnly);
  const owners = homeOnly
    ? [await readNoBuildPageOwner({ firestore, transaction, pageId: "home" })].filter(({ state }) => state)
    : await listNoBuildPageOwners({ firestore, transaction });
  if (owners.length > MAX_PAGES) refuse();
  const contexts = [];
  const missing = [];
  const unowned = [...required].filter((id) => !owners.some((owner) => owner.state.pageId === id));
  const contextGroups = await readSettingsInputs(unowned, async (id) => {
    const contexts = [];
    if (id === "home") {
      if (!homeCodeCapture) return { missing: id, contexts };
      const home = await readCapturedPageHomeCodeSourcesInTransaction({
        firestore,
        transaction,
        rendererSha,
        target,
        capture: homeCodeCapture,
      });
      const decision = await readNoBuildPageContextDecision({
        firestore,
        transaction,
        path: "/",
        rendererSha,
        target,
        scheduleCapture,
      });
      if (decision.kind !== "context-page") refuse("The current Home frame is unavailable.");
      contexts.push(
        { pageId: id, path: "/", decision: { ...decision, ...home } },
        {
          pageId: id,
          path: "/_home-sources.json",
          decision: { kind: "code-home-sources", receipt: decision.receipt, ...home },
        },
      );
      return { contexts };
    }
    const definition = PUBLIC_PAGE_DEFINITIONS[id];
    const document = rows.find((row) => row.id === id)?.data();
    const metadata = document?.published?.metadata;
    const paths = new Set(
      [
        definition?.path,
        ...(definition?.aliases ?? []),
        ...(metadata?.slug ? [`/${metadata.slug}/`] : []),
        ...(metadata?.previousSlugs ?? []).map((slug) => `/${slug}/`),
      ].filter(Boolean),
    );
    if (!paths.size) return { missing: id, contexts };
    for (const path of paths) {
      try {
        const decision = await readNoBuildPageContextDecision({
          firestore,
          transaction,
          path,
          rendererSha,
          target,
          scheduleCapture,
        });
        if (decision.kind === "pass") return { missing: id, contexts };
        contexts.push({ pageId: id, path, decision });
      } catch (error) {
        if (error.status !== 409) throw error;
        return { missing: id, contexts };
      }
    }
    return { contexts };
  });
  for (const group of contextGroups) {
    contexts.push(...group.contexts);
    if (group.missing) missing.push(group.missing);
  }
  const rosterDigest = digest(
    rows
      .map((row) => ({
        id: row.id,
        published: row.data().published ?? null,
        visible: row.data().publiclyVisible ?? row.data().status === "published",
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  );
  const owned = await readSettingsInputs(owners, async ({ state }) => {
    const authority = await readPageAuthorityInTransaction({ firestore, transaction, state, rendererSha, target });
    if (state.visible)
      return {
        pageId: state.pageId,
        rendered: await require("./no-build-page-render-context").assertNoBuildPageContextInTransaction({
          firestore,
          transaction,
          pageId: state.pageId,
          rendererSha,
          nextDocument: authority.document,
          target,
          scheduleCapture,
        }),
        ...(state.pageId === "home"
          ? {
              home: await require("./no-build-home-ownership").readHomeSourcesInTransaction({
                firestore,
                transaction,
                state,
                rendererSha,
                readHomeSource,
                homeCodeCapture,
                target,
              }),
            }
          : {}),
      };
    return null;
  });
  const ownedContexts = owned.filter(Boolean);
  return { owners, contexts, ownedContexts, missing: [...new Set(missing)].sort(), rosterDigest };
}

// A Location header resolves against the URL that was requested, as a browser
// resolves it; the Page decision's location is site-relative.
function sameDestination(location, expected, requested) {
  if (typeof location !== "string" || typeof expected !== "string") return false;
  try {
    const actual = new URL(location, requested);
    return actual.origin === new URL(requested).origin && actual.href === new URL(expected, requested).href;
  } catch {
    return false;
  }
}

async function readContextReceipt({
  path,
  decision,
  target,
  headers,
  fetchPublic,
  signal = AbortSignal.timeout(10_000),
}) {
  const expected = decision.receipt;
  const response = await readPublicPostAfterRefresh(`${target.origin}${path}`, fetchPublic, signal, headers);
  const contentRedirectUrl =
    path !== "/_home-sources.json" && decision.renderContext?.page?.contentLinkMode === "custom"
      ? new URL(decision.renderContext.page.contentLinkUrl).href
      : null;
  const status = decision.kind === "redirect" ? 308 : decision.kind === "gone" ? 410 : contentRedirectUrl ? 302 : 200;
  try {
    // The public Worker's hand-picked legacy table answers some former routes
    // before the CMS Page path (site/src/lib/legacy-redirects.ts, #3450). That
    // redirect carries no Page context, so it cannot be stale. Accept it only
    // when it sends readers to the same destination as the Page decision.
    if (
      decision.kind === "redirect" &&
      response.status === 301 &&
      !response.headers.has("x-njpbs-content-source") &&
      sameDestination(response.headers.get("location"), decision.location, `${target.origin}${path}`)
    ) {
      return { path, identity: expected, bodyDigest: null, legacyRedirect: true };
    }
    if (decision.kind === "code-home-sources") {
      if (
        response.status !== 200 ||
        response.headers.get("cache-control") !== "no-store" ||
        response.headers.get("x-njpbs-content-source") !== "assets" ||
        !response.headers.get("content-type")?.startsWith("application/json")
      )
        refuse("The CODE Home catalog is unavailable.");
      const chunks = [];
      const bodyDigest = await verifyPublicHtml(response, 2 * 1024 * 1024, false, (chunk) =>
        chunks.push(Buffer.from(chunk)),
      );
      if (digest(JSON.parse(Buffer.concat(chunks).toString("utf8"))) !== digest(decision.homeSources)) {
        refuse("The public CODE Home catalog differs from the captured source.");
      }
      return { path, identity: expected, bodyDigest, codeSource: decision.codeSource };
    }
    if (
      response.status !== status ||
      response.headers.get("cache-control") !== "no-store" ||
      response.headers.get("x-njpbs-content-source") !== "cms-page-context" ||
      response.headers.get("x-njpbs-renderer-sha") !== expected.rendererSha ||
      response.headers.get("x-njpbs-context-sha256") !== expected.contextDigest ||
      response.headers.get("x-njpbs-public-context-revision") !== String(expected.contextRevision) ||
      response.headers.get("x-njpbs-code-generation") !== String(expected.codeGeneration) ||
      response.headers.get("x-njpbs-page-path") !== expected.path ||
      response.headers.get("x-njpbs-source-version") !==
        (expected.sourceVersion === undefined ? null : String(expected.sourceVersion)) ||
      response.headers.has("x-njpbs-publication-operation") ||
      (status === 308 && response.headers.get("location") !== decision.location) ||
      (status === 302 &&
        (response.headers.get("location") !== contentRedirectUrl ||
          response.headers.get("x-robots-tag") !== "noindex, nofollow")) ||
      (status === 200 &&
        !response.headers
          .get("content-type")
          ?.startsWith(path === "/_home-sources.json" ? "application/json" : "text/html"))
    )
      refuse("Page context receipt is unavailable.");
    const bodyDigest =
      status === 200
        ? await verifyPublicHtml(
            response,
            path === "/_home-sources.json" ? 2 * 1024 * 1024 : PUBLIC_PAGE_HTML_MAX_BYTES,
            path !== "/_home-sources.json",
          )
        : null;
    const rendered = [200, 302].includes(status) ? readRenderedRecordSourceReceipt(response) : null;
    if (rendered) assertRecordSourceBinding(rendered, decision.renderContext);
    const schedule = decision.renderContext?.schedule;
    const scheduleReceiptDigest =
      schedule && createHash("sha256").update(JSON.stringify(schedule.receipt)).digest("hex");
    if (scheduleReceiptDigest && response.headers.get("x-njpbs-schedule-receipt-sha256") !== scheduleReceiptDigest) {
      refuse("The rendered Schedule/Live packet differs.");
    }
    return {
      path,
      identity: expected,
      bodyDigest,
      ...(rendered ?? {}),
      ...(scheduleReceiptDigest ? { scheduleReceiptDigest } : {}),
    };
  } finally {
    await response.body?.cancel().catch(() => {});
  }
}

/** A subset never acknowledges the family. Committed and unowned frames use
 * current authority; Schedule/Live require their sealed packet capture. */
async function confirmNoBuildPageSettings({
  firestore,
  operationId,
  target,
  headers = {},
  fetchPublic = fetch,
  now = Date.now,
  deadline = now() + 45_000,
  currentCodeRequest,
  log = logger,
  fetchPurge,
  purgeConfig,
}) {
  target = pagePublicationTarget({ firestore, target: assertReadbackTarget(firestore, target) });
  headers = publicReadbackHeaders(target, headers);
  if (!/^[A-Za-z0-9]{20}$/.test(operationId ?? "")) refuse();
  const queue = (await firestore.doc(`cmsPublishQueue/${operationId}`).get()).data();
  if (
    queue?.transport !== "public-context-no-build-v1" ||
    !(queue.settingsPublication || queue.libraryCardPublication || queue.recordPublication)
  )
    return { confirmed: false };
  if (queue.status === "cancelled") return { confirmed: false };
  if (queue.libraryCardPublication) {
    const accepted = await require("./no-build-library-card-publication")
      .readLibraryCardPublication({ firestore, operationId: queue.libraryCardPublication.originalOperationId })
      .catch((error) => {
        if (error.code === "library_card_publication_replaced") return null;
        throw error;
      });
    if (!accepted || accepted.ref.id !== operationId) return { confirmed: false };
  }
  if (queue.recordPublication) {
    const accepted = await require("./no-build-record-publication")
      .readRecordPublication({ firestore, operationId: queue.recordPublication.originalOperationId })
      .catch((error) => {
        if (error.code === "record_publication_replaced") return null;
        throw error;
      });
    if (!accepted || accepted.ref.id !== operationId) return { confirmed: false };
  }
  const identity = queue.settingsPublication ?? queue.libraryCardPublication ?? queue.recordPublication;
  if (
    !/^[a-f0-9]{40}$/.test(identity.rendererSha ?? "") ||
    !Number.isSafeInteger(identity.contextRevision) ||
    identity.contextRevision < 1 ||
    !/^[a-f0-9]{64}$/.test(identity.contextDigest ?? "")
  ) {
    return { confirmed: false, missingPages: Object.keys(PUBLIC_PAGE_DEFINITIONS).sort() };
  }
  if (
    /^[a-f0-9]{40}$/.test(identity.rendererSha ?? "") &&
    Number.isSafeInteger(identity.contextRevision) &&
    identity.contextRevision > 0 &&
    /^[a-f0-9]{64}$/.test(identity.contextDigest ?? "") &&
    ["pages", "home", "posts"].every((name) => {
      const receipt = queue.consumerReceipts?.[name];
      return (
        receipt?.rendererSha === identity.rendererSha &&
        receipt.contextRevision === identity.contextRevision &&
        receipt.contextDigest === identity.contextDigest &&
        Number.isFinite(receipt.verifiedAt) &&
        receipt.verifiedAt > 0
      );
    })
  )
    return { confirmed: true };
  if (now() >= deadline) return { confirmed: false };
  const proof = await claimPageConsumerProof({ firestore, operationId, identity, now, deadline, log });
  if (!proof) return { confirmed: false };
  let result,
    failureReason,
    waitingForInputs = false,
    continuingPosts = false,
    wakeEnded = false;
  const reports = [];
  const steps = stepTimes(now);
  try {
    const outcome = await provePageConsumers({
      firestore,
      operationId,
      queue,
      identity,
      target,
      headers,
      fetchPublic,
      now,
      deadline,
      currentCodeRequest,
      report: (entry) => reports.push(entry),
      proof,
      fetchPurge,
      purgeConfig,
      startStep: steps.start,
    });
    ({ waitingForInputs = false, continuingPosts = false, wakeEnded = false, failureReason, ...result } = outcome);
    if (!result.confirmed && !continuingPosts && !wakeEnded && !waitingForInputs && (await proof.sourceMoved())) {
      wakeEnded = true;
      return { confirmed: false };
    }
    for (const entry of reports) log.warn("Page consumer confirmation is unavailable", entry);
    if (!result.confirmed && !continuingPosts && !wakeEnded) {
      const missingPageCount = result.missingPages?.length ?? 0;
      const missingPostCount = result.missingPosts?.length ?? 0;
      if (!failureReason && missingPageCount) failureReason = { code: "page_coverage_incomplete" };
      if (!failureReason && missingPostCount) failureReason = { code: "post_coverage_incomplete" };
      log.warn("Page consumer confirmation incomplete", { operationId, missingPageCount, missingPostCount });
    }
    return result;
  } catch (error) {
    // The last check refused, so a saved Page can be the reason: the next run reads each Page again.
    if (!endedByWake(error)) proof.recordPageCheckpoint(null);
    // A database step that the wake's deadline cuts spends no attempt, like a public read (#1208). Nor does a run
    // whose shared state moved under it (#2116).
    if (endedByWake(error) || (await proof.sourceMoved())) {
      wakeEnded = true;
      return { confirmed: false };
    }
    for (const entry of reports) log.warn("Page consumer confirmation is unavailable", entry);
    log.warn("Page consumer confirmation refused", { operationId, causes: confirmationErrorCauses(error) });
    failureReason = { code: "confirmation_error", causes: confirmationErrorCauses(error, { includeSource: false }) };
    throw error;
  } finally {
    steps.start("end");
    log.info?.("Site update check", { operationId, confirmed: result?.confirmed === true, seconds: steps.seconds });
    await proof.finish(result?.confirmed === true, {
      waitingForInputs,
      continuingPosts,
      wakeEnded,
      failureReason,
      missingPosts: result?.missingPosts,
    });
  }
}

/** The seconds that each step of one run took, in order. A run that ends early shows the step that it ended in. */
function stepTimes(now) {
  const seconds = {};
  let current,
    since = now();
  return {
    start(name) {
      const time = now();
      if (current) seconds[current] = Math.round((time - since) / 100) / 10;
      current = name;
      since = time;
    },
    seconds,
  };
}

async function provePageConsumers({
  firestore,
  operationId,
  queue,
  identity,
  target,
  headers,
  fetchPublic,
  now,
  deadline,
  currentCodeRequest,
  report,
  proof,
  fetchPurge,
  purgeConfig,
  startStep,
}) {
  startStep("prepare");
  const { homeOnly, showsPost } = settingsProofScope(queue);
  const wakeIsOver = (error) => endedByWake(error) || now() >= deadline;
  // Known missing runtime, packet or roster inputs cannot be repaired by
  // repeatedly reading the full CODE object. Recheck cheap authority each tick.
  const prerequisites = await runReadOnlyTransaction(firestore, (transaction) =>
    pageProofPrerequisites({
      firestore,
      transaction,
      rendererSha: identity.rendererSha,
      homeOnly,
    }),
  );
  if (!prerequisites.missingPages.length && now() < deadline) {
    // Waiting for runtime or packet inputs must not evict every Post each tick.
    // Purge before the Home catalog repair's first public read when ready.
    await require("./no-build-post-recovery").purgePublicHome({ target, fetchPurge, purgeConfig });
  }
  if (prerequisites.repairHomeCatalog && now() < deadline) {
    // The owned picker can still progress while another Page input is missing.
    // Catalog repair never acknowledges the settings family by itself.
    try {
      await recoverNoBuildHomeCatalog({ firestore, target, headers, fetchPublic, now, deadline });
    } catch (error) {
      if (endedByWake(error)) return { confirmed: false, wakeEnded: true };
      return {
        ...unavailablePageConsumers([{ pageId: "home", error }], report),
        waitingForInputs: prerequisites.missingPages.length > 0,
      };
    }
  }
  if (prerequisites.missingPages.length)
    return { confirmed: false, missingPages: prerequisites.missingPages, waitingForInputs: true };
  if (now() >= deadline) return { confirmed: false, wakeEnded: true };
  let codeCapture;
  let postProofs = [];
  const readPostCoverage = () =>
    withinWakeDeadline(deadline - now(), () =>
      runReadOnlyTransaction(firestore, (transaction) => {
        postProofs = [];
        return postSettingsCoverage({
          firestore,
          transaction: settingsProofTransaction(transaction),
          identity,
          target,
          codeCapture,
          showsPost,
          onProof: (postProof) => postProofs.push(postProof),
        });
      }),
    );
  startStep("readPosts");
  let postCoverage = await readPostCoverage();
  if (postCoverage.missingPosts.length) {
    try {
      codeCapture = await require("./no-build-code-post-consumer").captureCodePostConsumers({
        firestore,
        target,
        rendererSha: identity.rendererSha,
        request: currentCodeRequest,
        now,
        deadline,
      });
      postCoverage = await readPostCoverage();
    } catch (error) {
      if (wakeIsOver(error)) return { confirmed: false, wakeEnded: true };
      return { confirmed: false, missingPosts: postCoverage.missingPosts };
    }
  }
  if (postCoverage.missingPosts.length) return { confirmed: false, missingPosts: postCoverage.missingPosts };
  startStep("readPages");
  // Actual CODE and packet IO finish before coverage or the write transaction.
  let scheduleCapture;
  try {
    scheduleCapture = await capturePageSchedule({
      firestore,
      target,
      rendererSha: identity.rendererSha,
      request: currentCodeRequest,
      now,
      deadline,
    });
  } catch (error) {
    if (wakeIsOver(error)) return { confirmed: false, wakeEnded: true };
    return unavailablePageConsumers(
      ["schedule", "live"].map((pageId) => ({ pageId, error })),
      report,
    );
  }
  if (now() >= deadline) return { confirmed: false, wakeEnded: true };
  let homeCodeCapture;
  try {
    homeCodeCapture = await capturePageHomeCodeSourcesIfNeeded({
      firestore,
      target,
      rendererSha: identity.rendererSha,
      request: currentCodeRequest,
      now,
      deadline,
    });
  } catch (error) {
    if (wakeIsOver(error)) return { confirmed: false, wakeEnded: true };
    return unavailablePageConsumers([{ pageId: "home", error }], report);
  }
  const homeCapture = createHomeProviderCapture({ firestore, target, now, deadline });
  const readCoverage = (homeOnly) =>
    runReadOnlyTransaction(firestore, (transaction) =>
      pageCoverage({
        firestore,
        transaction: settingsProofTransaction(transaction),
        rendererSha: identity.rendererSha,
        target,
        scheduleCapture,
        readHomeSource: homeCapture.readHomeSource,
        homeCodeCapture,
        homeOnly,
      }),
    );
  // Only Home reads provider bytes. Capture them, then read every native Page
  // dependency in a fresh snapshot after IO with no live source fallback.
  if (now() >= deadline) return { confirmed: false, wakeEnded: true };
  await withinWakeDeadline(deadline - now(), () => readCoverage(true));
  homeCapture.seal();
  const coverage = await withinWakeDeadline(deadline - now(), () => readCoverage(homeOnly));
  if (coverage.missing.length) return { confirmed: false, missingPages: coverage.missing };
  const proofs = [
    ...coverage.owners.map(({ state }) => ({
      key: `page ${state.pageId}`,
      pageId: state.pageId,
      result: { kind: "page", state },
      read: (signal) => readPublicPageReceipt({ state, target, headers, fetchPublic, signal }),
    })),
    ...coverage.contexts.map((context) => ({
      key: `context ${context.path}`,
      pageId: context.pageId,
      result: { kind: "context" },
      read: (signal) => readContextReceipt({ ...context, target, headers, fetchPublic, signal }),
    })),
  ];
  // A run can end before the last Page or Post. The next one reads only the Pages that this one did not verify, as
  // long as no published source changed (#2220). Home is always read again: its receipt holds the whole Home catalog.
  const coverageDigest = digest([target.origin, { ...coverage, owners: coverage.owners.map(({ state }) => state) }]);
  const saved = proof.pageCheckpoint?.coverageDigest === coverageDigest ? proof.pageCheckpoint.receipts : {};
  const verified = { ...saved };
  // Keep probing other owners, but never acknowledge a partial family. Failures
  // expose only bounded owner IDs, with no response bodies, URLs or errors.
  const failures = [];
  let results, posts;
  startStep("openPages");
  try {
    // A Page may render cold after a release (#1097); its read ends on its answer or on the wake deadline (#1208).
    try {
      results = await readSettingsProofs(
        proofs,
        async ({ key, pageId, result, read }, signal) => {
          const receipt = saved[key] ?? (await read(signal));
          if (pageId !== "home") verified[key] = receipt;
          return { ...result, receipt };
        },
        {
          deadline,
          now,
          onFailure({ pageId }, error) {
            failures.push({ pageId, error });
            return { kind: "missing" };
          },
        },
      );
    } finally {
      // Plain JSON: Firestore refuses the undefined fields that a receipt can hold.
      proof.recordPageCheckpoint({ coverageDigest, receipts: JSON.parse(JSON.stringify(verified)) });
    }
    if (failures.some(({ error }) => endedByWake(error))) {
      return failures.every(({ error }) => endedByWake(error))
        ? { confirmed: false, wakeEnded: true }
        : unavailablePageConsumers(failures, report);
    }
    startStep("openPosts");
    // A prior-slug redirect has no settings frame. Check canonical Post details
    // after Pages so a Post refusal can still report any earlier Page failures.
    posts = await readPostSettingsProof({ coverage: postCoverage, target, headers, fetchPublic, now, deadline, proof });
  } catch (error) {
    if (endedByWake(error)) {
      return failures.every(({ error }) => endedByWake(error))
        ? { confirmed: false, wakeEnded: true }
        : unavailablePageConsumers(failures, report);
    }
    if (failures.length) unavailablePageConsumers(failures, report);
    throw error;
  }
  if (posts.failed)
    report({
      missingPosts: posts.failed.slice(0, 8),
      missingPostCount: posts.failed.length,
      ...(posts.error ? { causes: confirmationErrorCauses(posts.error) } : {}),
    });
  if (failures.length) return unavailablePageConsumers(failures, report);
  if (posts.failed)
    return {
      confirmed: false,
      missingPosts: posts.failed,
      failureReason: {
        code: "post_readback_failed",
        ...(posts.error ? { causes: confirmationErrorCauses(posts.error, { includeSource: false }) } : {}),
      },
    };
  if (!posts.ready) return { confirmed: false, continuingPosts: posts.advanced, wakeEnded: true };
  const receipts = results.filter((result) => result.kind === "page");
  const contextReceipts = results.filter((result) => result.kind === "context").map((result) => result.receipt);
  const { readSettingsPublication } = require("./settings-publication");
  if (now() >= deadline) return { confirmed: false, wakeEnded: true };
  startStep("lastCheck");
  return withinWakeDeadline(deadline - now(), () =>
    firestore.runTransaction(async (nativeTransaction) => {
      const transaction = settingsProofTransaction(nativeTransaction);
      let accepted;
      if (queue.libraryCardPublication) {
        accepted = await require("./no-build-library-card-publication").readLibraryCardPublication({
          firestore,
          transaction,
          operationId: queue.libraryCardPublication.originalOperationId,
        });
      } else if (queue.recordPublication) {
        accepted = await require("./no-build-record-publication").readRecordPublication({
          firestore,
          transaction,
          operationId: queue.recordPublication.originalOperationId,
        });
      } else {
        const stored = (await transaction.get(firestore.doc(`cmsSettings/${queue.settingsPublication.id}`))).data();
        const settings = {
          published: projectPublishedCmsSettings({ documentId: queue.settingsPublication.id, document: stored }),
        };
        accepted = await readSettingsPublication({
          firestore,
          transaction,
          id: queue.settingsPublication.id,
          sourceVersion: queue.settingsPublication.sourceVersion,
          settings,
        });
      }
      if (!accepted || accepted.ref.id !== operationId || accepted.queue.status === "cancelled")
        return { confirmed: false };
      await proof.assertCurrent(transaction, accepted.queue);
      const identity =
        accepted.queue.settingsPublication ?? accepted.queue.libraryCardPublication ?? accepted.queue.recordPublication;
      if (now() >= deadline) return { confirmed: false, wakeEnded: true };
      const currentPosts = await postSettingsCoverage({
        firestore,
        transaction,
        identity,
        target,
        codeCapture,
        showsPost,
        proved: await currentProofs(nativeTransaction, postProofs),
      });
      if (currentPosts.missingPosts.length || digest(currentPosts) !== digest(postCoverage)) {
        refuse("The published Post roster or its public dependencies changed during the settings proof.");
      }
      const current = await pageCoverage({
        firestore,
        transaction,
        rendererSha: identity.rendererSha,
        target,
        scheduleCapture,
        readHomeSource: homeCapture.readHomeSource,
        homeCodeCapture,
        homeOnly,
      });
      if (
        current.missing.length ||
        current.rosterDigest !== coverage.rosterDigest ||
        current.owners.length !== receipts.length ||
        digest(current.contexts) !== digest(coverage.contexts) ||
        digest(current.ownedContexts) !== digest(coverage.ownedContexts)
      )
        refuse();
      // The public Pages may serve this publication's context or any later one (#778, #790).
      const revision = await readPublicContextRevisionInTransaction(transaction, firestore);
      const inRange = (contextDigest) =>
        publicContextDigestInRange(contextDigest, revision, { floorRevision: identity.contextRevision });
      for (const receipt of contextReceipts) {
        if (
          receipt.identity.rendererSha !== identity.rendererSha ||
          !inRange(receipt.identity.contextDigest) ||
          receipt.identity.contextDigest !== publicContextDigest(receipt.identity.contextRevision)
        )
          refuse();
      }
      const catalogWrites = [];
      for (const { state, receipt } of receipts) {
        const owner = current.owners.find((owner) => owner.state.pageId === state.pageId)?.state;
        if (!owner || digest(owner) !== digest(state)) refuse();
        const authority = await readPageAuthorityInTransaction({
          firestore,
          transaction,
          state: owner,
          rendererSha: identity.rendererSha,
          target,
        });
        if (
          receipt.rendererSha !== identity.rendererSha ||
          !inRange(receipt.contextDigest) ||
          authority.contextDigest !== receipt.contextDigest ||
          authority.admission.admissionRevision !== receipt.admissionRevision
        )
          refuse();
        if (owner.visible) {
          const rendered = current.ownedContexts.find((context) => context.pageId === owner.pageId)?.rendered;
          if (!rendered) refuse();
          assertRenderedRecordSourceBinding(receipt, rendered);
          if (rendered.schedule) {
            const expected = createHash("sha256").update(JSON.stringify(rendered.schedule.receipt)).digest("hex");
            if (
              receipt.routes
                .filter((route) => route.status === 200)
                .some((route) => route.scheduleReceiptDigest !== expected)
            )
              refuse();
          }
        }
        if (owner.pageId === "home")
          await require("./no-build-home-ownership").readHomeSourcesInTransaction({
            firestore,
            transaction,
            state: owner,
            rendererSha: identity.rendererSha,
            target,
            readHomeSource: homeCapture.readHomeSource,
            homeCodeCapture,
          });
        if (owner.pageId === "home")
          catalogWrites.push(
            await require("./home-source-selection-admission").preparePageHomeCatalogInTransaction({
              firestore,
              transaction,
              state: owner,
              source: receipt.homeCatalog,
              rendererSha: receipt.rendererSha,
              contextDigest: receipt.contextDigest,
              homeRefreshRevision: receipt.homeRefreshRevision,
            }),
          );
      }
      const consumer = {
        rendererSha: identity.rendererSha,
        contextRevision: identity.contextRevision,
        contextDigest: identity.contextDigest,
        verifiedAt: now(),
      };
      if (now() >= deadline) return { confirmed: false, wakeEnded: true };
      assertPageScheduleCapture({ firestore, target, rendererSha: identity.rendererSha, capture: scheduleCapture });
      homeCapture.assertCurrent();
      for (const write of catalogWrites) write();
      transaction.update(accepted.ref, {
        "consumerReceipts.pages": consumer,
        "consumerReceipts.home": consumer,
        "consumerReceipts.posts": consumer,
        ...(cardFilesOpen(accepted.queue) ? {} : { consumerConfirmationPendingAt: FieldValue.delete() }),
      });
      return { confirmed: true };
    }),
  );
}

/** The lists and files of a card update are not complete, so a newer site update can interrupt it, or did. Its row
 * stays on the scan until they are complete or another row replaces it, whatever its Page, Home and Post proof says. */
const cardFilesOpen = (queue) =>
  Boolean(queue.libraryCardPublication) &&
  (["pending", "publishing", "failed"].includes(queue.status) ||
    Boolean(require("./no-build-library-card-publication").libraryCardReceipt(queue).waitingForNewerContext));

// A settings or library card publication can settle before its consumers confirm, and it leaves the aggregate
// alias list when the shared context moves on. Its marker keeps it on this bounded scan until its receipts are
// written, or until no proof can write them: the row is cancelled or replaced, a release replaced its renderer, or
// its proof is stale, exhausted or verified (#790). A card row that a newer context or a release interrupted stays
// until the present context is complete, and then continues as a new row (#2499). A staff retry sets the marker again, also on a row that already
// has its receipts; the scan ends that row. Each pass moves an unfinished row to the end of the scan, and the queue
// trigger ignores that move. A row whose proof fails is logged and the scan continues; a fault of the scan throws.
async function confirmPendingContextConsumers({
  firestore,
  target,
  headers = {},
  fetchPublic = fetch,
  currentCodeRequest = undefined,
  fetchPurge = undefined,
  purgeConfig = undefined,
  now = Date.now,
  deadline,
  log = logger,
}) {
  if (!Number.isFinite(deadline)) throw new TypeError("The scan runs within its wake's deadline");
  const rows = (await firestore.collection("cmsPublishQueue").orderBy("consumerConfirmationPendingAt").limit(10).get())
    .docs;
  const errors = [];
  for (const row of rows) {
    if (now() >= deadline) break;
    try {
      await confirmNoBuildPageSettings({
        firestore,
        operationId: row.id,
        target,
        headers,
        fetchPublic,
        currentCodeRequest,
        fetchPurge,
        purgeConfig,
        now,
        deadline,
        log,
      });
    } catch (error) {
      log.warn("Settings consumer confirmation failed", {
        operationId: row.id,
        causes: confirmationErrorCauses(error),
      });
    }
    try {
      const card = row.data().libraryCardPublication;
      const replaced = card
        ? await require("./no-build-library-card-publication")
            .readLibraryCardPublication({
              firestore,
              transaction: null,
              document: null,
              operationId: card.originalOperationId,
            })
            .then(
              (accepted) => !accepted || accepted.ref.id !== row.id,
              (error) => {
                if (error.code === "library_card_publication_replaced") return true;
                throw error;
              },
            )
        : false;
      const interrupted =
        card && !replaced
          ? (
              await require("./no-build-library-card-publication")
                .resumeInterruptedLibraryCard({ firestore, operationId: card.originalOperationId })
                .catch((error) => {
                  // A pause or a release that runs refuses it, so the row stays for a later pass.
                  log.warn("Library card publication resume deferred", {
                    operationId: row.id,
                    causes: confirmationErrorCauses(error),
                  });
                  return { waiting: true };
                })
            ).waiting
          : false;
      await firestore.runTransaction(async (transaction) => {
        const [current, proof, deployment] = await transaction.getAll(
          row.ref,
          row.ref.collection("confirmation").doc("page-consumers"),
          firestore.doc("system/publicDeployment"),
        );
        const queue = current.data();
        if (!queue?.consumerConfirmationPendingAt) return;
        const ended =
          proof.data()?.key === proofKey(queue) &&
          (["stale", "verified"].includes(proof.data().status) ||
            (proof.data().status === "failed" && proof.data().nextAttemptAt === null));
        const identity = publicationIdentity(queue);
        const receipted = ["pages", "home", "posts"].every((name) => {
          const receipt = queue.consumerReceipts?.[name];
          return (
            receipt?.rendererSha === identity?.rendererSha &&
            receipt.contextRevision === identity.contextRevision &&
            receipt.contextDigest === identity.contextDigest
          );
        });
        const done =
          replaced ||
          (!interrupted &&
            !cardFilesOpen(queue) &&
            (queue.status === "cancelled" ||
              ended ||
              receipted ||
              publicationIdentity(queue)?.rendererSha !== deployment.data()?.activeCommitSha));
        transaction.update(row.ref, {
          consumerConfirmationPendingAt: done ? FieldValue.delete() : FieldValue.serverTimestamp(),
        });
      });
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length) throw new AggregateError(errors, "Settings consumer confirmation scan is unavailable");
}

module.exports = { pageCoverage, confirmNoBuildPageSettings, confirmPendingContextConsumers, readContextReceipt };
