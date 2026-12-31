"use strict";

// Published output for content-only publication. Earlier output has an age limit
// and a withdrawal fence. Recovery observations go to logs and health; post-background-alerts.js alerts
// only when a replacement fails, exhausts automatic recovery or stalls past its window.

const {
  runtimeFields,
  ownsPublication,
  samePublicationOwner,
  publicationRuntime,
} = require("./publication-runtime-owner");
const { runReadOnlyTransaction } = require("./read-only-transaction");
const { createHash, randomUUID } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const { isPostRouteSlug, postRoutePath, postSlugForPath } = require("./post-slug-contract");
const { collectPublishedMediaUsage, MediaUsageError } = require("./media-usage");
const { publiclyVisible } = require("./public-video-references");
const { cloudBillingPaused } = require("./no-build-cloud-work");
const { aggregateOutputDue } = require("./aggregate-output-due");
const {
  SLOW_RETRY_MS,
  backgroundFailure,
  publicationAttempt,
  publicationClaim,
  publicationFailure,
} = require("./background-output-attempt");

const {
  OUTPUTS,
  outputForPath,
  backgroundOutputForPath,
  canonicalPath,
  isBackgroundAssetPath,
} = require("./post-background-paths");
const {
  RECORD_FAMILIES,
  CHECKPOINT_FAMILIES,
  VIDEO_CATALOG_OUTPUT,
  outputLimits,
} = require("./no-build-record-namespace");
const { readPublicContextRevisionInTransaction, publicContextDigest } = require("./public-context-revision");
const {
  validWithdrawalRevisions,
  outputWithdrawalPending,
  requiredPostWithdrawalRevision,
  recordWithdrawalsCover,
  declaredWithdrawals,
} = require("./listed-withdrawal");
const SUPPORTED_OUTPUTS = [...OUTPUTS, ...CHECKPOINT_FAMILIES];
const { storeRecordManifest, readRecordManifest } = require("./post-background-record-manifest");
const { storeContent, contentKey } = require("./post-background-storage");
const OWNER = "post-background-v1";
const LEASE_MS = 60_000;
const ATTEMPT_MS = 20_000;
const MAX_STALE_MS = 24 * 60 * 60_000;
const ALERT_AFTER_MS = 5 * 60_000;
const MAX_BYTES = 16 * 1024 * 1024;
const hash = (value) => createHash("sha256").update(value).digest("hex");
const unique = (values) => [...new Set(values)].sort();
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .filter((key) => value[key] !== undefined)
        .map((key) => [key, canonical(value[key])]),
    );
  return value;
}
const digest = (value) => hash(JSON.stringify(canonical(value)));
class BackgroundContractError extends Error {
  constructor(code = "background_contract_refused") {
    super("Background output contract refused");
    this.code = code;
  }
}
function requireValue(condition) {
  if (!condition) throw new BackgroundContractError();
}
function validId(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(value);
}

// Keep dependency identities, never working fields or snapshot bodies, on the
// queue. All changes regenerate a complete family, including retired pages.
function dependency(document) {
  const snapshot = document?.published;
  if (!snapshot)
    return { visible: false, sourceVersion: null, digest: digest(null), slugs: [], authorIds: [], mediaIds: [] };
  const metadata = snapshot.metadata;
  requireValue(metadata?.type === "post" && Number.isSafeInteger(snapshot.sourceVersion) && snapshot.sourceVersion > 0);
  requireValue(
    (metadata.previousSlugs === undefined || Array.isArray(metadata.previousSlugs)) &&
      (snapshot.authorIds === undefined || Array.isArray(snapshot.authorIds)) &&
      (metadata.credits === undefined ||
        (Array.isArray(metadata.credits) && metadata.credits.every((credit) => credit && typeof credit === "object"))),
  );
  const slugs = [metadata.slug, ...(metadata.previousSlugs ?? [])];
  requireValue(slugs.length <= 100 && slugs.every((slug) => isPostRouteSlug(slug) && slug.length <= 200));
  const credits = [
    ...(metadata.credits ?? []),
    ...(metadata.liveBlog?.updates ?? []).flatMap((entry) => [
      ...entry.credits,
      ...(entry.withdrawal === undefined ? (entry.followUps ?? []) : []).flatMap((reply) => reply.credits),
    ]),
  ];
  // Keep every hydrated identity in the dependency set, using the reader's
  // first-100 budget. Older extra identities fill only the remaining slots.
  const candidates = [
    ...new Set([
      ...credits.filter((credit) => credit.kind === "registered").map((credit) => credit.authorId),
      ...(snapshot.authorIds ?? []),
    ]),
  ];
  requireValue(candidates.every(validId));
  const authorIds = unique(candidates.slice(0, 100));
  const media = collectPublishedMediaUsage({ collection: "cmsPosts", snapshot });
  const visible = publiclyVisible(document);
  if (visible)
    requireValue(
      Number.isSafeInteger(document.version) &&
        snapshot.sourceVersion <= document.version &&
        (!Number.isSafeInteger(document.publicSourceVersion) || snapshot.sourceVersion >= document.publicSourceVersion),
    );
  // Private video cleanup history is not a public dependency.
  const publicSnapshot = {
    metadata,
    blocks: snapshot.blocks,
    publishedAt: snapshot.publishedAt,
    sourceVersion: snapshot.sourceVersion,
    authorIds,
    ...(snapshot.datasetFigures ? { datasetFigures: snapshot.datasetFigures } : {}),
  };
  return {
    visible,
    sourceVersion: snapshot.sourceVersion,
    digest: digest({ visible, publicSnapshot }),
    slugs: unique(slugs),
    authorIds,
    mediaIds: unique(media.assetIds),
    dates: {
      date: metadata.date ?? null,
      firstPublishedAt: metadata.firstPublishedAt ?? null,
      meaningfulUpdatedAt: metadata.meaningfulUpdatedAt ?? null,
    },
    taxonomyDigest: digest([metadata.categories ?? [], metadata.tags ?? []]),
    // Section-neutral: routes match by slug (validateGenerationInput), and the
    // task identity stays the same beside any renderer.
    canonicalPath: postRoutePath(metadata.slug, false),
  };
}

// Page authority owns the root/catalog pair. Validate the durable pair before
// legacy background admission, recovery, readers or monitoring yield it.
async function pageOwnsHomeInTransaction({ firestore, transaction, marker }) {
  if (marker?.owner !== "page-no-build-v1") return false;
  requireValue(
    marker.schemaVersion === 1 &&
      marker.pageId === "home" &&
      marker.ownerPath === "system/publicDeployment/noBuildPageOwners/home",
  );
  const owner = (await transaction.get(firestore.doc(marker.ownerPath))).data();
  requireValue(
    owner?.pageId === "home" &&
      Array.isArray(owner.ownedPaths) &&
      owner.ownedPaths.length === 2 &&
      owner.ownedPaths.includes("/") &&
      owner.ownedPaths.includes("/_home-sources.json"),
  );
  return true;
}

