"use strict";

const { randomUUID } = require("node:crypto");
const { DeleteObjectCommand } = require("@aws-sdk/client-s3");
const {
  publicCopies,
  publiclyVisible,
  previousVideoCopies,
  pendingPublicRevision,
  scheduledVideoAssetIds,
} = require("./public-video-references");
const { PUBLIC_VIDEO_COLLECTION, PUBLIC_VIDEO_OPERATION_MS, PublicVideoError } = require("./public-video");
const { publicVideoUrls } = require("./video-block");
const { AUDIT_COLLECTIONS, adminLogEntry } = require("./audit");
const { RECHECK_MS, retiredCopies } = require("./retired-video-copies");
const { queuePublicVideoCopyAlert } = require("./staff-access-notification");
const { addressesInUse, scanAddresses } = require("./written-video-addresses");
const { contentRows } = require("./source-video-replacement-publication");

const REQUEST_COLLECTION = "cmsPublicVideoWithdrawals";
const RETRY_MS = PUBLIC_VIDEO_OPERATION_MS;
// Recovery retries every 15 minutes. A deletion that fails for this long needs a person or an agent.
const FAILURE_ALERT_MS = 60 * 60_000;
const RECOVERY_BATCH = 10;
const RECOVERY_URLS = 20;
const RECOVERY_MS = 180_000;

function withdrawalRequest(current, urls, now) {
  return {
    ...current,
    revision: randomUUID(),
    urls: [...new Set([...(current?.urls ?? []), ...urls])],
    nextAttemptAt: now + RETRY_MS,
  };
}

// Release only the URLs this copy queued in beforeCopy. A content withdrawal
// queues only URLs that were already public, which beforeCopy never owns.
function releaseWithdrawalOwnership(transaction, requestRef, snapshot, protectedUrls) {
  if (!protectedUrls.length) return true;
  const request = snapshot.data();
  if (!Array.isArray(request?.urls) || !protectedUrls.every((url) => request.urls.includes(url))) {
    // Restore durable intent in a committed transaction before the caller
    // reports failure; throwing here would roll the repair back too.
    transaction.set(
      requestRef,
      withdrawalRequest(Array.isArray(request?.urls) ? request : null, protectedUrls, Date.now()),
    );
    return false;
  }
  const remaining = request.urls.filter((url) => !protectedUrls.includes(url));
  if (remaining.length) {
    transaction.set(requestRef, { ...request, revision: randomUUID(), urls: remaining });
  } else {
    transaction.delete(requestRef);
  }
  return true;
}

// A separate record cannot be overwritten by an in-flight copy. Persist the
// entire event's intent before attempting any provider configuration or claim.
async function persistRequests({ firestore, removed, now, log }) {
  const requests = [];
  for (const [assetId, urls] of removed) {
    const ref = firestore.collection(REQUEST_COLLECTION).doc(assetId);
    const request = await firestore
      .runTransaction(async (tx) => {
        const current = (await tx.get(ref)).data();
        const next = withdrawalRequest(current, urls, now);
        tx.set(ref, next);
        return next;
      })
      .catch((error) => withdrawalFailure(log, assetId, "persist", error));
    requests.push({ ref, request });
  }
  return requests;
}

/**
 * Sorts replaced copies before their deletion. A copy that is still written somewhere leaves this
 * withdrawal, with the records that have its address. A copy that the scan did not cover waits.
 */
async function proveUnwritten({ firestore, transaction, rows, scan }) {
  if (!rows.length) return { stillWritten: [], unproven: [] };
  const scanned = (row) => row.data().urls.every((url) => scan.urls.has(url));
  const places = await addressesInUse({ firestore, transaction, scan });
  return {
    stillWritten: rows
      .filter(scanned)
      .map((row) => ({
        row,
        places: places.filter((place) => place.urls.some((url) => row.data().urls.includes(url))),
      }))
      .filter((entry) => entry.places.length),
    unproven: rows.filter((row) => !scanned(row)).flatMap((row) => row.data().urls),
  };
}

