import { beforeEach, expect, it } from "vitest";
import { createRequire } from "node:module";
import { isolatedFirestore, clearEmulatorFirestore } from "../helpers/emulator-firestore.js";
import { pair, receipt, candidate, selector, proof } from "../helpers/cms-preview-pairs.js";
import { assertPreviewRuntimeIdentity, confirmPreviewRuntimeReady } from "../../site/scripts/cms-preview-cloud-control";
import { openCmsPreviewCloudTokenJournal } from "../../site/scripts/cms-preview-cloud-token-journal";
const require = createRequire(import.meta.url);
const pairs = require("../../functions/lib/cms-preview-pair.js");
const { enqueuePreview } = require("../../functions/preview.js");
const { claimCmsPreviewQueue, finishCmsPreviewQueue } = require("../../functions/lib/cms-preview-serializer.js");
const db = isolatedFirestore("preview-pair-runtime");
const old = pair("old"), next = pair("new", "b"), initial = selector(old, next);
let now: number;
const actor = { uid: "staff", principal: { id: "staff", grants: [{ role: "admin" }] } };
const fields = { actor, collection: "cmsPages", pageId: "contact", sourceVersion: 7, persistent: false };
const deps = () => ({ firestore: db, getTransport: () => "serializer", serializerReady: true,
  getRendererSha: () => old.rendererSha, assertBillingEnabledFn: async () => true, now: () => now });