function validateGenerationInput(generation, task) {
  const input = generation?.input;
  requireValue(
    input?.kind === "public-background" &&
      /^[a-f0-9]{40}$/.test(input.rendererSha) &&
      /^[a-f0-9]{64}$/.test(input.contextDigest) &&
      Array.isArray(input.routes),
  );
  requireValue(
    input.routes.length <= 10_000 &&
      input.routes.every(
        (route) =>
          canonicalPath(route.path) &&
          Number.isSafeInteger(route.sourceVersion) &&
          route.sourceVersion > 0 &&
          /^[a-f0-9]{64}$/.test(route.digest),
      ),
  );
  requireValue(new Set(input.routes.map((route) => route.path)).size === input.routes.length);
  const after = task.dependencies.after;
  // Routes match by slug: a renderer without the Spotlight section lists a
  // labeled Post under /posts/, and one with it under /njspotlight/.
  const canonicalSlug = postSlugForPath(after.canonicalPath);
  const current = input.routes.find((route) => postSlugForPath(route.path) === canonicalSlug);
  if (!task.contextOnly && after.visible)
    requireValue(current?.sourceVersion === after.sourceVersion && current.digest === after.digest);
  for (const slug of task.contextOnly ? [] : task.dependencies.slugs) {
    const route = input.routes.find((value) => postSlugForPath(value.path) === slug);
    if (!after.visible || slug !== canonicalSlug) requireValue(!route);
  }
  return input;
}
function validateGeneration(generation, task) {
  const input = validateGenerationInput(generation, task);
  requireValue(Array.isArray(generation.files));
  const assets = generation.assets ?? [];
  requireValue(Array.isArray(assets) && assets.every((file) => isBackgroundAssetPath(file.path)));
  requireValue(generation.files.length + assets.length <= outputLimits(task.output).files);
  let size = 0;
  const files = [...generation.files, ...assets].map((file) => {
    requireValue(
      canonicalPath(file.path) &&
        (backgroundOutputForPath(file.path) === task.output || assets.includes(file)) &&
        typeof file.contentType === "string" &&
        file.contentType.length <= 128 &&
        /^[a-z]+\/[a-z0-9.+-]+(?:; charset=utf-8)?$/.test(file.contentType),
    );
    requireValue(typeof file.bytes === "string" || file.bytes instanceof Uint8Array);
    const bytes = Buffer.from(file.bytes);
    size += bytes.length;
    requireValue(bytes.length <= MAX_BYTES && size <= outputLimits(task.output).bytes);
    const fileDigest = hash(bytes);
    // Stored bytes are named by the digest their checkpoint recorded.
    requireValue(generation.stored !== true || file.digest === fileDigest);
    return { path: file.path, contentType: file.contentType, bytes, digest: fileDigest, size: bytes.length };
  });
  const paths = new Set(files.map((file) => file.path));
  requireValue(paths.size === files.length);
  const manifest = files.map((file) => ({
    path: file.path,
    key: contentKey(file.digest),
    digest: file.digest,
    size: file.size,
    contentType: file.contentType,
  }));
  // Search and record lists live in the immutable artifact store. Other
  // families retain their original inline representation.
  if (task.output !== "search" && !CHECKPOINT_FAMILIES.includes(task.output))
    requireValue(Buffer.byteLength(JSON.stringify(manifest)) <= 800 * 1024);
  const required =
    {
      home: ["/", "/_home-sources.json"],
      listings: ["/posts/"],
      feed: ["/feeds/news.xml"],
      contentApi: ["/api/v1/content.json"],
      search: ["/pagefind/pagefind.js", "/search/meaning-index.json"],
      programs: ["/programs/", "/shows/"],
      events: ["/events/"],
    }[task.output] ?? [];
  requireValue(required.every((path) => paths.has(path)));
  let homeSource = null;
  if (task.output === "home") {
    const snapshot = JSON.parse(files.find((file) => file.path === "/_home-sources.json").bytes.toString("utf8"));
    homeSource = require("./home-source-selection-admission").assertHomeCatalogReceipt(snapshot.editorial);
    requireValue(
      homeSource.receipt.commitSha === input.rendererSha &&
        snapshot.publication?.buildBatchId === homeSource.receipt.buildBatchId &&
        snapshot.publication?.generation === homeSource.receipt.generation &&
        snapshot.publication?.commitSha === homeSource.receipt.commitSha,
    );
  }
  if (task.output === "sitemap") requireValue(paths.has("/sitemap-index.xml") || paths.has("/sitemap.xml"));
  return {
    files,
    stored: generation.stored === true,
    homeSource,
    hasAssets: Array.isArray(generation.assets),
    rendererSha: input.rendererSha,
    contextDigest: input.contextDigest,
    routeSetDigest: digest([...input.routes].sort((a, b) => a.path.localeCompare(b.path))),
  };
}
function bounded(work, signal) {
  signal.throwIfAborted();
  let abort;
  const timeout = new Promise((_, reject) => {
    abort = () => reject(new Error("Background output deadline"));
    signal.addEventListener("abort", abort, { once: true });
  });
  return Promise.race([Promise.resolve().then(work), timeout]).finally(() =>
    signal.removeEventListener("abort", abort),
  );
}
// Internal to the CMS reply: public-content.js moves it into the reply body,
// because a withdrawn address must not reach a public response header.
const WITHDRAWN_ADDRESSES_HEADER = "X-Njpbs-Background-Withdrawn-Addresses";
// Internal too: names the served bytes of a file that is kept in memory.
const FILE_DIGEST_HEADER = "X-Njpbs-Background-File-Digest";
function unavailable(reason) {
  return new Response("Content is being updated.", {
    status: 503,
    headers: {
      "Cache-Control": "no-store",
      "Retry-After": "60",
      ...(reason ? { "X-Njpbs-Unavailable-Reason": reason } : {}),
    },
  });
}

// Only `/_astro/` files are read from a predecessor graph, so only they decide
// whether a new output needs a handoff.
const assetsDigest = (files) =>
  digest(
    files
      .map(({ path, digest, size, contentType }) => ({ path, digest, size, contentType }))
      .sort((a, b) => a.path.localeCompare(b.path)),
  );
const assetIdentity = (receipt) =>
  receipt.assetsDigest ?? receipt.fileManifest?.digest ?? assetsDigest(receipt.assets ?? []);
const replacesAssets = (prior, receipt) =>
  Boolean(prior?.receipt.fileManifest || prior?.receipt.assets?.length) &&
  assetIdentity(prior.receipt) !== assetIdentity(receipt);