/** Without a scan, this claims nothing when a copy needs the proof. It returns the addresses to scan. */
async function claimWithdrawal({ firestore, assetId, urls, now, scan, queueAlerts, maxUrls = Infinity }) {
  const ref = firestore.collection(PUBLIC_VIDEO_COLLECTION).doc(assetId);
  const requestRef = firestore.collection(REQUEST_COLLECTION).doc(assetId);
  return firestore.runTransaction(async (tx) => {
    const [snapshot, requestSnapshot] = await tx.getAll(ref, requestRef);
    const record = snapshot.data() ?? {};
    // Claim only URLs still requested. A copy that succeeded after this request
    // was read released its URLs from the row; the captured list is stale.
    const requested = requestSnapshot.data()?.urls ?? [];
    const claimed = urls.filter((url) => requested.includes(url));
    if (record.operation?.expiresAt > now) {
      throw new PublicVideoError("This video's public copy is changing. Withdrawal will retry.", 503);
    }
    const candidates = new Set([
      ...claimed,
      ...(record.pendingWithdrawalUrls ?? []),
      ...(record.operation?.kind === "withdraw" ? record.operation.urls : []),
    ]);
    // A canceled schedule names no address, and it can be the last use of a replaced video.
    const { docs: retired, held, releasing } = await retiredCopies({ firestore, transaction: tx, assetId });
    if (candidates.size === 0 && held.length === 0) return { ref, remainingUrls: [] };
    let scheduledUse = false;
    let liveUse = false;
    const usedUrls = new Set();
    for await (const document of contentRows(firestore, tx)) {
      const current = document.data();
      for (const copy of publicCopies(current)) {
        usedUrls.add(copy.url);
        if (copy.assetId === assetId) liveUse = true;
      }
      if (scheduledVideoAssetIds(current).includes(assetId)) scheduledUse = true;
    }
    // A replaced copy keeps its 14 days only while the video is still public. When staff
    // take the video off every page, the copies that a replacement left behind go with it.
    const inUse = liveUse || scheduledUse;
    const current = record.revoked !== true ? record.media : null;
    const currentUrls = current ? publicVideoUrls(current) : [];
    // The last page can still have an older snapshot of the same video. Once it
    // leaves, withdraw the full current copy even if it never reached that page.
    if (!inUse && currentUrls.some((url) => candidates.has(url))) {
      for (const url of currentUrls) candidates.add(url);
    }
    for (const url of held.flatMap((row) => row.data().urls)) {
      if (inUse) candidates.delete(url);
      else candidates.add(url);
    }
    const leaving = [...releasing, ...(inUse ? [] : held)];
    if (leaving.length && !scan) return { ref, unscanned: leaving.flatMap((row) => row.data().urls) };
    const { stillWritten, unproven } = await proveUnwritten({ firestore, transaction: tx, rows: leaving, scan });
    for (const { row, places } of stillWritten) {
      const { urls: kept, expiresAt, linkAlerted } = row.data();
      for (const url of kept) candidates.delete(url);
      // A copy inside its 14 days keeps its own date. The check at that date can raise the alert.
      if (expiresAt !== null) continue;
      tx.update(row.ref, { expiresAt: now + RECHECK_MS, linkAlerted: true });
      if (queueAlerts && !linkAlerted)
        queuePublicVideoCopyAlert(tx, firestore, { reason: "linked", assetId, key: row.id, places }, new Date(now));
    }
    const outstanding = [...candidates];
    for (const url of [...usedUrls, ...unproven]) candidates.delete(url);
    // Scheduling reads this same asset record transactionally, without storing
    // public URLs on the working draft. Retain only its usable current copy;
    // older withdrawn versions and already-revoked copies remain candidates.
    const retained = scheduledUse ? currentUrls : liveUse ? (current?.captions ?? []).map(({ url }) => url) : [];
    const deferred = retained.filter((url) => candidates.delete(url));
    const selected = [...candidates].slice(0, maxUrls);
    const remainingUrls = outstanding.filter((url) => !selected.includes(url));
    deferred.push(...[...candidates].slice(maxUrls));
    delete record.pendingWithdrawalUrls;
    if (deferred.length) record.pendingWithdrawalUrls = deferred;
    if (candidates.size === 0) {
      if (deferred.length || snapshot.data()?.pendingWithdrawalUrls) tx.set(ref, record);
      return { ref, remainingUrls, stillWritten: stillWritten.length };
    }
    const operation = {
      id: randomUUID(),
      kind: "withdraw",
      urls: selected,
      expiresAt: now + PUBLIC_VIDEO_OPERATION_MS,
    };
    tx.set(ref, {
      ...record,
      operation,
      revoked: record.revoked === true || candidates.has(record.media?.url) || candidates.has(record.media?.posterUrl),
    });
    // This operation deletes the last addresses of these replaced copies.
    const finished = retired.filter(
      (row) =>
        row.data().urls.some((url) => selected.includes(url)) &&
        !row.data().urls.some((url) => remainingUrls.includes(url)),
    );
    return { ref, operation, remainingUrls, finished, stillWritten: stillWritten.length };
  });
}

