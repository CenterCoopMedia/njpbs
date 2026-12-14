import { createRequire } from "node:module";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { isolatedFirestore } from "../helpers/emulator-firestore.js";
import { pair, receipt, candidate, selector, proof } from "../helpers/cms-preview-pairs.js";
import { openCmsPreviewCloudTokenJournal as openLegacyJournal } from "../fixtures/cms-preview-before-recurring/token-journal";
import { openCmsPreviewCloudTokenJournal } from "../../site/scripts/cms-preview-cloud-token-journal";
import { planPairedCmsRelease } from "../../scripts/lib/cms-preview-pair-release.mjs";
const require = createRequire(import.meta.url), pairs = require("../../functions/lib/cms-preview-pair.js");
const closures = require("../../functions/lib/cms-preview-pair-reader-closure.js");
let sequence = 0;
async function installReaders(db, now) {
  for (const component of ["functions", "cmsApi"]) await db.doc(`${pairs.READER_RECEIPTS}/${component}`).set(receipt(component, now));
}
async function fixture() {
  const db = isolatedFirestore(`preview-recurring-${++sequence}`), now = Date.now(), old = pair("old"), selected = pair("selected", "b");
  const next = pair("third", "c");
  for (const value of [old, selected, next]) await pairs.registerPair(db, value);
  const initial = selector(selected, old);
  await db.doc(pairs.SELECTOR_PATH).set(initial);
  await db.doc(pairs.RENDERER_RECEIPT_PATH).set({ schemaVersion: 2, state: "complete", component: "renderer", pairId: selected.pairId,
    selectorDigest: pairs.digest(initial), lastComplete: candidate(selected, now).mutation });
  await installReaders(db, now);
  await db.doc("cmsDeploymentCandidates/renderer-100-1").set(candidate(next, now));
  const closeRequest = { operationId: "preview-close-old", expectedSelectorDigest: pairs.digest(initial), pairId: old.pairId };
  const switchRequest = { operationId: "preview-select-third", expectedSelectorDigest: pairs.digest(initial), newPairId: next.pairId,
    proofDigest: await pairs.recordProof(db, proof(selected, next, now)) };
  const close = (at = now) => closures.closeRecoveryPair(db, closeRequest, at);
  const select = (at = now) => pairs.selectPair(db, switchRequest, at);
  const current = async () => (await db.doc(pairs.SELECTOR_PATH).get()).data();
  return { db, now, old, selected, next, initial, close, select, current, closeRequest, switchRequest };
}
it("a third selection retires the closed recovery pair and fences its serializer journal", async () => {
  const f = await fixture(), closure = await f.close(f.now + 1);
  await expect(f.select(f.now)).rejects.toThrow("closure is in the future"); expect(await f.current()).toEqual(f.initial);
  const selected = await f.select(f.now + 1);
  expect(selected.selector).toMatchObject({ selectedPairId: f.next.pairId, recoveryPairId: f.selected.pairId, epoch: 2 });
  expect(selected.retirement).toMatchObject({ pairId: f.old.pairId, closureDigest: pairs.digest(closure) });
  expect(await f.select(f.now + 100)).toEqual(selected);
  const journal = await openCmsPreviewCloudTokenJournal({ firestore: f.db, serializerId: f.old.serializerId });
  await expect(journal.reserve({ queueId: "A".repeat(20), buildBatchId: `preview-${"A".repeat(20)}`, commitSha: f.old.rendererSha })).rejects.toThrow("retained incarnation");
  expect(await journal.read()).toBeNull();
});
it("a terminal journal record fences the base-revision image after selection and survives idempotent clear", async () => {
  const f = await fixture(), old = await openLegacyJournal({ firestore: f.db, serializerId: f.old.serializerId });
  await f.close(); const selected = await f.select();
  const path = f.db.doc(`cmsPreviewSerializerJournals/${f.old.serializerId}`), tombstone = (await path.get()).data();
  expect(tombstone).toEqual(selected.retirement.retiredJournal);
  expect(tombstone).toMatchObject({ schemaVersion: 2, job: null, retirement: { pairId: f.old.pairId } });
  await expect(old.reserve({ queueId: "A".repeat(20), buildBatchId: `preview-${"A".repeat(20)}`, commitSha: f.old.rendererSha })).rejects.toThrow("journal is invalid");
  const current = await openCmsPreviewCloudTokenJournal({ firestore: f.db, serializerId: f.old.serializerId });
  expect(await current.read()).toBeNull();
  expect(await current.clear({ queueId: "A".repeat(20), claimToken: "a".repeat(8) + "-aaaa-aaaa-aaaa-" + "a".repeat(12) })).toEqual({ idempotent: true });
  expect((await path.get()).data()).toEqual(tombstone);
});
it("recovery closure is create-only and a retry cannot retime it", async () => {
  const f = await fixture(), closure = await f.close();
  expect(await f.close(f.now + 500)).toEqual(closure);
  expect(closure).toEqual({ schemaVersion: 3, pairId: f.old.pairId, pairDigest: pairs.digest(f.old), request: f.closeRequest, closedAt: f.now });
  await f.select(f.now + 1000);
});
it("a third pair cannot displace unclosed recovery and closure cannot target selected or a stale selector", async () => {
  const f = await fixture(); await expect(f.select()).rejects.toThrow(); expect(await f.current()).toEqual(f.initial);
  await expect(closures.closeRecoveryPair(f.db, { ...f.closeRequest, pairId: f.selected.pairId }, f.now)).rejects.toThrow();
  await expect(closures.closeRecoveryPair(f.db, { ...f.closeRequest, expectedSelectorDigest: "f".repeat(64) }, f.now)).rejects.toThrow();
  expect((await f.db.doc(`${closures.COLLECTION}/${f.selected.pairId}`).get()).exists).toBe(false);
});
it.each(["pending", "building"])("closure leaves OLD %s work and its original journal retained until both drain", async status => {
  const f = await fixture(); await f.close();
  const id = "A".repeat(20), queue = f.db.doc(`cmsPreviewQueue/${id}`);
  await queue.set({ serializerId: f.old.serializerId, previewPairId: f.old.pairId, status });
  const journal = await openCmsPreviewCloudTokenJournal({ firestore: f.db, serializerId: f.old.serializerId });
  const reserved = await journal.reserve({ queueId: id, buildBatchId: `preview-${id}`, commitSha: f.old.rendererSha });
  await expect(f.select()).rejects.toThrow("outstanding work");
  await queue.update({ status: "ready" }); await expect(f.select()).rejects.toThrow("outstanding work");
  expect(await f.current()).toEqual(f.initial);
  await journal.clear({ queueId: id, claimToken: reserved.job.claimToken }); expect((await f.select()).selector.selectedPairId).toBe(f.next.pairId);
});
it("a closed incarnation cannot be reselected and a third-pair plan names its retirement gates", async () => {
  const f = await fixture(); await f.close();
  const rollback = { ...f.switchRequest, newPairId: f.old.pairId };
  await expect(pairs.selectPair(f.db, rollback, f.now)).rejects.toThrow("cannot be selected again");
  const plan = planPairedCmsRelease({ selector: f.initial, selectedPair: f.selected, recoveryPair: f.old, candidatePair: f.next,
    functionsReceipt: receipt("functions", f.now), cmsApiReceipt: receipt("cmsApi", f.now) });
  expect(plan).toMatchObject({ previewPaused: false, retiringPairId: f.old.pairId });
  expect(plan.order).toContain("close-recovery"); expect(await f.current()).toEqual(f.initial);
});
it("the real operator plans, closes, selects and reads back against only its explicit demo target", async () => {
  const f = await fixture(), directory = await mkdtemp(path.join(tmpdir(), "preview-recurring-operator-"));
  const script = fileURLToPath(new URL("../../scripts/replace-cms-preview-pair.cjs", import.meta.url));
  const file = path.join(directory, "request.json"), project = (f.db as any).projectId;
  const run = async (command: string, input: unknown) => {
    await writeFile(file, JSON.stringify(input), { mode: 0o600 });
    return JSON.parse(execFileSync(process.execPath, [script, command, project, file], { encoding: "utf8", input: "",
      env: { ...process.env, METADATA_SERVER_DETECTION: "none" }, timeout: 20_000 }));
  };
  try {
    const closurePlan = await run("plan", { operationId: f.switchRequest.operationId });
    expect(closurePlan.phase).toBe("close-recovery"); expect(await f.current()).toEqual(f.initial);
    expect(await run("close", closurePlan.closeRequest)).toMatchObject({ pairId: f.old.pairId });
    expect(await f.current()).toEqual(f.initial);
    const plan = await run("plan", { operationId: f.switchRequest.operationId, newPairId: f.next.pairId, proofDigest: f.switchRequest.proofDigest });
    expect(plan.plan.retiringPairId).toBe(f.old.pairId);
    const selected = await run("select", plan.selectionRequest);
    expect(selected.selector.selectedPairId).toBe(f.next.pairId);
    expect(await run("receipt", { operationId: f.switchRequest.operationId })).toMatchObject({ selector: selected.selector });
    const refused = spawnSync(process.execPath, [script, "select", "njpbs-site-dev", file], { encoding: "utf8", input: "must-not-be-consumed",
      env: { ...process.env, METADATA_SERVER_DETECTION: "none" }, timeout: 20_000 });
    expect(refused.status).toBe(1); expect(refused.stdout).toBe(""); expect(refused.stderr).toBe("Recurring preview operator refused.\n");
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 60_000);
it("a stale proof after closure needs a newly qualified candidate and selection plan", async () => {
  const f = await fixture(), { runOperator } = require("../../scripts/replace-cms-preview-pair.cjs");
  await f.db.doc(`${pairs.PROOFS}/${f.switchRequest.proofDigest}`).delete();
  const closePlan = await runOperator({ firestore: f.db, command: "plan", input: { operationId: f.switchRequest.operationId } });
  expect(closePlan).not.toHaveProperty("selectionRequest");
  await runOperator({ firestore: f.db, command: "close", input: closePlan.closeRequest, now: f.now + 1 });
  const after = f.now + 10 * 60_000;
  await expect(f.select(after)).rejects.toThrow(); expect(await f.current()).toEqual(f.initial);
  await installReaders(f.db, after);
  const fresh = candidate(f.next, after); fresh.mutation.runId = "200";
  await f.db.doc("cmsDeploymentCandidates/renderer-200-1").set(fresh);
  const proofDigest = await pairs.recordProof(f.db, { ...proof(f.selected, f.next, after), candidateReceiptId: "renderer-200-1" });
  const plan = await runOperator({ firestore: f.db, command: "plan", input: { operationId: f.switchRequest.operationId,
    newPairId: f.next.pairId, proofDigest }, now: after });
  expect((await runOperator({ firestore: f.db, command: "select", input: plan.selectionRequest, now: after })).selector.selectedPairId).toBe(f.next.pairId);
});
it("cancellation before a selection commit preserves the original selector and receipt", async () => {
  const f = await fixture(); await f.close(); const signal = AbortSignal.abort();
  await expect(pairs.selectPair(f.db, { ...f.switchRequest, signal }, f.now)).rejects.toThrow();
  expect(await f.current()).toEqual(f.initial); expect((await f.db.doc(`${pairs.SWITCHES}/${f.switchRequest.operationId}`).get()).exists).toBe(false);
});