const current = async () => (await db.doc(pairs.SELECTOR_PATH).get()).data();
async function select() {
  return pairs.selectPair(db, { operationId: "preview-switch", newPairId: next.pairId,
    expectedSelectorDigest: pairs.digest(initial), proofDigest: await pairs.recordProof(db, proof(old, next, now)) }, now);
}
beforeEach(async () => {
  now = Date.now();
  await clearEmulatorFirestore(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/demo-njpbs/databases/(default)/documents`, { method: "DELETE" }, db);
  await pairs.registerPair(db, old); await pairs.registerPair(db, next);
  await db.doc(pairs.SELECTOR_PATH).set(initial);
  await db.doc(pairs.RENDERER_RECEIPT_PATH).set({ schemaVersion: 2, component: "renderer", state: "complete",
    pairId: old.pairId, selectorDigest: pairs.digest(initial), lastComplete: candidate(old, now).mutation });
  for (const component of ["functions", "cmsApi"]) await db.doc(`${pairs.READER_RECEIPTS}/${component}`).set(receipt(component, now));
  await db.doc("cmsDeploymentCandidates/renderer-100-1").set(candidate(next, now));
  await db.doc("cmsPages/contact").set({ title: "Saved", description: "Saved page", template: "genericPage", status: "draft",
    blocks: [{ id: "divider", type: "divider", order: 0, visible: true, data: {} }], version: 7 });
});
it.each([false, true])("retries the original saved operation after a switch (retained=%s)", async persistent => {
  const first = await enqueuePreview({ ...fields, persistent }, deps());
  const frozen = (await db.doc(`cmsPreviewQueue/${first.queueId}`).get()).data()!;
  expect(frozen).toMatchObject({ previewPairId: old.pairId, serializerId: old.serializerId, previewEpoch: 1, previewRequestContract: 1 });
  await select();
  expect(await enqueuePreview({ ...fields, persistent }, deps())).toMatchObject({ queueId: first.queueId,
    previewPairId: old.pairId, rendererSha: old.rendererSha, reused: true });
  expect((await db.doc(`cmsPreviewQueue/${first.queueId}`).get()).data()).toEqual(frozen);
  await db.doc("cmsPages/contact").update({ version: 8 });
  const second = await enqueuePreview({ ...fields, persistent, sourceVersion: 8 }, deps());
  expect(second).toMatchObject({ previewPairId: next.pairId, rendererSha: next.rendererSha });
  expect((await db.doc(`cmsPreviewQueue/${second.queueId}`).get()).data()).toMatchObject({ previewEpoch: 2, serializerId: next.serializerId });
});
it("acceptance racing selection keeps each frozen row entirely on one side", async () => {
  const [accepted] = await Promise.all([enqueuePreview(fields, deps()), select()]);
  const row = (await db.doc(`cmsPreviewQueue/${accepted.queueId}`).get()).data()!;
  const owner = row.previewPairId === old.pairId ? old : next;
  expect(row).toMatchObject({ rendererSha: owner.rendererSha, serializerId: owner.serializerId,
    previewEpoch: owner === old ? 1 : 2, snapshot: { version: 7 } });
  expect((await db.collection("cmsPreviewQueue").get()).size).toBe(1);
});
it("OLD claims and settles only its own work after NEW selection, retaining its journal", async () => {
  const accepted = await enqueuePreview(fields, deps());
  const journal = await openCmsPreviewCloudTokenJournal({ firestore: db, serializerId: old.serializerId });
  const { job } = await journal.reserve({ queueId: accepted.queueId, buildBatchId: `preview-${accepted.queueId}`, commitSha: old.rendererSha });
  await select();
  const input = { firestore: db, queueId: accepted.queueId, rendererSha: old.rendererSha,
    serializerId: old.serializerId, claimToken: job.claimToken, now: () => now + 1_000 };
  await expect(claimCmsPreviewQueue({ ...input, rendererSha: next.rendererSha, serializerId: next.serializerId })).rejects.toThrow("another retained pair");
  expect(await claimCmsPreviewQueue(input)).toHaveProperty("outcome", "claimed");
  const row = (await db.doc(`cmsPreviewQueue/${accepted.queueId}`).get()).data()!;
  await finishCmsPreviewQueue({ ...input, pageId: fields.pageId, sourceVersion: 7, status: "ready", expiresAtMs: row.expiresAt.toMillis() });
  await journal.clear({ queueId: accepted.queueId, claimToken: job.claimToken });
  expect((await current())!.selectedPairId).toBe(next.pairId);
});
it("retained startup attests only itself and cannot pause or rewrite selection", async () => {
  await select();
  const before = await current();
  await confirmPreviewRuntimeReady(db, old.rendererSha, old.serializerId, { "source-check": 12 });
  await confirmPreviewRuntimeReady(db, next.rendererSha, next.serializerId);
  expect(await current()).toEqual(before);
  expect((await db.doc(`cmsPreviewPairReadiness/${old.pairId}`).get()).data()).toMatchObject({ rendererSha: old.rendererSha, phase: "ready" });
  await expect(assertPreviewRuntimeIdentity(db, next.rendererSha, old.serializerId)).rejects.toThrow("retained pair");
  await expect(assertPreviewRuntimeIdentity(db, old.rendererSha, "preview-other")).rejects.toThrow();
});
it("expires OLD work without transferring a claim or changing the selector", async () => {
  const accepted = await enqueuePreview(fields, deps());
  await select();
  const row = (await db.doc(`cmsPreviewQueue/${accepted.queueId}`).get()).data()!;
  await db.doc(`cmsPreviewQueue/${accepted.queueId}`).update({ expiresAt: new Date(now + 500) });
  await expect(claimCmsPreviewQueue({ firestore: db, queueId: accepted.queueId, rendererSha: old.rendererSha,
    serializerId: old.serializerId, claimToken: "22222222-2222-4222-8222-222222222222", now: () => now + 1_000 })).resolves.toMatchObject({ outcome: "terminal", status: "expired" });
  expect((await current())!.selectedPairId).toBe(next.pairId);
});

it.each(["ready", "failed", "expired"])("allows a fresh retained preview after a finished legacy %s head", async status => {
  const first = await enqueuePreview({ ...fields, persistent: true }, deps());
  const ref = db.doc(`cmsPreviewQueue/${first.queueId}`);
  const { previewPairId, serializerId, previewEpoch, previewRequestContract, ...legacy } = (await ref.get()).data()!;
  await ref.set({ ...legacy, status });
  const replacement = await enqueuePreview({ ...fields, persistent: true }, deps());
  expect(replacement.queueId).not.toBe(first.queueId);
  expect(replacement.previewPairId).toBe(old.pairId);
});

it.each([["pending", true], ["building", true], ["pending", false], ["building", false]])("retries original retained v7 %s after NEW v8 replaces the head (explicit initial version=%s)", async (status, explicit) => {
  const first = await enqueuePreview({ ...fields, sourceVersion: explicit ? 7 : undefined, persistent: true }, deps());
  await db.doc(`cmsPreviewQueue/${first.queueId}`).update({ status });
  const frozen = (await db.doc(`cmsPreviewQueue/${first.queueId}`).get()).data();
  await select();
  await db.doc("cmsPages/contact").update({ version: 8 });
  const newer = await enqueuePreview({ ...fields, persistent: true, sourceVersion: 8 }, deps());
  expect(newer.previewPairId).toBe(next.pairId);
  expect(await enqueuePreview({ ...fields, persistent: true }, deps())).toMatchObject({ queueId: first.queueId, previewPairId: old.pairId, reused: true });
  expect((await db.doc(`cmsPreviewQueue/${first.queueId}`).get()).data()).toEqual(frozen);
  expect((await db.collection("cmsPreviewQueue").get()).size).toBe(2);
});

it.each(["pending","building"])("preserves the typed updating state for an unretained %s head", async status => {
  const first=await enqueuePreview({...fields,persistent:true},deps());
  const ref=db.doc(`cmsPreviewQueue/${first.queueId}`);
  const {previewPairId,...unretained}=(await ref.get()).data()!;
  await ref.set({...unretained,status});
  await expect(enqueuePreview({...fields,persistent:true},deps())).rejects.toMatchObject({status:503,code:"preview-renderer-updating"});
});