function validatePurgeConfig(config) {
  if (!/^[a-f0-9]{32}$/.test(config?.zoneId ?? "") || !config?.token?.trim()) {
    throw new PublicVideoError("Public video cache withdrawal is not configured.", 503);
  }
}

async function purgeCopies({ urls, config, fetchImpl, signal = undefined }) {
  for (let offset = 0; offset < urls.length; offset += 100) {
    const timeout = AbortSignal.timeout(10_000);
    const response = await fetchImpl(`https://api.cloudflare.com/client/v4/zones/${config.zoneId}/purge_cache`, {
      method: "POST",
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: {
        Authorization: `Bearer ${config.token}`,
        "Content-Type": "application/json",
      },
      // An exact version path prefix also purges query/header cache variants.
      body: JSON.stringify({
        prefixes: urls.slice(offset, offset + 100).map((url) => url.slice("https://".length)),
      }),
    });
    if (!response.ok || (await response.json())?.success !== true) {
      throw new PublicVideoError("Public video cache withdrawal is pending.", 503);
    }
  }
  // Callers delete each object before the purge. A delete of a wrong key and a
  // purge are both acknowledged, so only a public read proves the copy is gone.
  // Reads of one purge batch run together, so a batch costs one read timeout.
  for (let offset = 0; offset < urls.length; offset += 100) {
    await Promise.all(
      urls.slice(offset, offset + 100).map(async (url) => {
        const timeout = AbortSignal.timeout(10_000);
        const response = await fetchImpl(url, {
          method: "GET",
          redirect: "error",
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
        await response.body?.cancel();
        if (response.status !== 404 && response.status !== 410) {
          throw new PublicVideoError("A withdrawn public copy is still served.", 503);
        }
      }),
    );
  }
}

function withdrawalFailure(log, assetId, stage, error) {
  // Retain durable intent. Provider errors can include credentials or headers.
  log.error("public video withdrawal pending", {
    assetId,
    stage,
    reason: error instanceof PublicVideoError ? error.message : "Withdrawal failure",
  });
  throw new PublicVideoError("Public video withdrawal is pending. It will retry.", 503);
}

/** The copies are gone, so their row goes too. The audit log names the ones that kept their 14 days. */
function finishRetiredCopy({ firestore, transaction, row }) {
  const { assetId, urls, expiresAt } = row.data();
  transaction.delete(row.ref);
  if (expiresAt !== null) return;
  transaction.create(
    firestore.collection(AUDIT_COLLECTIONS.adminLogs).doc(),
    adminLogEntry({
      actorUid: "system:video-replacement-cleanup",
      action: "media.video.public_copy.expire",
      target: `mediaSourceAssets/${assetId}`,
      after: { urls },
    }),
  );
}

/**
 * A failed deletion gives the public-copy slot back at once and keeps its addresses for the retry.
 * A withdrawal that has failed for an hour raises one alert.
 */
async function recordFailure({ firestore, requestRef, claim, stage, now, queueAlerts }) {
  await firestore.runTransaction(async (tx) => {
    const request = (await tx.get(requestRef)).data();
    const record = claim?.operation ? (await tx.get(claim.ref)).data() : undefined;
    if (record && record.operation?.id === claim.operation.id) {
      const { operation, ...kept } = record;
      const pendingWithdrawalUrls = [...new Set([...(kept.pendingWithdrawalUrls ?? []), ...operation.urls])];
      tx.set(claim.ref, { ...kept, pendingWithdrawalUrls });
    }
    if (!request) return;
    const failingSince = request.failingSince ?? now;
    const alert = queueAlerts && !request.failureAlerted && now - failingSince >= FAILURE_ALERT_MS;
    tx.update(requestRef, { failingSince, ...(alert ? { failureAlerted: true } : {}) });
    if (!alert) return;
    const { id: assetId } = requestRef;
    const key = `${assetId}-${failingSince}`;
    queuePublicVideoCopyAlert(tx, firestore, { reason: "failing", assetId, key, stage }, new Date(now));
  });
}

// Both event delivery and scheduled recovery run this one cleanup path.
function createWithdrawalAttempt({
  firestore,
  r2Fn,
  purgeConfigFn,
  fetchImpl = fetch,
  now = Date.now,
  log = console,
  queueAlerts = true,
}) {
  return async ({ ref: requestRef, request }, { maxUrls = Infinity, deadline = Infinity } = {}) => {
    const assetId = requestRef.id;
    const networkSignal = (timeout) => {
      const remaining = deadline - now();
      if (remaining <= 0) throw new PublicVideoError("Public video recovery time limit reached.", 503);
      return AbortSignal.timeout(Math.min(timeout, remaining));
    };
    let stage = "configuration";
    let claim;
    try {
      const config = purgeConfigFn();
      validatePurgeConfig(config);
      const r2 = r2Fn();
      stage = "claim";
      const claimWith = (scan) =>
        claimWithdrawal({ firestore, assetId, urls: request.urls, now: now(), scan, queueAlerts, maxUrls });
      claim = await claimWith();
      if (claim.unscanned) claim = await claimWith(await scanAddresses(firestore, claim.unscanned));
      if (claim.stillWritten) log.warn("Replaced public video copy is still linked", { assetId });
      if (claim.operation) {
        stage = "delete";
        for (const url of claim.operation.urls) {
          await r2.client.send(
            new DeleteObjectCommand({
              Bucket: r2.bucket,
              Key: new URL(url).pathname.slice(1),
            }),
            { abortSignal: networkSignal(30_000) },
          );
        }
        stage = "purge";
        await purgeCopies({
          urls: claim.operation.urls,
          config,
          fetchImpl: (url, options) => fetchImpl(url, { ...options, signal: networkSignal(10_000) }),
        });
        stage = "complete";
        await firestore.runTransaction(async (tx) => {
          const current = await tx.get(claim.ref);
          if (current.data()?.operation?.id !== claim.operation.id) {
            throw new PublicVideoError("Public video withdrawal lost its operation.", 503);
          }
          const record = current.data();
          delete record.operation;
          tx.set(claim.ref, record);
          for (const row of claim.finished) finishRetiredCopy({ firestore, transaction: tx, row });
        });
      }
      stage = "acknowledge";
      await firestore.runTransaction(async (tx) => {
        const current = (await tx.get(requestRef)).data();
        // A later content event owns its own revision, including a new request
        // for the same URL. Never acknowledge it with this older attempt.
        if (current?.revision !== request.revision) return;
        if (claim.remainingUrls.length)
          tx.set(requestRef, {
            revision: current.revision,
            urls: claim.remainingUrls,
            nextAttemptAt: now() + RETRY_MS,
          });
        else tx.delete(requestRef);
      });
      if (claim.operation)
        log.info("public video copies withdrawn", {
          assetId,
          count: claim.operation.urls.length,
        });
    } catch (error) {
      await recordFailure({ firestore, requestRef, claim, stage, now: now(), queueAlerts }).catch(() => {
        // The slot then ends with its own time limit, and the next failure is recorded.
      });
      withdrawalFailure(log, assetId, stage, error);
    }
  };
}

function createPublicVideoWithdrawalRecoveryHandler(deps) {
  const { firestore, now = Date.now } = deps;
  const attempt = createWithdrawalAttempt(deps);
  return async () => {
    const deadline = now() + RECOVERY_MS;
    // One indexed due query; an empty pass does not scan content or call providers.
    const due = await firestore
      .collection(REQUEST_COLLECTION)
      .where("nextAttemptAt", "<=", now())
      .orderBy("nextAttemptAt")
      .limit(RECOVERY_BATCH)
      .get();
    for (const snapshot of due.docs) {
      if (now() >= deadline) break;
      const request = await firestore.runTransaction(async (tx) => {
        const current = (await tx.get(snapshot.ref)).data();
        if (!current || current.nextAttemptAt > now()) return null;
        // Reserve the retry interval before configuration, claim or process death.
        tx.update(snapshot.ref, { nextAttemptAt: now() + RETRY_MS });
        return current;
      });
      if (!request) continue;
      try {
        await attempt({ ref: snapshot.ref, request }, { maxUrls: RECOVERY_URLS, deadline });
      } catch {
        // The attempt emits a safe stage error. Leave intent for the next due pass.
      }
    }
  };
}

async function readSnapshotOwner(firestore, transaction, ref, snapshot) {
  if (ref.parent.id === "cmsPages") {
    if (!require("./public-page-contract").publicPageDefinition(ref.id)) return null;
    const { state } = await require("./no-build-page-ownership").readNoBuildPageOwner({
      firestore,
      transaction,
      pageId: ref.id,
    });
    return state;
  }
  if (["program", "event"].includes(snapshot?.metadata?.type)) {
    if (!require("./no-build-record-contract").validRecordId(ref.id)) return null;
    const { state } = await require("./no-build-record-ownership").readNoBuildRecordOwner({
      firestore,
      transaction,
      documentId: ref.id,
    });
    return state;
  }
  const { isNoBuildPostId, readNoBuildPostOwner } = require("./no-build-post-ownership");
  if (!isNoBuildPostId(ref.id)) return null;
  const { state } = await readNoBuildPostOwner({ firestore, transaction, postId: ref.id });
  return state;
}

/** Firestore event boundary: Only lost public references can revoke version keys. */
function createPublicVideoWithdrawalHandler(deps) {
  const { firestore, now = Date.now, log = console } = deps;
  const attempt = createWithdrawalAttempt(deps);
  return async (event) => {
    const before = publicCopies(event.data?.before?.data(), !publiclyVisible(event.data?.after?.data()));
    const after = new Set(publicCopies(event.data?.after?.data()).map((copy) => copy.url));
    const removed = new Map();
    for (const { assetId, url } of before) {
      if (after.has(url)) continue;
      if (!removed.has(assetId)) removed.set(assetId, new Set());
      removed.get(assetId).add(url);
    }
    const scheduledAfter = new Set(scheduledVideoAssetIds(event.data?.after?.data()));
    for (const assetId of scheduledVideoAssetIds(event.data?.before?.data())) {
      // Cancellation, deletion or publication releases deferred cleanup. Read
      // only recorded withdrawal URLs, never inventory a newer prepared copy.
      if (!scheduledAfter.has(assetId) && !removed.has(assetId)) removed.set(assetId, new Set());
    }
    const requests = await persistRequests({
      firestore,
      removed,
      now: now(),
      log,
    });
    for (const request of requests) await attempt(request);
    // Release completed private history when the snapshot has no serving seal.
    const contentRef = event.data?.after?.ref;
    if (removed.size && contentRef) {
      const released = new Set([...removed.values()].flatMap((urls) => [...urls]));
      await firestore.runTransaction(async (tx) => {
        const current = await tx.get(contentRef);
        const record = current.data();
        if (!record || pendingPublicRevision(record)) return;
        const previous = previousVideoCopies(record.published);
        const remaining = previous.filter((copy) => !released.has(copy.url));
        if (remaining.length !== previous.length) {
          const owner = await readSnapshotOwner(firestore, tx, contentRef, record.published);
          if (owner?.snapshotDigest || owner?.mode === "static") return;
          tx.update(contentRef, { "published.previousVideoCopies": remaining });
        }
      });
    }
  };
}

module.exports = {
  REQUEST_COLLECTION,
  releaseWithdrawalOwnership,
  withdrawalRequest,
  purgeCopies,
  createPublicVideoWithdrawalHandler,
  createPublicVideoWithdrawalRecoveryHandler,
};
