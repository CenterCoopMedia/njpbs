"use strict";
const { Filter } = require("firebase-admin/firestore");
const { operatorRefusal } = require("./operator-refusal");

const { everyPost } = require("./settings-proof-scope");
const { postRoutePath, postRoutePaths } = require("./post-slug-contract");
const { createHash } = require("node:crypto");
const { publiclyVisible } = require("./public-video-references");
const { readNoBuildPostOwner } = require("./no-build-post-ownership");
const { readNoBuildPostDecisionInTransaction } = require("./no-build-post-publication");
const { joinedRecordIds } = require("./joined-records");
const { contentLink } = require("./content-link");
const {
  readPublicContextRevisionInTransaction,
  publicContextDigest,
  publicContextDigestInRange,
} = require("./public-context-revision");
const {
  withinWakeDeadline,
  wakeReadTimeout,
  endedByWake,
  verifyPublicHtml,
  readPublicPostAfterRefresh,
} = require("./no-build-post-recovery");

const { recordedReads, readSettingsInputs } = require("./settings-proof-transaction");

// Only a Post that readers can open counts here. Withdrawn Posts and Post bodies stay out of the
// read, so test Posts do not use up this bound (#2067).
const MAX_POSTS = 5000;
const ROSTER_FIELDS = [
  "deleted",
  "publiclyVisible",
  "status",
  "published.sourceVersion",
  "published.publishedAt",
  "published.metadata",
];
const PROOF_BATCH_SIZE = 8;
const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
function refuse(postId, reason) {
  throw operatorRefusal(Object.assign(new Error(`The settings Post proof for ${postId} ${reason}.`), { status: 409 }));
}

/** The published roster, not the admitted catalog or sitemap, defines coverage.
 * Private later drafts do not change this roster or its public source seal.
 * `onProof` receives the entry and the reads of each Post; `proved` holds those that are still current. */