// The last successful manifest survives failed or superseded replacements.
function lastGood(state) {
  return state?.status === "verified" &&
    state.receipt?.revision === state.revision &&
    Number.isSafeInteger(state.revision) &&
    state.revision > 0 &&
    /^[a-f0-9]{64}$/.test(state.contextDigest) &&
    state.receipt.contextDigest === state.contextDigest
    ? { receipt: state.receipt, after: state.after }
    : (state?.lastGood ?? null);
}
function backgroundHealth(
  state,
  source,
  context,
  now,
  rebuildAfterMs = ALERT_AFTER_MS,
  withdrawalOutput = state.output,
  withdrawalReader = undefined,
) {
  requireValue(state.owner === OWNER && state.schemaVersion === 1);
  const good = lastGood(state);
  const releaseKnown = /^[a-f0-9]{40}$/.test(good?.receipt.rendererSha);
  const releaseMatches = releaseKnown && good.receipt.rendererSha === context.rendererSha;
  const releaseCompatible = releaseKnown && (releaseMatches || Array.isArray(good.receipt.assets));
  const current =
    releaseMatches &&
    state.status === "verified" &&
    good?.receipt === state.receipt &&
    source.digest === state.after.digest &&
    context.digest === state.receipt.contextDigest;
  const withdrawal =
    good &&
    (outputWithdrawalPending(context, good.receipt, state.output) ||
      (!state.contextOnly && !source.visible && good.after.visible));
  // Only the public Worker can apply Post tombstones. It must read a catalog
  // that covers every intervening withdrawal before serving these bytes.
  const requiredWithdrawalRevision =
    !current && withdrawal ? requiredPostWithdrawalRevision(context, good.receipt, state.output) : null;
  // A Worker that removes these addresses needs neither the catalog nor a regeneration.
  const withdrawn =
    !current && withdrawal ? declaredWithdrawals(context, good.receipt, withdrawalOutput, withdrawalReader) : null;
  const withdrawalBlocked = !current && withdrawal && requiredWithdrawalRevision === null && withdrawn === null;
  const expiresAt = current ? null : good ? good.receipt.verifiedAt + MAX_STALE_MS : 0;
  const pendingSince = state.pendingSince ?? context.changedAt ?? good?.receipt.verifiedAt ?? now;
  const searchLimits = outputLimits("search");
  const searchBytes =
    good?.receipt.totalBytes ??
    [...(good?.receipt.manifest ?? []), ...(good?.receipt.assets ?? [])].reduce((sum, file) => sum + file.size, 0);
  const reason =
    good && !releaseCompatible
      ? "release_mismatch"
      : withdrawalBlocked
        ? "withdrawal_unverified"
        : !current && good && now >= expiresAt
          ? "stale_expired"
          : !current && now - Math.max(pendingSince, context.progressAt ?? 0) >= rebuildAfterMs
            ? "rebuild_delayed"
            : good && !releaseMatches
              ? "release_pending"
              : current &&
                  state.output === "search" &&
                  ((good.receipt.fileManifest?.count ??
                    good.receipt.manifest.length + (good.receipt.assets?.length ?? 0)) >=
                    Math.ceil(searchLimits.files * 0.8) ||
                    searchBytes >= Math.ceil(searchLimits.bytes * 0.8))
                ? "search_capacity"
                : null;
  // Expose the existing serving fence for notification routing. Detection and
  // the reader's safety limits remain independent of Telegram delivery.
  const servingBlocked = !good || !releaseCompatible || withdrawalBlocked || (!current && now >= expiresAt);
  return {
    good,
    current,
    expiresAt,
    reason,
    pendingSince,
    releaseCompatible,
    servingBlocked,
    withdrawalBlocked,
    requiredWithdrawalRevision,
    withdrawn,
  };
}
function selectServingState(
  state,
  source,
  context,
  now,
  record,
  withdrawalOutput,
  retainedAggregate,
  withdrawalReader,
) {
  const health = backgroundHealth(state, source, context, now, ALERT_AFTER_MS, withdrawalOutput, withdrawalReader);
  requireValue(health.good?.receipt && Number.isFinite(health.good.receipt.verifiedAt));
  const receipt = health.good.receipt;
  // A verified detail can outlive the shared list only when every intervening
  // withdrawal came from a record publication.
  const recordCovered =
    record?.family === state.output &&
    record.rendererSha === receipt.rendererSha &&
    Number.isSafeInteger(receipt.recordContextRevision) &&
    receipt.recordContextRevision >= record.contextRevision &&
    recordWithdrawalsCover(context, receipt, state.output);
  const withdrawn = recordCovered ? null : health.withdrawn;
  if (
    !retainedAggregate &&
    ((health.withdrawalBlocked && !recordCovered) ||
      ((health.requiredWithdrawalRevision !== null || withdrawn) && health.servingBlocked))
  ) {
    throw new BackgroundContractError("background-withdrawal-unverified");
  }
  // Renderer changes require regeneration, not a reader outage. The same
  // authoritative removal and age limits apply throughout the release gap.
  // A normal Home publication replaces its saved selection. An older immutable
  // Home must yield to Assets until a generation includes that publication.
  requireValue(state.output !== "home" || (context.homeRevision ?? 0) === (health.good.receipt.homeRevision ?? 0));
  requireValue(health.releaseCompatible && (health.current || now < health.expiresAt));
  return {
    receipt: health.good.receipt,
    stale: !health.current,
    expiresAt: health.expiresAt,
    requiredWithdrawalRevision: retainedAggregate ? null : health.requiredWithdrawalRevision,
    withdrawn,
  };
}

// HTML that readers open carries the site navigation and banner. Each lane verifies it before
// the data and index families, so a record page never waits behind the wide search batch.
const READER_HTML_OUTPUTS = ["home", "listings", "authors", ...RECORD_FAMILIES];
function recoveryLanes(outputs) {
  const readerFirst = (lane) => [
    ...lane.filter((output) => READER_HTML_OUTPUTS.includes(output)),
    ...lane.filter((output) => !READER_HTML_OUTPUTS.includes(output)),
  ];
  const homeLane = outputs.filter((output) => ["home", "authors", "contentApi", "sitemap"].includes(output));
  return [readerFirst(homeLane), readerFirst(outputs.filter((output) => !homeLane.includes(output)))];
}

