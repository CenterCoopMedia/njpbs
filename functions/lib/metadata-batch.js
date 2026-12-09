"use strict";

// A durable bulk metadata operation: one record per editor and library, created with its
// reviewed patches and advanced one item per transaction. A store adapter reads an item and
// returns its status with a write to commit; the receipt, patch removal and the store's writes
// commit together, so a lost response or a duplicate request never applies an item twice.

const { createHash } = require("node:crypto");

const TRANSACTION_OPTIONS = { maxAttempts: 3 };

function digest(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function pending(item) {
  return item.status === "pending";
}

function batchResult(batch) {
  if (!batch) return { batch: null };
  const { operationKey, startedAt, items } = batch;
  let status = "completed";
  if (items.some(pending)) status = "active";
  else if (items.some((item) => item.status === "canceled")) status = "canceled";
  return { batch: { operationKey, startedAt, status, items } };
}

async function startBatch(transaction, ref, previous, { request, store, nowFn }) {
  const { entries, operationKey } = request;
  const fingerprint = digest(entries);
  if (previous?.operationKey === operationKey) {
    if (previous.fingerprint !== fingerprint) throw store.changed();
    return previous;
  }
  // The key advances with the actor's batch, so a late start cannot replace a newer one.
  if (operationKey !== (previous?.operationKey ?? 0) + 1 || previous?.items.some(pending)) {
    throw store.changed();
  }

  const assets = await store.readAssets(
    transaction,
    entries.map((entry) => entry.assetId),
  );
  const items = entries.map(({ assetId, expectedVersion, changes }) => {
    const asset = assets.get(assetId);
    let status = "pending";
    if (!asset) status = "unavailable";
    else if (asset.version !== expectedVersion) status = "stale";
    else if (Object.keys(changes).length) transaction.create(ref.collection("patches").doc(assetId), { changes });
    else status = "unchanged";
    return {
      assetId,
      expectedVersion,
      status,
      ...(asset ? { name: asset.name, originalName: asset.originalName } : {}),
    };
  });
  const batch = { operationKey, fingerprint, startedAt: nowFn(), items };
  transaction.set(ref, batch);
  return batch;
}

async function advanceBatch(transaction, ref, batch, { request, store }) {
  const item = batch.items.find((row) => row.assetId === request.assetId);
  if (!item) throw store.notInBatch();
  if (!pending(item)) return batch;

  const patchRef = ref.collection("patches").doc(item.assetId);
  const patch = await transaction.get(patchRef);
  if (!patch.exists) throw new Error("Pending batch item has no metadata patch");
  const outcome = await store.prepareItem(transaction, item, patch.data().changes);
  outcome.write?.();
  const result = { ...item, status: outcome.status };
  if (outcome.savedVersion !== undefined) result.savedVersion = outcome.savedVersion;

  const items = batch.items.map((row) => (row.assetId === item.assetId ? result : row));
  transaction.delete(patchRef);
  transaction.update(ref, { items });
  return { ...batch, items };
}

function cancelBatch(transaction, ref, batch) {
  if (!batch.items.some(pending)) return batch;
  const items = batch.items.map((item) => {
    if (!pending(item)) return item;
    transaction.delete(ref.collection("patches").doc(item.assetId));
    return { ...item, status: "canceled" };
  });
  transaction.update(ref, { items });
  return { ...batch, items };
}

/**
 * Run one batch request against the record at ref. store supplies readAssets(transaction, ids),
 * prepareItem(transaction, item, changes) => { status, savedVersion?, write? }, and the
 * changed() and notInBatch() errors. prepareItem does all of its reads before returning.
 */
async function runMetadataBatch({ firestore, ref, request, store, nowFn }) {
  if (request.action === "inspect") return batchResult((await ref.get()).data());

  const batch = await firestore.runTransaction(async (transaction) => {
    const current = (await transaction.get(ref)).data();
    if (request.action === "start") return startBatch(transaction, ref, current, { request, store, nowFn });
    if (current?.operationKey !== request.operationKey) throw store.changed();
    if (request.action === "cancel") return cancelBatch(transaction, ref, current);
    return advanceBatch(transaction, ref, current, { request, store });
  }, TRANSACTION_OPTIONS);
  return batchResult(batch);
}

module.exports = { digest, runMetadataBatch };