async function postSettingsCoverage({
  firestore,
  transaction: shared,
  identity,
  target,
  codeCapture,
  showsPost = everyPost,
  proved = [],
  onProof = undefined,
}) {
  const provedEntries = new Map(proved.map(({ entry }) => [entry.postId, entry]));
  const recordId = identity.recordId ?? identity.documentId;
  const [rows, pointer, revision] = await Promise.all([
    showsPost
      ? shared.get(
          firestore
            .collection("cmsPosts")
            .where("published.metadata.type", "==", "post")
            .where(Filter.or(Filter.where("publiclyVisible", "==", true), Filter.where("status", "==", "published")))
            .select(...ROSTER_FIELDS, ...(recordId ? ["published.blocks"] : []))
            .limit(MAX_POSTS + 1),
        )
      : { size: 0, docs: [] },
    shared.get(firestore.doc("system/publicDeployment")),
    readPublicContextRevisionInTransaction(shared, firestore),
  ]);
  if (rows.size > MAX_POSTS) refuse("the published roster", "exceeds its bound");
  const deployment = pointer.data();
  // Unrelated context jobs advance the shared revision; a Post may serve this publication's context or any later one (#790).
  if (
    deployment?.activeCommitSha !== identity.rendererSha ||
    !(revision >= identity.contextRevision) ||
    publicContextDigest(identity.contextRevision) !== identity.contextDigest
  ) {
    refuse("the published roster", "has a changed renderer or public context");
  }
  const inRange = (contextDigest) =>
    publicContextDigestInRange(contextDigest, revision, { floorRevision: identity.contextRevision });
  const ctaSettings = recordId ? await shared.get(firestore.doc("cmsSettings/story-ctas")) : null;
  const ctaIds = require("./story-cta-dependencies").storyCtaNewsletterIds(ctaSettings?.data());
  const required = rows.docs
    .filter((row) => {
      const document = row.data(),
        published = document.published;
      return (
        publiclyVisible(document) &&
        showsPost(published.metadata) &&
        (!recordId ||
          joinedRecordIds(published.blocks).includes(recordId) ||
          (published.metadata.disableStoryCtas !== true && ctaIds.includes(recordId)))
      );
    })
    .sort((a, b) => a.id.localeCompare(b.id));
  const missingPosts = [];
  const entries = [];
  // Native decisions share one snapshot; independent Posts need not wait for
  // every preceding Post's SDK round trips before starting their own checks.
  const provePost = async (row, transaction) => {
    const owner = await readNoBuildPostOwner({ firestore, transaction, postId: row.id });
    const metadata = row.data().published.metadata;
    // Either address of the slug reaches its owner; the receipt names the section.
    const path = postRoutePath(metadata.slug, false);
    const link = contentLink(metadata, path);
    const destination = link.external ? { contentRedirectUrl: link.href } : {};
    if (!owner.state?.operationId || owner.state.mode === "static") {
      if (!codeCapture) return { missingPost: row.id };
      const readCodePost = (codePath) =>
        require("./no-build-code-post-consumer").readCodePostConsumerInTransaction({
          firestore,
          transaction,
          path: codePath,
          rendererSha: identity.rendererSha,
          target,
          capture: codeCapture,
        });
      let decision = await readCodePost(path);
      // A code frame at the other section of the same slug names its canonical address.
      if (decision.kind === "code-post-alias" && postRoutePaths(metadata.slug).includes(decision.location)) {
        decision = await readCodePost(decision.location);
      }
      if (
        decision.kind !== "code-post" ||
        decision.receipt.postId !== row.id ||
        !(decision.receipt.contextRevision >= identity.contextRevision) ||
        !inRange(decision.receipt.contextDigest)
      ) {
        return { missingPost: row.id };
      }
      return {
        entry: {
          kind: "code-post",
          postId: row.id,
          receipt: decision.receipt,
          sourceDigest: digest(decision.published),
          ...destination,
        },
      };
    }
    if (![metadata.slug, ...(metadata.previousSlugs ?? [])].every((slug) => owner.state.ownedSlugs.includes(slug))) {
      refuse(row.id, "does not retain every published route");
    }
    const decision = await readNoBuildPostDecisionInTransaction({
      firestore,
      transaction,
      path,
      rendererSha: identity.rendererSha,
    });
    if (
      decision.kind !== "post" ||
      decision.receipt.postId !== row.id ||
      decision.receipt.rendererSha !== identity.rendererSha ||
      !inRange(decision.receipt.contextDigest)
    ) {
      refuse(row.id, "has no current request-time detail");
    }
    return {
      entry: { postId: row.id, receipt: decision.receipt, sourceDigest: digest(decision.published), ...destination },
    };
  };
  const results = await readSettingsInputs(required, async (row) => {
    if (provedEntries.has(row.id)) return { entry: provedEntries.get(row.id) };
    const { reads, transaction } = recordedReads(shared);
    const result = await provePost(row, transaction);
    if (result.entry) onProof?.({ entry: result.entry, reads });
    return result;
  });
  for (const result of results) {
    if (result.missingPost) missingPosts.push(result.missingPost);
    else entries.push(result.entry);
  }
  // A withdrawal or republication during IO must invalidate the captured roster, even when it
  // removes a required detail: the Post then leaves or joins these rows. Each entry seals the
  // body of its own Post.
  const rosterDigest = digest(
    rows.docs
      .map((row) => ({ id: row.id, published: row.data().published, visible: publiclyVisible(row.data()) }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  );
  return {
    entries,
    missingPosts,
    rosterDigest,
    deploymentGeneration: deployment.activeGeneration,
    deploymentId: deployment.activeDeploymentId,
  };
}

async function readPostSettingsReceipt({ entry, target, headers, fetchPublic, signal }) {
  const expected = entry.receipt;
  const codePost = entry.kind === "code-post";
  const path = codePost ? expected.canonicalPath : postRoutePath(expected.slug, expected.spotlight === true);
  const status = entry.contentRedirectUrl ? 302 : 200;
  const response = await readPublicPostAfterRefresh(`${target.origin}${path}`, fetchPublic, signal, headers);
  try {
    if (
      response.status !== status ||
      response.headers.get("cache-control") !== "no-store" ||
      response.headers.get("x-njpbs-content-source") !== (codePost ? "cms-code-post-context" : "cms-no-build") ||
      response.headers.get("x-njpbs-renderer-sha") !== expected.rendererSha ||
      response.headers.get("x-njpbs-context-sha256") !== expected.contextDigest ||
      response.headers.get("x-njpbs-source-version") !== String(expected.sourceVersion) ||
      (status === 200 && !response.headers.get("content-type")?.startsWith("text/html")) ||
      (status === 302 &&
        (response.headers.get("location") !== entry.contentRedirectUrl ||
          response.headers.get("x-robots-tag") !== "noindex, nofollow"))
    ) {
      refuse(entry.postId, `has an unavailable public receipt at ${path}`);
    }
    if (codePost) {
      const seals = {
        "x-njpbs-public-context-revision": String(expected.contextRevision),
        "x-njpbs-code-generation": String(expected.code.generation),
        "x-njpbs-code-receipt-sha256": expected.code.artifactReceiptDigest,
        "x-njpbs-code-context-sha256": expected.codeContextDigest,
        "x-njpbs-code-post-frame-sha256": expected.codeFrameDigest,
        "x-njpbs-input-source-sha256": expected.inputSourceDigest,
        "x-njpbs-snapshot-sha256": expected.snapshotDigest,
      };
      if (
        Object.entries(seals).some(([key, value]) => response.headers.get(key) !== value) ||
        response.headers.has("x-njpbs-publication-operation") ||
        response.headers.has("x-njpbs-admission-revision") ||
        !/^[a-f0-9]{64}$/.test(response.headers.get("x-njpbs-input-sha256") ?? "")
      )
        refuse(entry.postId, "has a changed CODE receipt");
    } else if (
      response.headers.get("x-njpbs-publication-operation") !== expected.operationId ||
      response.headers.get("x-njpbs-admission-revision") !== String(expected.admissionRevision)
    ) {
      refuse(entry.postId, `has an unavailable public receipt at ${path}`);
    }
    return {
      postId: entry.postId,
      path,
      htmlDigest: status === 200 ? await verifyPublicHtml(response, 2 * 1024 * 1024, true) : null,
    };
  } finally {
    await response.body?.cancel().catch(() => {});
  }
}

/** Bound concurrent public reads and header/body time together. Every batch
 * must finish; a rejected or timed-out detail cannot acknowledge a subset.
 * A read ends on its answer or on the wake's deadline, with no shorter cap (#1208). */
async function readSettingsProofs(values, read, { deadline, now, onFailure = undefined }) {
  const results = [];
  for (let offset = 0; offset < values.length; offset += PROOF_BATCH_SIZE) {
    if (now() >= deadline) throw wakeReadTimeout();
    let wakeEnded = false;
    const batch = await Promise.allSettled(
      values.slice(offset, offset + PROOF_BATCH_SIZE).map(async (value) => {
        try {
          return await withinWakeDeadline(deadline - now(), (signal) => read(value, signal));
        } catch (error) {
          if (!onFailure) throw error;
          wakeEnded ||= endedByWake(error);
          return onFailure(value, error);
        }
      }),
    );
    // A genuine read failure wins over a sibling read the deadline cut, so it is never taken for a wake end.
    const rejected = batch.filter((result) => result.status === "rejected");
    const failed = rejected.find((result) => !endedByWake(result.reason)) ?? rejected[0];
    if (failed) throw failed.reason;
    results.push(...batch.map((result) => result.value));
    if (wakeEnded) break;
  }
  return results;
}

/** Cover an ordered prefix of one exact roster. A wake can lose its unfinished
 * batch, but settlement of its lease saves each complete batch from that wake.
 * A Post that fails does not stop the others: `open` keeps its place in the roster, and after the last Post
 * the next runs read only those (#2164). */
async function readPostSettingsProof({ coverage, target, headers, fetchPublic, now, deadline, proof }) {
  const { entries } = coverage;
  const coverageDigest = digest([target.origin, coverage]);
  const prior = proof.postCheckpoint;
  const resumes =
    prior?.coverageDigest === coverageDigest &&
    Number.isSafeInteger(prior.verified) &&
    prior.verified > 0 &&
    prior.verified <= entries.length;
  if (prior && !resumes) proof.recordPostCheckpoint(null);
  let verified = resumes ? prior.verified : 0;
  let open = (resumes && prior.open) || [];
  const scanning = verified < entries.length;
  const places = scanning ? [...entries.keys()].slice(verified) : open;
  let read = 0,
    error;
  while (read < places.length && now() < deadline) {
    const batch = places.slice(read, read + PROOF_BATCH_SIZE);
    const failed = new Set();
    let cut = false;
    await readSettingsProofs(
      batch,
      (place, signal) => readPostSettingsReceipt({ entry: entries[place], target, headers, fetchPublic, signal }),
      {
        deadline,
        now,
        onFailure(place, reason) {
          if (endedByWake(reason)) cut = true;
          else {
            failed.add(place);
            error ??= reason;
          }
        },
      },
    );
    if (cut) break;
    read += batch.length;
    if (scanning) verified += batch.length;
    open = [...open.filter((place) => !batch.includes(place)), ...failed];
    proof.recordPostCheckpoint({ coverageDigest, verified, ...(open.length ? { open } : {}) });
  }
  // Not ready means this wake's deadline ended the reads; the next wake continues them.
  const ended = read === places.length && now() < deadline;
  return {
    ready: ended && !open.length,
    advanced: scanning ? read > 0 : open.length < places.length,
    ...(ended && open.length ? { failed: open.map((place) => entries[place].postId), error } : {}),
  };
}

module.exports = { postSettingsCoverage, readPostSettingsReceipt, readSettingsProofs, readPostSettingsProof };