// The atomic publication owner and authenticated reader compose this Node
// contract. The existing locked publisher supplies generation and storage.
function createPostBackgroundOutputs({
  firestore,
  enabled = false,
  accepting = enabled,
  postIds = [],
  contentApiEnabled = false,
  recoveryOutputs = OUTPUTS,
  runtime,
  build,
  artifacts,
  listMemory = null,
  readContextInTransaction,
  searchFileCount = 0,
  now = () => Date.now(),
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  requireValue(postIds.length <= 1 && postIds.every(validId));
  requireValue(
    Number.isSafeInteger(searchFileCount) && searchFileCount >= 0 && searchFileCount <= outputLimits("search").files,
  );
  requireValue(!enabled || typeof readContextInTransaction === "function");
  if (runtime !== undefined) publicationRuntime(runtime);
  const owns = (record) => (runtime === undefined ? record.runtime === undefined : ownsPublication(record, runtime));
  requireValue(Array.isArray(recoveryOutputs) && recoveryOutputs.every((output) => SUPPORTED_OUTPUTS.includes(output)));
  const defaultOutputs = OUTPUTS.filter(
    (output) => output !== "home" && (output !== "contentApi" || contentApiEnabled),
  );
  const stateRef = (output) => firestore.doc(`cmsBackgroundOutputs/${output}`);
  async function currentContext(transaction, output) {
    const context = await readContextInTransaction(transaction, output);
    requireValue(
      /^[a-f0-9]{40}$/.test(context?.rendererSha) &&
        /^[a-f0-9]{64}$/.test(context?.digest) &&
        Number.isSafeInteger(context.withdrawalRevision) &&
        context.withdrawalRevision >= 0,
    );
    requireValue(
      validWithdrawalRevisions(context) &&
        Number.isSafeInteger(context.homeRevision ?? 0) &&
        (context.homeRevision ?? 0) >= 0,
    );
    return context;
  }
  const validHomePaths = (paths) =>
    Array.isArray(paths) && (paths.length === 0 || (paths.length === 1 && paths[0] === "/"));
  const changedDependencies = (before, after, homePlacementPaths = []) => ({
    before,
    after,
    slugs: unique([...before.slugs, ...after.slugs]),
    authorIds: unique([...before.authorIds, ...after.authorIds]),
    mediaIds: unique([...before.mediaIds, ...after.mediaIds]),
    homePlacementPaths,
  });

  // A repair recreates the tasks of an accepted withdrawal whose preparation
  // failed. Its Post is already invisible, so the prior public state is the
  // same retained snapshot while visible. It replaces only this owner's state
  // rows whose previous task is missing, and never clears a live claim.
  async function prepareKnownInTransaction({
    transaction,
    queueId,
    postId,
    nextDocument,
    homePlacementPaths,
    repair = false,
  }) {
    if (!enabled || !accepting || !postIds.includes(postId)) return () => {};
    requireValue(validId(queueId) && validHomePaths(homePlacementPaths));
    // Once Home has a manifest, the same owner keeps it current even when the
    // next saved Home removes its last Post selection.
    const homeState = (await transaction.get(stateRef("home"))).data();
    const pageOwnsHome = homeState?.owner === "page-no-build-v1";
    if (pageOwnsHome) await pageOwnsHomeInTransaction({ firestore, transaction, marker: homeState });
    const aggregate = (
      await transaction.get(firestore.doc("system/publicDeployment/aggregateContexts/current"))
    ).data();
    // The cloud aggregate keeps final namespace ownership across context and
    // release changes. This fence does not claim that its bytes are complete.
    if (aggregate?.finalNamespaceOwner === true)
      requireValue(
        aggregate.schemaVersion === 1 &&
          aggregate.runtime?.owner === "cloudflare" &&
          /^[a-f0-9]{40}$/.test(aggregate.runtime.release ?? "") &&
          /^[A-Za-z0-9]{20}$/.test(aggregate.operationId ?? "") &&
          /^[A-Za-z0-9]{20}$/.test(aggregate.preparationOperationId ?? "") &&
          /^[A-Za-z0-9]{20}$/.test(aggregate.namespaceOperationId ?? "") &&
          Number.isSafeInteger(aggregate.contextRevision) &&
          aggregate.contextRevision > 0 &&
          /^[a-f0-9]{64}$/.test(aggregate.contextDigest ?? ""),
      );
    const namespaceOutputs = aggregate?.finalNamespaceOwner === true ? [] : defaultOutputs;
    const activeOutputs =
      !pageOwnsHome && (homePlacementPaths.length || homeState) ? ["home", ...namespaceOutputs] : namespaceOutputs;
    if (!activeOutputs.length) return () => {};
    const after = dependency(nextDocument);
    const taskRefs = activeOutputs.map((output) =>
      firestore.doc(`cmsPublishQueue/${queueId}/backgroundOutputs/${output}`),
    );
    const existing = await transaction.getAll(...taskRefs);
    const identity = digest({
      postId,
      after,
      activeOutputs,
      ...(homePlacementPaths.length ? { homePlacementPaths } : {}),
    });
    if (existing.some((row) => row.exists)) {
      if (!existing.every((row) => row.data()?.identity === identity && owns(row.data())))
        throw new BackgroundContractError("background_identity_conflict");
      return () => {};
    }
    if (repair) requireValue(!after.visible);
    const before = dependency(
      repair
        ? { ...nextDocument, publiclyVisible: true }
        : (await transaction.get(firestore.doc(`cmsPosts/${postId}`))).data(),
    );
    if (before.digest === after.digest) return () => {};
    const states = await transaction.getAll(...activeOutputs.map(stateRef));
    const ours = (row) => row.data().schemaVersion === 1 && row.data().owner === OWNER;
    const linked = (row) =>
      typeof row.data().taskPath === "string" &&
      /^cmsPublishQueue\/[A-Za-z0-9_-]{1,200}\/backgroundOutputs\/[A-Za-z0-9_-]+$/.test(row.data().taskPath);
    requireValue(states.every((row) => !row.exists || (ours(row) && (repair || linked(row)))));
    const previousRefs = states
      .filter((row) => row.exists && linked(row))
      .map((row) => firestore.doc(row.data().taskPath));
    const previous = previousRefs.length ? await transaction.getAll(...previousRefs) : [];
    requireValue(
      previous.every((row) =>
        row.exists ? ours(row) && (!repair || row.data().status === "verified" || row.data().claim == null) : repair,
      ),
    );
    await currentContext(transaction);
    const dependencies = changedDependencies(before, after, homePlacementPaths);
    return () => {
      for (const row of previous) {
        if (row.exists && row.data().status !== "verified")
          transaction.update(row.ref, { status: "superseded", claim: null, nextAttemptAt: null });
      }
      activeOutputs.forEach((output, index) => {
        const previousState = states[index].data();
        const good = lastGood(previousState);
        const revision = (states[index].data()?.revision ?? 0) + 1;
        const task = {
          ...runtimeFields(runtime),
          schemaVersion: 1,
          owner: OWNER,
          output,
          revision,
          identity,
          postId,
          dependencies,
          contextDigest: null,
          status: "pending",
          attempts: 0,
          claim: null,
          nextAttemptAt: now(),
          error: null,
        };
        transaction.create(taskRefs[index], task);
        transaction.set(stateRef(output), {
          ...runtimeFields(runtime),
          schemaVersion: 1,
          owner: OWNER,
          output,
          revision,
          postId,
          taskPath: taskRefs[index].path,
          after,
          contextDigest: null,
          status: "pending",
          receipt: null,
          previousAssets: previousState?.previousAssets ?? null,
          lastGood: good,
          pendingSince: previousState?.pendingSince ?? now(),
        });
      });
    };
  }

  async function prepareInTransaction(input) {
    try {
      return await prepareKnownInTransaction(input);
    } catch (error) {
      const withdrawal = !publiclyVisible(input.nextDocument);
      const contractFailure = error instanceof BackgroundContractError || error instanceof MediaUsageError;
      if (
        !withdrawal ||
        !contractFailure ||
        error.code === "background_identity_conflict" ||
        !validId(input.queueId) ||
        !postIds.includes(input.postId) ||
        !validHomePaths(input.homePlacementPaths)
      )
        throw error;
      // Withdrawal cannot wait for repair of obsolete background metadata. The
      // current-source check (or unknown-schema refusal) already closes every
      // admitted family when this same transaction makes the Post invisible.
      // Keep the failure on the addressed queue without downgrading its detail
      // receipt or overwriting a newer background schema. Database errors still
      // abort/retry the transaction, and conflicting queue identities stay refused.
      return Object.assign(
        () =>
          input.transaction.set(firestore.doc(`cmsPublishQueue/${input.queueId}/backgroundOutputs/_admission`), {
            ...runtimeFields(runtime),
            schemaVersion: 1,
            owner: OWNER,
            postId: input.postId,
            stage: "preparation",
            status: "failed",
            error: "background_preparation_failed",
            nextAttemptAt: null,
          }),
        { preparationFailed: true },
      );
    }
  }

  async function attempt(output) {
    // The frozen preparation supplies the count before retained-byte reads.
    // Budget one second per bounded batch plus manifest overhead; keep the
    // existing minimum and 40-second claim settlement margin.
    const attemptMs =
      output === "search" ? Math.max(ATTEMPT_MS, 2_000 + Math.ceil(searchFileCount / 8) * 1_000) : ATTEMPT_MS;
    const leaseMs = Math.max(LEASE_MS, attemptMs + 40_000);
    let graceUntil = 0,
      prior = null;
    const claimed = await firestore.runTransaction(async (transaction) => {
      if (
        await cloudBillingPaused({
          runtime,
          read: async (path) => (await transaction.get(firestore.doc(path))).data() ?? null,
        })
      )
        return null;
      const state = (await transaction.get(stateRef(output))).data();
      if (!state) return null;
      // A Post preparation cannot replace the explicitly selected aggregate
      // namespace while its frozen cohort is finishing an older context.
      if (postIds.length > 0 && state.contextOnly === true) return null;
      if (output === "home" && (await pageOwnsHomeInTransaction({ firestore, transaction, marker: state })))
        return null;
      requireValue(state.owner === OWNER && state.schemaVersion === 1);
      let ref = firestore.doc(state.taskPath);
      let task = (await transaction.get(ref)).data();
      requireValue(task?.owner === OWNER && task.schemaVersion === 1 && task.revision === state.revision);
      const sameRelease = owns(state) && owns(task);
      if (!sameRelease) {
        if (!runtime || !samePublicationOwner(state, runtime) || !samePublicationOwner(task, runtime)) return null;
        const active = (await transaction.get(firestore.doc("system/publicDeployment"))).data();
        if (active?.activeCommitSha !== runtime.release) return null;
      }
      const context = await currentContext(transaction, output);
      const contextDigest = context.digest;
      const recordContextRevision = RECORD_FAMILIES.includes(output)
        ? (context.contextRevision ?? (await readPublicContextRevisionInTransaction(transaction, firestore)))
        : null;
      if (recordContextRevision !== null) requireValue(publicContextDigest(recordContextRevision) === contextDigest);
      const source = state.contextOnly
        ? dependency(null)
        : dependency((await transaction.get(firestore.doc(`cmsPosts/${state.postId}`))).data());
      const changed =
        !sameRelease ||
        (state.status === "verified" && state.receipt?.rendererSha !== context.rendererSha) ||
        (state.contextDigest !== null && state.contextDigest !== contextDigest) ||
        source.digest !== state.after.digest;
      if (changed) {
        // A public-context change makes the prior manifest stale. The same
        // recovery owner creates a
        // new generation; a pilot edit is not required to refresh shared output.
        const revision = state.revision + 1;
        requireValue(Number.isSafeInteger(revision));
        if (task.status !== "verified")
          transaction.update(ref, aggregateOutputDue(task, { status: "superseded", claim: null, nextAttemptAt: null }));
        ref = ref.parent.doc(`${output}-${revision}`);
        task = {
          ...task,
          ...runtimeFields(runtime),
          revision,
          dependencies: changedDependencies(state.after, source, task.dependencies.homePlacementPaths),
          contextDigest,
          status: "pending",
          attempts: 0,
          claim: null,
          nextAttemptAt: now(),
          error: null,
          receipt: null,
          lastAttempt: null,
          slowRetryAt: null,
        };
        transaction.update(stateRef(output), {
          ...runtimeFields(runtime),
          revision,
          taskPath: ref.path,
          after: source,
          contextDigest,
          status: "pending",
          receipt: null,
          lastGood: lastGood(state),
          pendingSince: state.pendingSince ?? context.changedAt ?? now(),
        });
      } else if (state.status === "verified") return null;
      const decision = publicationAttempt(task, "background", now());
      if (!decision) return null;
      if (decision === "exhaust") {
        // An interrupted final claim still gets a terminal outcome and a slow
        // retry. Do not let an expired lease become a permanent silent stop.
        const interrupted = typeof task.claim === "string";
        const lastAttempt = {
          attempt: task.attempts,
          startedAt: task.startedAt ?? now() - leaseMs,
          durationMs: Math.max(0, now() - (task.startedAt ?? now() - leaseMs)),
          budgetMs: attemptMs,
          failureClass: interrupted ? "lease_lost" : "validation",
          retryable: interrupted,
        };
        transaction.update(
          ref,
          aggregateOutputDue(
            task,
            {
              ...publicationFailure(task, "background", now()),
              error: "background_retry_exhausted",
              lastAttempt,
              slowRetryAt: interrupted ? now() + SLOW_RETRY_MS : null,
            },
            now(),
          ),
        );
        if (/^[a-f0-9-]{36}$/.test(task.claim ?? ""))
          transaction.set(ref.collection("attempts").doc(task.claim), lastAttempt);
        transaction.update(stateRef(output), { status: "failed" });
        return null;
      }
      const claim = randomUUID();
      const next = aggregateOutputDue(task, {
        ...task,
        ...runtimeFields(runtime),
        contextDigest,
        rendererSha: context.rendererSha,
        ...(context.sourceReadAt === undefined ? {} : { sourceReadAt: context.sourceReadAt }),
        ...(recordContextRevision === null ? {} : { recordContextRevision }),
        // Staff retries reset attempts on the same task. Re-arm its notices once.
        alertEpoch: task.attempts === 0 ? claim : (task.alertEpoch ?? null),
        lastAttempt: task.attempts === 0 ? null : (task.lastAttempt ?? null),
        withdrawalRevision: context.withdrawalRevision,
        postWithdrawalRevision: context.postWithdrawalRevision ?? 0,
        recordWithdrawalRevision: context.recordWithdrawalRevision ?? 0,
        pageWithdrawalRevision: context.pageWithdrawalRevision ?? null,
        homeRevision: context.homeRevision ?? 0,
        startedAt: now(),
        slowRetryAt: null,
        ...publicationClaim(task, claim, now(), leaseMs),
      });
      if (changed) transaction.create(ref, next);
      else transaction.set(ref, next);
      if (!changed) transaction.update(stateRef(output), { ...runtimeFields(runtime), contextDigest });
      graceUntil = state.previousAssets?.expiresAt ?? 0;
      prior = lastGood(state);
      return { ...next, taskPath: ref.path };
    });
    if (!claimed) return;
    let receipt = null;
    let homeSource = null;
    const signal = AbortSignal.timeout(attemptMs);
    let stage = "validation";
    let failure = { failureClass: "validation", retryable: false };
    try {
      receipt = await bounded(async () => {
        const generation = await build(claimed, { signal });
        const input = validateGenerationInput(generation, claimed);
        let prepared;
        if (generation.prepared) {
          stage = "storage";
          prepared = await require("./post-background-record-checkpoint").readPreparedRecordManifest({
            firestore,
            artifacts,
            task: claimed,
            reference: generation.prepared,
            signal,
          });
          stage = "validation";
          requireValue(isDeepStrictEqual(prepared.routes, input.routes));
        }
        const generated = prepared
          ? {
              homeSource: null,
              files: [],
              hasAssets: true,
              rendererSha: input.rendererSha,
              contextDigest: input.contextDigest,
              routeSetDigest: digest([...input.routes].sort((a, b) => a.path.localeCompare(b.path))),
            }
          : validateGeneration(generation, claimed);
        requireValue(
          generated.contextDigest === claimed.contextDigest && generated.rendererSha === claimed.rendererSha,
        );
        requireValue(output !== "search" || searchFileCount === 0 || generated.files.length === searchFileCount);
        homeSource = generated.homeSource;
        const manifest = prepared?.manifest ?? [];
        stage = "storage";
        // Files whose bytes an earlier job or the checkpoint already stored are
        // reused by digest; only changed files are sent. A generation from a
        // verified checkpoint names bytes that checkpoint already stored.
        async function storeFile(file) {
          signal.throwIfAborted();
          if (generated.stored)
            return {
              path: file.path,
              key: contentKey(file.digest),
              digest: file.digest,
              size: file.size,
              contentType: file.contentType,
            };
          const { key, digest: stored } = await storeContent(artifacts, file.bytes, {
            contentType: file.contentType,
            signal,
          });
          requireValue(stored === file.digest);
          return { path: file.path, key, digest: file.digest, size: file.size, contentType: file.contentType };
        }
        // Search and record catalogs have many independent files. Keep one bounded I/O
        // batch; retain source order and the existing deadline/readback fence.
        const referenceBacked = output === "search" || CHECKPOINT_FAMILIES.includes(output);
        const width = referenceBacked ? 8 : 1;
        for (let offset = 0; offset < generated.files.length; offset += width) {
          manifest.push(...(await Promise.all(generated.files.slice(offset, offset + width).map(storeFile))));
        }
        const fileManifest = referenceBacked
          ? await storeRecordManifest({ manifest, task: claimed, artifacts, signal, checkpoint: generation.prepared })
          : null;
        return {
          ...runtimeFields(claimed.runtime),
          revision: claimed.revision,
          rendererSha: generated.rendererSha,
          contextDigest: generated.contextDigest,
          routeSetDigest: generated.routeSetDigest,
          ...(RECORD_FAMILIES.includes(output) ? { recordContextRevision: claimed.recordContextRevision } : {}),
          ...(output === "search" ? { totalBytes: manifest.reduce((sum, file) => sum + file.size, 0) } : {}),
          manifest: fileManifest ? [] : manifest.filter((file) => !isBackgroundAssetPath(file.path)),
          ...(fileManifest
            ? {
                fileManifest,
                assetsDigest: assetsDigest(manifest.filter((file) => isBackgroundAssetPath(file.path))),
                assets: [],
              }
            : generated.hasAssets
              ? { assets: manifest.filter((file) => isBackgroundAssetPath(file.path)) }
              : {}),
          ...(homeSource ? { homeSourceReceipt: homeSource.receipt } : {}),
          digest: digest(manifest),
          verifiedAt: now(),
          ...(claimed.sourceReadAt === undefined ? {} : { sourceReadAt: claimed.sourceReadAt }),
          withdrawalRevision: claimed.withdrawalRevision,
          postWithdrawalRevision: claimed.postWithdrawalRevision,
          recordWithdrawalRevision: claimed.recordWithdrawalRevision,
          pageWithdrawalRevision: claimed.pageWithdrawalRevision ?? null,
          homeRevision: claimed.homeRevision,
        };
      }, signal);
    } catch (error) {
      failure = backgroundFailure(error, signal, stage);
    }
    const durationMs = Math.max(0, now() - claimed.startedAt);
    const complete = () =>
      firestore.runTransaction(async (transaction) => {
        const state = (await transaction.get(stateRef(output))).data();
        const ref = firestore.doc(claimed.taskPath);
        const current = (await transaction.get(ref)).data();
        const source = claimed.contextOnly
          ? dependency(null)
          : dependency((await transaction.get(firestore.doc(`cmsPosts/${claimed.postId}`))).data());
        const context = await currentContext(transaction, output);
        const contextDigest = context.digest;
        const attempt = { attempt: claimed.attempts, startedAt: claimed.startedAt, durationMs, budgetMs: attemptMs };
        if (
          !state ||
          !current ||
          !owns(state) ||
          !owns(current) ||
          state?.taskPath !== claimed.taskPath ||
          state.revision !== claimed.revision ||
          current?.claim !== claimed.claim
        ) {
          transaction.set(ref.collection("attempts").doc(claimed.claim), {
            ...attempt,
            failureClass: "lease_lost",
            retryable: true,
          });
          return;
        }
        if (
          context.rendererSha !== claimed.rendererSha ||
          source.digest !== claimed.dependencies.after.digest ||
          contextDigest !== claimed.contextDigest
        ) {
          receipt = null;
          failure = { failureClass: "context_changed", retryable: false };
        } else if (now() >= current.nextAttemptAt) {
          receipt = null;
          failure = { failureClass: "lease_lost", retryable: true };
        }
        const catalogRef =
          receipt && homeSource
            ? firestore
                .collection(require("./home-source-selection-admission").HOME_CATALOGS_COLLECTION)
                .doc(homeSource.receipt.buildBatchId)
            : null;
        const retainedCatalog = catalogRef ? await transaction.get(catalogRef) : null;
        if (retainedCatalog?.exists && !isDeepStrictEqual(retainedCatalog.data(), homeSource)) {
          receipt = null;
          failure = { failureClass: "validation", retryable: false };
        }
        const status = receipt ? "verified" : "failed";
        const prior = lastGood(state);
        // One graph only, for the 15s edge entries filled before this handoff.
        // Never chain predecessors or retain their listing bytes.
        const previousAssets =
          receipt && replacesAssets(prior, receipt)
            ? {
                good: { receipt: { ...prior.receipt, manifest: [] }, after: prior.after },
                expiresAt: now() + 15_000,
              }
            : (state.previousAssets ?? null);
        const lastAttempt = { ...attempt, ...(receipt ? { failureClass: null, retryable: false } : failure) };
        const outcome = receipt
          ? { status, claim: null, nextAttemptAt: null, error: null }
          : publicationFailure(claimed, "background", now());
        transaction.set(ref.collection("attempts").doc(claimed.claim), lastAttempt);
        transaction.update(
          ref,
          aggregateOutputDue(
            current,
            {
              ...outcome,
              receipt,
              lastAttempt,
              slowRetryAt:
                !receipt && outcome.nextAttemptAt === null && failure.retryable ? now() + SLOW_RETRY_MS : null,
            },
            now(),
          ),
        );
        transaction.update(stateRef(output), {
          status,
          receipt,
          ...(receipt ? { previousAssets, lastGood: { receipt, after: source }, pendingSince: null } : {}),
        });
        if (receipt && catalogRef && !retainedCatalog.exists) transaction.create(catalogRef, homeSource);
      });
    // Only a new asset graph waits for the single predecessor's cache grace. The
    // claim's 40-second settlement margin covers these at most 15 seconds.
    const held = receipt && replacesAssets(prior, receipt) ? graceUntil - now() : 0;
    if (held > 0)
      return async () => {
        await wait(held);
        await complete();
      };
    await complete();
  }

  async function recover({ contextOnly = false } = {}) {
    if (!enabled) return;
    requireValue(
      typeof build === "function" && typeof artifacts?.put === "function" && typeof artifacts?.get === "function",
    );
    const started = now();
    // This is the only recovery owner. Fixed family reads avoid queue scans or
    // competition with serializer claims; one failed family cannot stop another.
    async function recoverFamilies(outputs) {
      const held = [];
      for (const output of outputs) {
        if (now() - started >= 45_000) break;
        try {
          const finish = await attempt(output);
          // A held handoff never delays the families after it.
          if (finish) held.push(finish().catch(() => {}));
        } catch {
          /* Durable task/lease remains recoverable. */
        }
      }
      await Promise.all(held);
    }
    if (!contextOnly) return recoverFamilies(recoveryOutputs);
    await Promise.all(recoveryLanes(recoveryOutputs).map(recoverFamilies));
  }

  async function authorizedState(output, assetPath, record, withdrawalOutput, retainedAggregate, withdrawalReader) {
    const authority = await runReadOnlyTransaction(firestore, async (transaction) => {
      const state = (await transaction.get(stateRef(output))).data();
      if (!state) return null;
      if (output === "home" && (await pageOwnsHomeInTransaction({ firestore, transaction, marker: state })))
        return null;
      const source = state.contextOnly
        ? dependency(null)
        : dependency((await transaction.get(firestore.doc(`cmsPosts/${state.postId}`))).data());
      return { state, source, context: await currentContext(transaction) };
    });
    if (!authority) return null;
    const { state, source, context } = authority;
    if (assetPath) {
      const good = lastGood(state);
      const selected = good && (await receiptFiles(good.receipt, output, AbortSignal.timeout(ATTEMPT_MS)));
      if (!selected?.some((file) => file.path === assetPath)) {
        const previous = state.previousAssets;
        if (!previous?.good || previous.expiresAt <= now()) return null;
        const files = await receiptFiles(previous.good.receipt, output, AbortSignal.timeout(ATTEMPT_MS));
        if (!files.some((file) => file.path === assetPath)) return null;
        const prior = selectServingState(
          { ...state, status: "pending", receipt: null, lastGood: previous.good },
          source,
          context,
          now(),
        );
        return { ...prior, expiresAt: Math.min(prior.expiresAt, previous.expiresAt) };
      }
    }
    return selectServingState(
      state,
      source,
      context,
      now(),
      record,
      withdrawalOutput,
      retainedAggregate,
      withdrawalReader,
    );
  }
  async function receiptFiles(receipt, output, signal) {
    if (!receipt.fileManifest) return [...receipt.manifest, ...(receipt.assets ?? [])];
    const files = await readRecordManifest({ receipt, output, artifacts, signal, scope: firestore.projectId });
    requireValue(digest(files) === receipt.digest);
    return files;
  }

  /**
   * @param {Request} request
   * @param {{withdrawalCatalog?: boolean, withdrawnAddresses?: boolean, meaningWithdrawalSources?: boolean, retainedAggregate?: boolean, withdrawalReader?: {recordReaderSha?: string, removesLinks?: boolean}, recordAuthority?: {
   *   path: string, family: string, contextRevision: number, rendererSha: string
   * }, takeBytes?: (bytes: Uint8Array | null, file: {digest: string, size: number}) => void, held?: string}} [options]
   * `takeBytes` gets the bytes of a 200 answer to a GET, and the Response then has no body: a Response makes
   * its own copy of its bytes, twice. `held` is the digest of a file that the caller has. When that is the file
   * of this answer, storage is not read and `takeBytes` gets null. Every other check stays (#2098).
   */
  async function serve(
    request,
    {
      takeBytes,
      held,
      withdrawalCatalog = false,
      withdrawnAddresses = false,
      meaningWithdrawalSources = false,
      retainedAggregate = false,
      withdrawalReader,
      recordAuthority,
    } = {},
  ) {
    const reader = {
      withdrawalCatalog,
      withdrawnAddresses,
      meaningWithdrawalSources,
      retainedAggregate,
      withdrawalReader,
      takeBytes,
      held,
    };
    let path = new URL(request.url).pathname;
    let output = backgroundOutputForPath(path);
    const asset = isBackgroundAssetPath(path);
    let malformed = false;
    for (let count = 0; count < 32 && /%[a-f0-9]{2}/i.test(path); count++) {
      try {
        path = decodeURIComponent(path);
      } catch {
        path = path.replace(/%[a-f0-9]{2}/gi, (value) => String.fromCharCode(parseInt(value.slice(1), 16)));
        malformed = true;
      }
      output ??= backgroundOutputForPath(path);
    }
    if (/%[a-f0-9]{2}/i.test(path)) return unavailable();
    if (!output && !asset) return null;
    if (malformed || !canonicalPath(path)) return unavailable();
    if (!["GET", "HEAD"].includes(request.method))
      return new Response(null, { status: 405, headers: { "Cache-Control": "no-store" } });
    if (asset) {
      // Only manifests still eligible for readers can expose their old graph.
      // No release history or arbitrary storage path is addressable.
      let failed = null;
      for (const family of SUPPORTED_OUTPUTS) {
        const response = await serveOutput(request, path, family, reader);
        if (response?.status === 200) return response;
        if (response?.status === 503 && (!failed || response.headers.has("x-njpbs-unavailable-reason")))
          failed = response;
      }
      return failed ?? new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
    }
    const ownedRecord = recordAuthority?.path === path ? recordAuthority : undefined;
    return serveOutput(request, path, output, reader, ownedRecord);
  }

  // The CMS deploys before the Worker switch. An old Worker cannot prove that
  // it will remove withdrawn entries, so it cannot receive these bytes.
  const withdrawalFence = (state, { withdrawalCatalog, withdrawnAddresses }) =>
    state.withdrawn && withdrawnAddresses
      ? { revision: state.withdrawn.revision, withdrawn: state.withdrawn }
      : state.requiredWithdrawalRevision !== null
        ? withdrawalCatalog
          ? { revision: state.requiredWithdrawalRevision }
          : false
        : state.withdrawn
          ? false
          : null;
  async function serveOutput(request, path, output, reader, record) {
    try {
      const assetPath = isBackgroundAssetPath(path) ? path : null;
      // Older Workers only check result URLs. Require a separate opt-in to
      // filter copied text. They send it for the meaning index alone, so a
      // Pagefind path with it comes from a Worker that filters result files too.
      const withdrawalOutput = output === "search" && reader.meaningWithdrawalSources ? "meaningSearch" : output;
      // A retained aggregate may name a withdrawn item. Detail authority, Home,
      // and the separate Pagefind asset graph keep their regular checks.
      const retainedAggregate =
        reader.retainedAggregate &&
        !assetPath &&
        output !== "home" &&
        (output !== "search" || path === "/search/meaning-index.json");
      let state = await authorizedState(
        output,
        assetPath,
        record,
        withdrawalOutput,
        retainedAggregate,
        reader.withdrawalReader,
      );
      // Disabling admission never discards an existing fence or tombstone.
      if (!state) return null;
      // The CMS deploys before the Worker switch. An old Worker cannot prove
      // that it will apply the catalog, so it cannot receive these bytes.
      if (withdrawalFence(state, reader) === false) return unavailable("background-withdrawal-unverified");
      const lookupPath = path.endsWith("/index.html")
        ? path.slice(0, -10)
        : /^\/(posts|programs|shows|events)$/.test(path) || (output === VIDEO_CATALOG_OUTPUT && !path.endsWith("/"))
          ? `${path}/`
          : path;
      const signal = AbortSignal.timeout(ATTEMPT_MS);
      for (let attempt = 0; attempt < 2; attempt++) {
        const files = await receiptFiles(state.receipt, output, signal);
        const file = files.find((value) => value.path === lookupPath);
        if (!file && withdrawalFence(state, reader) !== null) return unavailable("background-withdrawal-unverified");
        if (!file) return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
        const load = async () => {
          const stored = await artifacts.get(file.key, { signal, size: file.size });
          requireValue(stored instanceof Uint8Array && hash(stored) === file.digest);
          return stored;
        };
        // Each build names new style and script files, so memory would keep every old one.
        const inMemory = !assetPath && listMemory?.holds(output) === true;
        const taken = request.method === "GET" && reader.takeBytes !== undefined;
        const bytes =
          taken && reader.held === file.digest
            ? null
            : await bounded(() => (inMemory ? listMemory.read(file, load) : load()), signal);
        requireValue(bytes === null || bytes.length === file.size);
        const current = await authorizedState(
          output,
          assetPath,
          record,
          withdrawalOutput,
          retainedAggregate,
          reader.withdrawalReader,
        );
        requireValue(current);
        const fence = withdrawalFence(current, reader);
        if (fence === false) return unavailable("background-withdrawal-unverified");
        // A successful replacement during this read is a normal handoff.
        if (current.receipt.digest !== state.receipt.digest) {
          state = current;
          continue;
        }
        if (taken) reader.takeBytes(bytes, { digest: file.digest, size: file.size });
        return new Response(taken || request.method === "HEAD" ? null : bytes, {
          status: 200,
          headers: {
            "Cache-Control": "no-store",
            "Content-Type": file.contentType,
            "X-Content-Type-Options": "nosniff",
            "X-Njpbs-Background-Renderer-Sha": current.receipt.rendererSha,
            "X-Njpbs-Background-Context-Sha256": current.receipt.contextDigest,
            ...(RECORD_FAMILIES.includes(output)
              ? { "X-Njpbs-Background-Context-Revision": String(current.receipt.recordContextRevision) }
              : {}),
            "X-Njpbs-Background-Revision": String(current.receipt.revision),
            ...(Array.isArray(current.receipt.assets) ? { "X-Njpbs-Background-Assets": "verified" } : {}),
            "X-Njpbs-Background-State": current.stale ? "stale" : "current",
            "X-Njpbs-Background-Verified-At": String(current.receipt.verifiedAt),
            ...(fence === null ? {} : { "X-Njpbs-Background-Withdrawal-Revision": String(fence.revision) }),
            ...(fence?.withdrawn ? { [WITHDRAWN_ADDRESSES_HEADER]: JSON.stringify(fence.withdrawn) } : {}),
            ...(inMemory ? { [FILE_DIGEST_HEADER]: file.digest } : {}),
            ...(current.expiresAt === null ? {} : { "X-Njpbs-Background-Expires-At": String(current.expiresAt) }),
          },
        });
      }
      return unavailable();
    } catch (error) {
      return unavailable(error?.code === "background-withdrawal-unverified" ? error.code : undefined);
    }
  }
  const prepareRepairInTransaction = (input) => prepareKnownInTransaction({ ...input, repair: true });
  return { prepareInTransaction, prepareRepairInTransaction, recover, serve };
}

module.exports = {
  BackgroundContractError,
  WITHDRAWN_ADDRESSES_HEADER,
  FILE_DIGEST_HEADER,
  createPostBackgroundOutputs,
  recoveryLanes,
  outputForPath,
  backgroundOutputForPath,
  dependency,
  lastGood,
  MAX_STALE_MS,
  ALERT_AFTER_MS,
  backgroundHealth,
  selectServingState,
  OUTPUTS,
  SUPPORTED_OUTPUTS,
  isBackgroundAssetPath,
  pageOwnsHomeInTransaction,
};
