import { clearEmulatorFirestore, isolatedFirestore } from "../helpers/emulator-firestore.js";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import "../../functions/lib/firebase.js";
import { createCmsTransitionContentHandler } from "../../functions/lifecycle-transition.js";
import { createCmsSaveHandler } from "../../functions/save.js";
import { publicationMetadata } from "../../functions/get-content.js";
import { initialPublicDeploymentPointer } from "../../functions/lib/public-deployment.js";
import cards from "../../functions/lib/no-build-library-card-publication.js";
import confirmations from "../../functions/lib/no-build-page-settings-confirmation.js";
import { enqueuePublicContextInTransaction } from "../../functions/lib/public-context-publication.js";
import { proofKey } from "../../functions/lib/page-consumer-proof.js";
import { publicationTarget } from "../../functions/lib/publication-target.js";
import { Timestamp } from "firebase-admin/firestore";
import media from "../../functions/lib/media-contract.js";
import { readMediaUsage } from "../../functions/list-media-usage.js";
import { inspectMediaUsageOwner } from "../../functions/scan-media-usage.js";
import { exportRecordCards } from "../../site/src/lib/record-card-resolution";
import { approvedLibraryRecord } from "../../site/tests/fixtures/approved-library-record";
const db = isolatedFirestore("library-card-publication.test.ts");

const release = "a".repeat(40);
const at = "2026-10-23T16:00:00.000Z";
const actor = { uid: "editor", email: "editor@example.test", principal: { id: "editor", grants: [{ role: "admin" }] } };
const quiet = { warn() {}, error() {}, info() {} };
const rich = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Approved newsletter summary" }] }] };
const fields = {
  newsletter: { title: "Approved newsletter", body: rich, signupUrl: "https://example.test/join", frequency: "Weekly" },
  sponsor: { name: "Approved sponsor", href: "https://example.test/supporter", tier: "Partner", description: "Station support" },
};
const document = (kind: keyof typeof fields) => ({ id: kind, type: kind, ...fields[kind], status: "draft", version: 2,
  section: "news", createdBy: actor.uid, privateNotes: "Private note", publiclyVisible: false });
async function invoke(kind: string, action = "approve", baseVersion = 2, user = actor) {
  const res = { statusCode: 0, body: null as any, headersSent: false,
    status(code: number) { this.statusCode = code; return this; },
    json(value: unknown) { this.body = value; this.headersSent = true; return this; } };
  await createCmsTransitionContentHandler({ firestore: db, requirePrincipalFn: async () => user, now: () => at, log: quiet })(
    { method: "POST", headers: {}, body: { collection: "cmsPosts", id: kind, action, baseVersion } }, res);
  return res;
}
async function state() {
  const names = ["cmsPosts", "cmsVersionHistory", "admin_logs", "cmsPublishQueue"];
  return Promise.all(names.map(async name => (await db.collection(name).get()).docs.map(row => row.data())));
}
beforeAll(() => {
  if (!/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? "") ||
      !/^demo-njpbs(?:-[a-z0-9-]+)?$/.test(process.env.GCLOUD_PROJECT ?? "")) throw new Error("Use a local demo Firestore emulator.");
});
beforeEach(async () => {
  const reset = await clearEmulatorFirestore(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${process.env.GCLOUD_PROJECT}/databases/(default)/documents`, { method: "DELETE" }, db);
  expect(reset.ok).toBe(true);
  await db.doc("system/publicDeployment").set({ ...initialPublicDeploymentPointer(), activeGeneration: 1,
    activeDeploymentId: "11111111-1111-4111-8111-111111111111", activeCommitSha: release, lastReservedGeneration: 1,
    newestEligibleGeneration: 1, newestEligibleBuildBatchId: "baseline" });
  await db.doc("system/publicDeployment/contexts/public").set({ schemaVersion: 1, revision: 7 });
  await db.doc("system/cmsPublicationRuntime").set({ schemaVersion: 1, phase: "ready", commitSha: release, serializerId: "cloudflare-publisher" });
  await db.doc("sections/news").set({ label: "News", order: 1 });
  for (const kind of ["sponsor", "newsletter"] as const) await db.doc(`cmsPosts/${kind}`).set(document(kind));
});

/** Finishes the present site update, as the publisher does. */
async function completeContext() {
  const selected = (await db.doc("system/publicDeployment/aggregateContexts/current").get()).data()!;
  const receipt = { rendererSha: selected.runtime.release, contextRevision: selected.contextRevision,
    contextDigest: selected.contextDigest, verifiedAt: Date.now() };
  await db.doc(`cmsPublishQueue/${selected.preparationOperationId}/backgroundPreparation/${selected.contextDigest}`).set({
    schemaVersion: 1, status: "verified", runtime: selected.runtime, contextDigest: selected.contextDigest,
    preparedDigest: "d".repeat(64), admissionRevision: null,
    reservation: { commitSha: selected.runtime.release, buildBatchId: "batch-1", generation: 1, cutoffAt: Timestamp.fromMillis(1) } });
  const outputs = await db.collection("cmsBackgroundOutputs").get();
  for (const output of outputs.docs) await output.ref.update({ status: "verified", receipt: { ...receipt, revision: output.data().revision } });
  await db.doc(`cmsPublishQueue/${selected.operationId}`).update({ status: "success", aggregateReceipt: { runtime: selected.runtime,
    contextRevision: selected.contextRevision, contextDigest: selected.contextDigest,
    outputs: Object.fromEntries(outputs.docs.map(output => [output.id, receipt])) } });
}
const scan = () => confirmations.confirmPendingContextConsumers({ firestore: db, target: publicationTarget("development"), log: quiet,
  headers: { "cf-access-client-id": "fixture-id", "cf-access-client-secret": "fixture-secret" },
  fetchPublic: async () => { throw new Error("The public site has no answer yet"); }, deadline: Date.now() + 30_000 });
const cardRow = async (queueId: string) => (await db.doc(`cmsPublishQueue/${queueId}`).get()).data()!;

describe("build-free approved library publication", () => {
  it.each(["a newer site update", "a release"])("continues card updates that %s interrupted, without a person", async cause => {
    await db.doc("cmsPosts/partner").set({ ...document("sponsor"), id: "partner" });
    const ids: string[] = [];
    for (const card of ["sponsor", "newsletter", "partner"]) ids.push((await invoke(card)).body.publication.queueId);
    const [first, second, last] = ids;
    for (const id of [first, second]) {
      const row = await cardRow(id);
      expect(row).toMatchObject({ status: "cancelled", error: "public_context_superseded" });
      const receipt = cards.libraryCardReceipt(row);
      expect(receipt).toMatchObject({ status: "pending", waitingForNewerContext: true });
      expect(receipt.warning).toBeUndefined();
      expect(cards.libraryCardReceipt(row, row.completedAt.toMillis() + 5 * 60_000).warning).toContain("newer site update interrupted");
    }
    expect(await publicationMetadata(db, (await db.doc("cmsPosts/sponsor").get()).data(), "cmsPosts", "sponsor"))
      .toMatchObject({ queueStatus: "pending", publicUpdatePending: true });

    // The newer update still runs, so nothing starts and the cards stay on the scan.
    await scan();
    expect((await db.collection("cmsPublishQueue").get()).size).toBe(3);
    for (const id of [first, second]) expect((await cardRow(id)).consumerConfirmationPendingAt).toBeDefined();

    await completeContext();
    if (cause === "a release") {
      const next = "b".repeat(40);
      await db.doc("system/publicDeployment").update({ activeCommitSha: next });
      await db.doc("system/cmsPublicationRuntime").update({ commitSha: next });
      await scan();
      expect((await db.collection("cmsPublishQueue").get()).size).toBe(3);
      await db.runTransaction(async transaction => {
        const context = await enqueuePublicContextInTransaction({ firestore: db, transaction, operationId: "R".repeat(20),
          runtime: { owner: "cloudflare", release: next }, reason: "context", contextRevision: 10 });
        context.write();
      });
      await completeContext();
    }
    const waiting = cause === "a release" ? ids : [first, second];
    await scan();
    for (const id of waiting) {
      const { successorOperationId } = await cardRow(id);
      expect(await cardRow(successorOperationId)).toMatchObject({ status: "pending", consumerConfirmationPendingAt: expect.anything(),
        libraryCardPublication: { originalOperationId: id, contextRevision: 10, rendererSha: cause === "a release" ? "b".repeat(40) : release } });
    }
    expect((await cardRow(last)).status).toBe("success");
    const rows = (await db.collection("cmsPublishQueue").get()).size;
    expect(rows).toBe(ids.length + waiting.length + (cause === "a release" ? 1 : 0));

    await scan();
    expect((await db.collection("cmsPublishQueue").get()).size).toBe(rows);
    for (const id of waiting) expect((await cardRow(id)).consumerConfirmationPendingAt).toBeUndefined();
    expect((await db.doc("system/publicDeployment/contexts/public").get()).data()?.revision).toBe(10);
  }, 60_000);

  it.each(["pending", "failed"])("continues a %s card whose page proof passed before a newer update replaced its files", async status => {
    const first = (await invoke("sponsor")).body.publication.queueId;
    const { rendererSha, contextRevision, contextDigest } = (await cardRow(first)).libraryCardPublication;
    const receipt = { rendererSha, contextRevision, contextDigest, verifiedAt: Date.now() };
    await db.doc(`cmsPublishQueue/${first}`).update({ status, consumerReceipts: { pages: receipt, home: receipt, posts: receipt } });
    await db.doc(`cmsPublishQueue/${first}/confirmation/page-consumers`).set({ key: proofKey(await cardRow(first)), status: "verified" });
    await scan();
    expect(await cardRow(first)).toMatchObject({ status, consumerConfirmationPendingAt: expect.anything() });
    await invoke("newsletter");
    expect(await cardRow(first)).toMatchObject({ status: "cancelled", error: "public_context_superseded" });
    await completeContext();
    await scan();
    const { successorOperationId } = await cardRow(first);
    expect(await cardRow(successorOperationId)).toMatchObject({ status: "pending", libraryCardPublication: { originalOperationId: first } });
  }, 60_000);

  it("lets a card with complete files finish its own page proof after a newer site update", async () => {
    const first = (await invoke("sponsor")).body.publication.queueId;
    await completeContext();
    await invoke("newsletter");
    await completeContext();
    expect(cards.libraryCardReceipt(await cardRow(first)).status).toBe("pending");
    await scan();
    expect((await cardRow(first)).successorOperationId).toBeUndefined();
    expect(await cardRow(first)).toMatchObject({ status: "success", consumerConfirmationPendingAt: expect.anything() });
    expect((await db.collection("cmsPublishQueue").get()).size).toBe(2);
  }, 60_000);

  it("keeps an interrupted card on the scan while publishing is paused", async () => {
    const first = (await invoke("sponsor")).body.publication.queueId;
    await invoke("newsletter");
    await completeContext();
    await db.doc("system/billing").set({ disabled: true });
    await scan();
    expect((await cardRow(first)).successorOperationId).toBeUndefined();
    expect((await cardRow(first)).consumerConfirmationPendingAt).toBeDefined();
    await db.doc("system/billing").delete();
    await scan();
    expect((await cardRow(first)).successorOperationId).toBeDefined();
  }, 60_000);

  it("retains the existing publication metadata defaults for an unversioned library import", async () => {
    const imported = { type: "newsletter", ...fields.newsletter };
    await db.doc("cmsPosts/newsletter").set(imported);
    expect(await publicationMetadata(db, imported, "cmsPosts", "newsletter")).toMatchObject({
      workingVersion: null, contentVersion: null, workingStatus: "draft",
      publishedSourceVersion: null, publiclyVisible: false, publicUpdatePending: false,
    });
  });

  it.each(["sponsor", "newsletter"] as const)("atomically publishes %s approval through context work and preserves full-build card output", async kind => {
    const response = await invoke(kind);
    expect(response.statusCode, JSON.stringify(response.body)).toBe(200);
    const queueId = response.body.publication.queueId;
    const row = (await db.doc(`cmsPublishQueue/${queueId}`).get()).data()!;
    expect(row).toMatchObject({ transport: "public-context-no-build-v1", changes: [], status: "pending",
      libraryCardPublication: { kind, action: "approve", sourceVersion: 3, contextRevision: 8, withdrawal: false } });
    expect((await db.collection(`cmsPublishQueue/${queueId}/backgroundOutputs`).get()).size).toBe(6);
    expect((await db.doc("system/publicDeployment/contexts/public").get()).data()?.revision).toBe(8);
    const stored = (await db.doc(`cmsPosts/${kind}`).get()).data()!;
    const history = (await db.collection("cmsVersionHistory").get()).docs.map(row => row.data());
    expect(history).toHaveLength(1);
    expect((await db.collection("admin_logs").get()).size).toBe(1);
    const { shapeJoinedRecord } = await import("../../functions/lib/joined-records.js");
    const projection = shapeJoinedRecord(kind, stored, history);
    // Characterization oracle: the unchanged full-build export and approved
    // fixture contract from main 67944c300, before this publication owner.
    const fullBuild = exportRecordCards([approvedLibraryRecord({ id: kind, type: kind, ...fields[kind], status: "approved", version: 3 })], [], new Date(at));
    expect(fullBuild).toHaveLength(1);
    expect(exportRecordCards([projection], [], new Date(at))).toEqual(fullBuild);
    expect(JSON.stringify(projection)).not.toContain("Private note");
    expect((await db.doc(`cmsPosts/${kind}/mediaUsage/published`).get()).data()).toMatchObject({ sourceVersion: 3 });
  });

  it.each(["sponsor", "newsletter"])("repeats a lost %s approval response without another context/history/queue", async kind => {
    const first = await invoke(kind);
    const before = await state();
    const retry = await invoke(kind);
    expect(retry.statusCode, JSON.stringify(retry.body)).toBe(200);
    expect(retry.body.publication.queueId).toBe(first.body.publication.queueId);
    expect(await state()).toEqual(before);
    expect((await db.doc("system/publicDeployment/contexts/public").get()).data()?.revision).toBe(8);
  });

  it.each([
    ["sponsor", { logoAssetId: "logo", logoAlt: "Logo" }, { logoAssetId: "next", logoAlt: "Next logo" }],
    ["newsletter", { imageAssetId: "logo", imageAlt: "Logo" }, { imageAssetId: "next", imageAlt: "Next logo" }],
  ] as const)("lists an approved %s card with its picture, also after a later save", async (kind, picture, later) => {
    for (const id of ["logo", "next"]) {
      const asset = { lifecycle: "active", category: "general", source: "site_seed", mimeType: "image/png",
        url: `https://media.njpbs.org/cms-media/${id}.png`, width: 640, height: 360, altText: null };
      await db.doc(`media_assets/${id}`).set(asset);
      await db.doc(`media_assets_public/${id}`).set(media.mediaProjection(asset));
    }
    await db.doc(`cmsPosts/${kind}`).update(picture);
    const uses = async (assetId: string, usage: string) =>
      (await readMediaUsage(db, actor, { assetId, scope: "active", state: usage, page: 1, pageSize: 25 })).items;
    const repair = () => inspectMediaUsageOwner({ firestore: db, collection: "cmsPosts", documentId: kind, actorUid: actor.uid });
    const item = { collection: "cmsPosts", documentId: kind, recordType: kind,
      title: kind === "sponsor" ? "Approved sponsor" : "Approved newsletter" };

    const approved = await invoke(kind);
    expect(approved.statusCode, JSON.stringify(approved.body)).toBe(200);
    expect(await uses("logo", "published")).toMatchObject([{ ...item, sourceVersion: 3 }]);
    // The seeded record was never saved, so only its working row is missing.
    expect(await repair()).toMatchObject({ status: "would_repair", changedStates: ["working"] });

    expect((await invoke(kind, "edit", 3)).statusCode).toBe(200);
    const res = { statusCode: 0, body: null as unknown, headersSent: false,
      status(code: number) { this.statusCode = code; return this; },
      json(value: unknown) { this.body = value; this.headersSent = true; return this; } };
    await createCmsSaveHandler({ firestore: db, requirePrincipalFn: async () => actor, log: quiet })(
      { method: "POST", headers: {}, body: { collection: "cmsPosts", id: kind, baseVersion: 4, document: later } }, res);
    expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
    expect(await uses("logo", "published")).toMatchObject([{ ...item, sourceVersion: 3 }]);
    expect(await uses("next", "published")).toEqual([]);
    expect(await uses("next", "working")).toMatchObject([{ ...item, sourceVersion: 5 }]);
    expect(await repair()).toMatchObject({ status: "unchanged" });

    expect((await invoke(kind, "archive", 5)).statusCode).toBe(200);
    expect(await uses("logo", "published")).toEqual([]);
  });

  it.each(["unpublish", "archive"])("removes approved cards on %s without needing the removed media", async action => {
    await invoke("newsletter");
    await db.doc("cmsPosts/newsletter").update({ imageAssetId: "missing-private-image", imageAlt: "Private image" });
    const response = await invoke("newsletter", action, 3);
    expect(response.statusCode, JSON.stringify(response.body)).toBe(200);
    const queue = (await db.doc(`cmsPublishQueue/${response.body.publication.queueId}`).get()).data();
    expect(response.body.toStatus).toBe(action === "unpublish" ? "draft" : "archived");
    expect(queue?.libraryCardPublication).toMatchObject({ withdrawal: true, sourceVersion: 4, action });
    expect((await publicationMetadata(db, (await db.doc("cmsPosts/newsletter").get()).data(), "cmsPosts", "newsletter"))).toMatchObject({ publiclyVisible: false, publicUpdatePending: true });
    expect((await db.doc("system/publicDeployment/contexts/public").get()).data()?.withdrawalRevision).toBe(1);
  });

  it("keeps private workflow changes outside public context and retries the approved card across a later draft", async () => {
    const first = await invoke("newsletter");
    expect((await invoke("newsletter", "edit", 3)).statusCode).toBe(200);
    const res = { statusCode: 0, body: null as any, headersSent: false,
      status(code: number) { this.statusCode = code; return this; },
      json(value: unknown) { this.body = value; this.headersSent = true; return this; } };
    await createCmsSaveHandler({ firestore: db, requirePrincipalFn: async () => actor, log: quiet })(
      { method: "POST", headers: {}, body: { collection: "cmsPosts", id: "newsletter", baseVersion: 4,
        document: { title: "Private later draft" } } }, res);
    expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
    const metadata = await publicationMetadata(db, (await db.doc("cmsPosts/newsletter").get()).data(), "cmsPosts", "newsletter");
    expect(metadata.publiclyVisible).toBe(true);
    expect(metadata.workingVersion).toBe(5);
    expect((await db.doc("system/publicDeployment/contexts/public").get()).data()?.revision).toBe(8);
    const repeated = await invoke("newsletter");
    expect(repeated.statusCode, JSON.stringify(repeated.body)).toBe(200);
    expect(repeated.body.publication.queueId).toBe(first.body.publication.queueId);
    expect(repeated.body.document.title).toBe("Private later draft");
  });

  it.each(["release", "billing", "cloud"])("refuses %s races before any approval write", async fault => {
    if (fault === "release") await db.doc("system/publicDeployment").update({ state: "deploying" });
    if (fault === "billing") await db.doc("system/billing").set({ disabled: true });
    if (fault === "cloud") await db.doc("system/cmsPublicationRuntime").update({ phase: "paused" });
    const before = await state();
    const response = await invoke("newsletter");
    expect(response.statusCode, JSON.stringify(response.body)).toBe(fault === "cloud" ? 503 : 409);
    expect(await state()).toEqual(before);
    expect((await db.doc("system/publicDeployment/contexts/public").get()).data()?.revision).toBe(7);
  });

  it("rechecks scoped publication permission on a lost-response retry", async () => {
    await invoke("sponsor");
    const outside = { ...actor, principal: { id: actor.uid, grants: [{ role: "editor", sections: ["watch"] }] } };
    const before = await state();
    expect((await invoke("sponsor", "approve", 2, outside)).statusCode).toBe(403);
    expect(await state()).toEqual(before);
  });

  it("creates one successor at a changed public context without approving a newer draft", async () => {
    const first = await invoke("sponsor");
    await db.doc("system/publicDeployment/contexts/public").update({ revision: 9 });
    await db.doc(`cmsPublishQueue/${first.body.publication.queueId}`).update({ status: "cancelled", error: "public_context_superseded" });
    const retry = await invoke("sponsor");
    expect(retry.statusCode, JSON.stringify(retry.body)).toBe(200);
    expect(retry.body.publication.queueId).not.toBe(first.body.publication.queueId);
    const rows = await Promise.all([first, retry].map(async result =>
      (await db.doc(`cmsPublishQueue/${result.body.publication.queueId}`).get()).data()!));
    expect(rows[0]).toMatchObject({ triggeredBy: actor.uid, triggeredAt: expect.anything() });
    expect(rows[1]).toMatchObject({ triggeredBy: actor.uid, triggeredAt: rows[0].triggeredAt });
    expect((await invoke("sponsor")).body.publication.queueId).toBe(retry.body.publication.queueId);
    expect((await db.collection("cmsVersionHistory").get()).size).toBe(1);
    expect((await db.doc("system/publicDeployment/contexts/public").get()).data()?.revision).toBe(9);
  });

  it("does not report success from aggregate completion or mixed-context consumer receipts", async () => {
    const response = await invoke("newsletter");
    const ref = db.doc(`cmsPublishQueue/${response.body.publication.queueId}`);
    const row = (await ref.get()).data()!;
    const identity = row.libraryCardPublication;
    const receipt = { rendererSha: release, contextRevision: 8, contextDigest: identity.contextDigest, verifiedAt: Date.now() };
    await ref.update({ status: "success", aggregateReceipt: { runtime: row.runtime, contextRevision: 8,
      contextDigest: identity.contextDigest, outputs: Object.fromEntries(["listings", "authors", "feed", "contentApi", "sitemap", "search"].map(name => [name, receipt])) } });
    expect(cards.libraryCardReceipt((await ref.get()).data()).missingConsumers).toEqual(["pages", "posts", "home"]);
    await ref.update({ consumerReceipts: { pages: receipt, posts: receipt, home: { ...receipt, contextRevision: 7 } } });
    expect(cards.libraryCardReceipt((await ref.get()).data()).status).toBe("pending");
    await ref.update({ "consumerReceipts.home": receipt });
    expect(cards.libraryCardReceipt((await ref.get()).data()).status).toBe("success");
    await db.doc("system/publicDeployment/contexts/public").update({ revision: 9 });
    await db.doc("system/billing").set({ disabled: true });
    const before = await state();
    const duplicate = await invoke("newsletter");
    expect(duplicate.statusCode, JSON.stringify(duplicate.body)).toBe(200);
    expect(duplicate.body.publication.queueId).toBe(ref.id);
    expect(await state()).toEqual(before);
  });

  it("keeps accepted removal and retry identity through Archive and Restore without another queue", async () => {
    await invoke("newsletter");
    const removal = await invoke("newsletter", "unpublish", 3);
    expect((await invoke("newsletter", "archive", 4)).statusCode).toBe(200);
    expect((await invoke("newsletter", "restore", 5)).statusCode).toBe(200);
    const metadata = await publicationMetadata(db, (await db.doc("cmsPosts/newsletter").get()).data(), "cmsPosts", "newsletter");
    expect(metadata).toMatchObject({ publiclyVisible: false, publicUpdatePending: true,
      libraryCardPublication: { queueId: removal.body.publication.queueId, action: "unpublish", sourceVersion: 4 } });
    expect((await db.collection("cmsPublishQueue").get()).size).toBe(2);
    const accepted = await cards.readLibraryCardPublication({ firestore: db, operationId: removal.body.publication.queueId });
    expect(accepted.publication.withdrawal).toBe(true);
    expect((await invoke("newsletter", "unpublish", 3)).statusCode).toBe(200);
  });

  it("translates moved output ownership into a recoverable card retry refusal", async () => {
    const response = await invoke("newsletter");
    const queueId = response.body.publication.queueId;
    await db.doc(`cmsPublishQueue/${queueId}`).update({ status: "failed" });
    await db.doc("cmsBackgroundOutputs/listings").update({ taskPath: `cmsPublishQueue/${"Z".repeat(20)}/backgroundOutputs/listings` });
    const retry = await invoke("newsletter");
    expect(retry.statusCode, JSON.stringify(retry.body)).toBe(409);
    expect(retry.body.error).toBe("Another publication is updating the public outputs. Try this card update again shortly.");
  });
});

it.each(["sponsor", "newsletter"] as const)("publishes %s approval and withdrawal", async kind => {
  const approval = await invoke(kind);
  expect(approval.statusCode, JSON.stringify(approval.body)).toBe(200);
  const removal = await invoke(kind, "unpublish", 3);
  expect(removal.statusCode, JSON.stringify(removal.body)).toBe(200);
});
