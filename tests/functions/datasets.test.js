import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import firebase from "../../functions/lib/firebase.js";
import datasets from "../../functions/datasets.js";
import { withCmsEdge } from "../../functions/lib/cms-edge.js";
import { datasetRelease } from "../fixtures/dataset-release.js";
import { datasetTable } from "../fixtures/dataset-table.js";
import reader from "../../functions/lib/dataset-download-reader.js";
import dependencies from "../../functions/lib/dataset-dependencies.js";

const { db, admin } = firebase;
let server, origin, owner, contributor, stranger, staff, viewer, editor;
async function account(profile) {
  const uid = `datasets-${randomUUID()}`;
  await admin.auth().createUser({ uid, email: `${uid}@example.test`, emailVerified: true });
  await db.doc("system/staffAccessActivation").set({ schema: 1, state: "active", cleanScan: true });
  await db.doc(`users/${uid}`).set({ active: true, ...profile });
  const response = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=synthetic`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token: await admin.auth().createCustomToken(uid), returnSecureToken: true }),
  });
  if (!response.ok) throw new Error("Synthetic emulator sign-in failed.");
  return { uid, token: (await response.json()).idToken };
}
async function call(body, actor = owner, headers = {}) {
  const response = await fetch(origin, { method: "POST", headers: { "Content-Type": "application/json", "x-njpbs-cms-edge": "synthetic-edge",
    ...(actor ? { Authorization: `Bearer ${actor.token}` } : {}), ...headers }, body: JSON.stringify(body) });
  return { status: response.status, body: await response.json(), cache: response.headers.get("cache-control") };
}
async function save(release = datasetRelease(), actor = owner, existing = null) {
  const response = await call({ action: "save", title: "Synthetic dataset", release, requestId: randomUUID(),
    ...(existing ? { id: existing.id, baseVersion: existing.version } : {}) }, actor);
  expect(response.status, response.body.error).toBe(200);
  return response.body.dataset;
}
async function transition(record, action, actor = owner, extra = {}) {
  return call({ action, id: record.id, baseVersion: record.version, requestId: randomUUID(),
    ...(action === "discard" ? { reason: "Started by mistake" } : {}), ...extra }, actor);
}
beforeAll(async () => {
  if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST) throw new Error("Use Auth and Firestore emulators.");
  [owner, contributor, stranger, staff, viewer, editor] = await Promise.all([
    account({ accessTier: "admin" }), account({ accessTier: "contributor" }),
    account({ accessTier: "contributor" }), account({ grants: [{ role: "staff" }] }),
    account({ accessTier: "viewer" }), account({ accessTier: "editor" }),
  ]);
  const handler = withCmsEdge(datasets.createDatasetsHandler(), { readSecret: () => "synthetic-edge" });
  server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    req.rawBody = Buffer.concat(chunks);
    req.body = JSON.parse(req.rawBody.toString());
    res.set = (name, value) => { res.setHeader(name, value); return res; };
    res.status = code => { res.statusCode = code; return res; };
    res.json = value => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(value)); return res; };
    await handler(req, res);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
}, 20_000);
afterAll(async () => { if (server) await new Promise(resolve => server.close(resolve)); });

describe("dataset HTTP/Auth/Firestore boundary", () => {
  it("refuses anonymous, edge bypass, inactive staff and forged server fields", async () => {
    expect((await call({ action: "list" }, null)).status).toBe(401);
    expect((await call({ action: "list" }, owner, { "x-njpbs-cms-edge": "wrong" })).status).toBe(403);
    expect((await call({ action: "save", title: "Forged", release: datasetRelease(), ownerUid: owner.uid, requestId: randomUUID() })).status).toBe(400);
    const inactive = await account({ accessTier: "owner", active: false });
    expect((await call({ action: "list" }, inactive)).status).toBe(403);
    expect((await call({ action: "save", title: "Bad source", release: { ...datasetRelease(), approvedBy: owner.uid }, requestId: randomUUID() })).status).toBe(400);
  });
  it("keeps saves private, enforces owner and approval permission, and retains immutable corrections", async () => {
    let record = await save(datasetRelease(), contributor);
    expect(record).toMatchObject({ ownerUid: contributor.uid, state: "draft", approvedReleaseId: null, version: 1, canApprove: true, canArchive: false });
    // A stored role grant without an access level confers no read.
    const staffRead = await call({ action: "get", id: record.id }, staff);
    expect(staffRead.status).toBe(403);
    expect(staffRead.cache).toBe("private, no-store");
    expect(staffRead.body).not.toHaveProperty("dataset");
    expect((await transition(record, "review", stranger)).status).toBe(403);
    expect((await transition(record, "approve", stranger, { expectedUseCount: 0 })).status).toBe(403);
    record = (await transition(record, "review", contributor)).body.dataset;
    expect(record.state).toBe("review");
    const approved = await transition(record, "approve", owner, { expectedUseCount: 0 });
    expect(approved.status, approved.body.error).toBe(200);
    record = approved.body.dataset;
    const firstRef = db.doc(`cmsDatasets/${record.id}/releases/${record.approvedReleaseId}/revisions/1`);
    const first = (await firstRef.get()).data();
    expect(first).toMatchObject({ revision: 1, approvedBy: owner.uid, release: { value: 4.2 } });
    expect(first.digest).toMatch(/^[a-f0-9]{64}$/);
    const corrected = { ...datasetRelease(), value: 4.3, changeKind: "correction", changeNote: "The source revised September from 4.2% to 4.3%." };
    record = await save(corrected, contributor, record);
    expect((await firstRef.get()).data()).toEqual(first);
    record = (await transition(record, "review", contributor)).body.dataset;
    record = (await transition(record, "approve", owner, { expectedUseCount: 0 })).body.dataset;
    expect(record.approvedReleaseId).toBe(first.releaseId);
    expect((await firstRef.get()).data()).toEqual(first);
    expect((await db.doc(`cmsDatasets/${record.id}/releases/${first.releaseId}/revisions/2`).get()).data())
      .toMatchObject({ revision: 2, release: { value: 4.3, changeKind: "correction" } });
  });
  it("lets whoever may edit a dataset approve a draft that nothing public uses, with open rights details", async () => {
    const reuse = { display: "unknown", exports: "unknown", evidence: "", note: "", license: "" };
    const record = await save({ ...datasetRelease(), reuse }, contributor);
    // No review request: the draft itself is approved, and exactly that version is frozen.
    const approved = await transition(record, "approve", contributor, { expectedUseCount: 0 });
    expect(approved.status, approved.body.error).toBe(200);
    expect(approved.body.dataset).toMatchObject({ state: "approved", approvedReleaseId: record.workingReleaseId });
    const figure = await call({ action: "figure", id: record.id, version: { mode: "pinned", releaseId: record.workingReleaseId } }, contributor);
    expect(figure.body.figure).toMatchObject({ revision: 1, release: { value: 4.2, reuse: { display: "unknown" } } });
    // The next version has no public use either.
    const next = await save({ ...datasetRelease(), value: 4.5, reuse }, contributor, approved.body.dataset);
    expect(next.canApprove).toBe(true);
    expect((await transition(next, "approve", contributor, { expectedUseCount: 0 })).status).toBe(200);
    // Archiving still needs the publisher right.
    expect((await transition(next, "archive", contributor, { expectedUseCount: 0 })).status).toBe(403);
  });
  it("stops a release whose display rights a person set to denied, for everyone", async () => {
    const record = await save({ ...datasetRelease(), reuse: { ...datasetRelease().reuse, display: "denied" } }, contributor);
    for (const actor of [contributor, owner]) {
      const refused = await transition(record, "approve", actor, { expectedUseCount: 0 });
      expect(refused).toMatchObject({ status: 400, body: { error: expect.stringContaining("reuse.display: Display rights are set to denied") } });
    }
  });
  it("does not let an editor change what a live page shows", async () => {
    let record = await save(datasetRelease(), editor);
    record = (await transition(record, "approve", editor, { expectedUseCount: 0 })).body.dataset;
    const releaseId = record.approvedReleaseId;
    for (const releasePolicy of ["latestApproved", "pinned"]) {
      const use = db.collection("cmsDatasetUses").doc();
      await use.set({ datasetId: record.id, collection: "cmsPages", documentId: "synthetic", blockId: "figure", releaseId, releasePolicy });
      for (const release of [
        { ...datasetRelease(), value: 9.9 },
        { ...datasetRelease(), value: 9.9, changeKind: "correction", changeNote: "Changed by an editor." },
      ]) {
        const draft = await save(release, editor, record);
        expect(draft.canApprove).toBe(false);
        expect((await call({ action: "get", id: record.id }, editor)).body.dataset.canApprove).toBe(false);
        expect((await call({ action: "get", id: record.id }, owner)).body.dataset.canApprove).toBe(true);
        for (const expectedUseCount of [0, 1])
          expect(await transition(draft, "approve", editor, { expectedUseCount })).toMatchObject({ status: 403, body: { error: expect.stringContaining("Ask a publisher") } });
        record = (await transition(draft, "discard", editor)).body.dataset;
      }
      await use.delete();
    }
    const shown = await call({ action: "figure", id: record.id, version: { mode: "latestApproved" } }, editor);
    expect(shown.body.figure).toMatchObject({ releaseId, revision: 1, release: { value: 4.2 } });
  });
  it("needs a publisher for a release that adds or replaces a public download", async () => {
    const open = { ...datasetRelease(), reuse: { ...datasetRelease().reuse, exports: "allowed", license: "CC BY 4.0" } };
    let record = await save(open, editor);
    expect(record.canApprove).toBe(false);
    expect((await transition(record, "approve", editor, { expectedUseCount: 0 })).status).toBe(403);
    record = (await transition(record, "approve", owner, { expectedUseCount: 0 })).body.dataset;
    // The next release has no download of its own, but it would withdraw the public one.
    for (const release of [datasetRelease(), { ...datasetRelease(), changeKind: "correction", changeNote: "Corrected." }]) {
      const draft = await save(release, editor, record);
      expect((await transition(draft, "approve", editor, { expectedUseCount: 0 })).status).toBe(403);
      record = (await transition(draft, "discard", editor)).body.dataset;
    }
  });
  it("names who approved the current revision of each release, when, and the approved note", async () => {
    await db.doc(`users/${owner.uid}`).update({ displayName: "Pat Publisher" });
    let record = await save();
    record = (await transition(record, "approve", owner, { expectedUseCount: 0 })).body.dataset;
    const releases = async () => (await call({ action: "releases", id: record.id })).body.releases;
    expect(await releases()).toMatchObject([{ approvedRevision: 1, approvedByName: "Pat Publisher", approvedAt: record.updatedAt, changeNote: "" }]);
    record = await save({ ...datasetRelease(), value: 4.4, changeKind: "correction", changeNote: "The agency revised September." }, owner, record);
    record = (await transition(record, "approve", owner, { expectedUseCount: 0 })).body.dataset;
    expect(await releases()).toMatchObject([{ approvedRevision: 2, approvedAt: record.updatedAt, changeNote: "The agency revised September." }]);
    const revision = db.doc(`cmsDatasets/${record.id}/releases/${record.approvedReleaseId}/revisions/2`);
    await revision.update({ approvedBy: "system:plugin:data-hub" });
    expect((await releases())[0].approvedByName).toBe("the data-hub plugin");
    await revision.update({ approvedBy: "removed-account" });
    expect((await releases())[0].approvedByName).toBe("a staff member");
  });
  it("discards a draft and returns the dataset to its approved release", async () => {
    let record = await save(datasetRelease(), contributor);
    record = (await transition(record, "review", contributor)).body.dataset;
    record = (await transition(record, "approve", owner, { expectedUseCount: 0 })).body.dataset;
    const { approvedReleaseId, workingRelease } = record;
    expect((await transition(record, "discard", contributor)).status).toBe(409);
    record = await save({ ...datasetRelease(), label: "Started by mistake" }, contributor, record);
    expect(record.workingReleaseId).not.toBe(approvedReleaseId);
    expect((await transition(record, "discard", stranger)).status).toBe(403);
    record = (await transition(record, "review", contributor)).body.dataset;
    for (const reason of [undefined, "  ", "x".repeat(501), 5])
      expect((await transition(record, "discard", contributor, { reason })).status).toBe(400);
    const discarded = await transition(record, "discard", contributor, { reason: " Wrong month in the source table. " });
    expect(discarded.status, discarded.body.error).toBe(200);
    expect(discarded.body.dataset).toMatchObject({ state: "approved", approvedReleaseId, workingReleaseId: approvedReleaseId, workingRelease, version: record.version + 1 });
    expect((await db.collection(`cmsDatasets/${record.id}/releases`).get()).size).toBe(1);
    const log = await db.collection("admin_logs").where("target", "==", `cmsDatasets/${record.id}`).where("action", "==", "dataset.discard").get();
    expect(log.docs.map(row => row.data().after.reason)).toEqual(["Wrong month in the source table."]);
    // The discarded draft stays in the dataset's private history.
    expect(discarded.body.dataset.discardedDraftCount).toBe(1);
    const history = await call({ action: "discardedDrafts", id: record.id }, contributor);
    expect(history.body.drafts).toEqual([{ version: record.version, label: "Started by mistake", period: datasetRelease().period.label, discardedAt: expect.any(String), discardedByName: expect.any(String),
      reason: "Wrong month in the source table." }]);
    const kept = await call({ action: "discardedDraft", id: record.id, draftVersion: record.version }, contributor);
    expect(kept.body).toMatchObject({ title: record.title, release: record.workingRelease });
    expect((await call({ action: "discardedDraft", id: record.id, draftVersion: 999 }, contributor)).status).toBe(404);
    expect((await call({ action: "discardedDraft", id: record.id, draftVersion: "1" }, contributor)).status).toBe(400);
    expect((await call({ action: "discardedDrafts", id: record.id }, staff)).status).toBe(403);
    // Another discard adds to the history and keeps the first draft.
    let next = await save({ ...datasetRelease(), label: "Second mistake" }, contributor, discarded.body.dataset);
    next = (await transition(next, "discard", contributor)).body.dataset;
    expect(next.discardedDraftCount).toBe(2);
    expect((await call({ action: "discardedDrafts", id: record.id }, contributor)).body.drafts.map(draft => draft.label)).toEqual(["Second mistake", "Started by mistake"]);
    // Older drafts are on the next page.
    const drafts = db.collection(`cmsDatasets/${record.id}/discardedDrafts`), stored = (await drafts.doc(String(record.version)).get()).data();
    await Promise.all(Array.from({ length: 20 }, (_, index) => drafts.doc(String(100 + index)).set({ ...stored, version: 100 + index })));
    const first = (await call({ action: "discardedDrafts", id: record.id }, contributor)).body;
    expect(first.drafts.map(draft => draft.version)).toEqual(Array.from({ length: 20 }, (_, index) => 119 - index));
    const older = (await call({ action: "discardedDrafts", id: record.id, before: first.nextBefore }, contributor)).body;
    expect(older).toMatchObject({ drafts: [{ label: "Second mistake" }, { label: "Started by mistake" }], nextBefore: null });
    expect((await call({ action: "discardedDrafts", id: record.id, before: "x" }, contributor)).status).toBe(400);
  });
  it("lets only the creator discard a dataset that was never approved, and an approver bring it back", async () => {
    let record = await save(datasetRelease(), contributor);
    expect(record).toMatchObject({ createdBy: contributor.uid, canDiscard: true, canRestore: false });
    // Another person's edit does not make that person the creator.
    record = await save({ ...datasetRelease(), label: "Edited by another person" }, editor, record);
    expect(record).toMatchObject({ createdBy: contributor.uid, canEdit: true, canDiscard: false });
    const refused = await transition(record, "discard", editor);
    expect(refused).toMatchObject({ status: 403, body: { error: expect.stringContaining("Only the person who created this dataset") } });
    expect((await transition(record, "discard", stranger)).status).toBe(403);
    expect((await transition(record, "discard", owner)).status).toBe(403);
    expect((await transition(record, "restore", owner)).status).toBe(409);

    const discarded = await transition(record, "discard", contributor);
    expect(discarded.status, discarded.body.error).toBe(200);
    expect(discarded.body.dataset).toMatchObject({ archived: true, workingRelease: record.workingRelease, canEdit: false, canDiscard: false, canRestore: false });
    expect((await call({ action: "get", id: record.id }, owner)).body.dataset).toMatchObject({ archived: true, canRestore: true });
    expect((await transition(discarded.body.dataset, "discard", contributor)).status).toBe(409);
    expect((await transition(discarded.body.dataset, "restore", contributor)).status).toBe(403);
    expect((await transition(discarded.body.dataset, "restore", editor)).status).toBe(403);

    const restored = await transition(discarded.body.dataset, "restore", owner);
    expect(restored.status, restored.body.error).toBe(200);
    expect(restored.body.dataset).toMatchObject({ archived: false, state: "draft", createdBy: contributor.uid, workingRelease: record.workingRelease });
    const actions = (await db.collection("admin_logs").where("target", "==", `cmsDatasets/${record.id}`).get()).docs.map(row => row.data().action);
    expect(actions.filter(action => ["dataset.discard", "dataset.restore"].includes(action)).sort()).toEqual(["dataset.discard", "dataset.restore"]);
  });
  it("does not bring back an archived dataset that has an approved release", async () => {
    let record = await save();
    record = (await transition(record, "review")).body.dataset;
    record = (await transition(record, "approve", owner, { expectedUseCount: 0 })).body.dataset;
    await db.doc(`cmsDatasets/${record.id}`).update({ archived: true });
    expect((await call({ action: "get", id: record.id })).body.dataset.canRestore).toBe(false);
    expect((await transition(record, "restore")).status).toBe(409);
  });
  it("names the creator of an older draft only while its first save is its last one", async () => {
    const record = await save(datasetRelease(), contributor);
    const ref = db.doc(`cmsDatasets/${record.id}`);
    await ref.update({ createdBy: admin.firestore.FieldValue.delete() });
    expect((await call({ action: "get", id: record.id }, contributor)).body.dataset.canDiscard).toBe(true);
    await ref.update({ version: 2 });
    expect((await call({ action: "get", id: record.id }, contributor)).body.dataset.canDiscard).toBe(false);
    expect((await transition({ ...record, version: 2 }, "discard", contributor)).status).toBe(403);
  });
  it("admits one concurrent save, replays exact requests, and reads current authority", async () => {
    const record = await save(datasetRelease(), contributor);
    const body = { action: "save", id: record.id, baseVersion: record.version, requestId: randomUUID(), title: "Changed", release: datasetRelease() };
    const results = await Promise.all([call(body, contributor), call({ ...body, requestId: randomUUID() }, contributor)]);
    expect(results.map(result => result.status).sort()).toEqual([200, 409]);
    const winner = results[0].status === 200 ? results[0] : results[1];
    if (results[0].status === 200) expect((await call(body, contributor)).body).toMatchObject({ replayed: true, dataset: { version: 2 } });
    expect(winner.body.dataset.version).toBe(2);
    await db.doc(`users/${contributor.uid}`).update({ active: false });
    expect((await call({ action: "get", id: record.id }, contributor)).status).toBe(403);
    await db.doc(`users/${contributor.uid}`).update({ active: true });
  });
  it("refuses approval and archival when a published-use index needs repair", async () => {
    let record = await save();
    record = (await transition(record, "review")).body.dataset;
    const use = db.collection("cmsDatasetUses").doc();
    await use.set({ datasetId: record.id, collection: "cmsPosts", documentId: "synthetic", blockId: "figure" });
    expect((await transition(record, "approve", owner, { expectedUseCount: 0 })).status).toBe(409);
    expect((await transition(record, "archive", owner, { expectedUseCount: 0 })).status).toBe(409);
    expect((await db.doc(`cmsDatasets/${record.id}`).get()).data().state).toBe("review");
    await use.delete();
  });
  it("validates ownership transfer and applies current owner access", async () => {
    let record = await save(datasetRelease(), contributor);
    const body = { action: "assign", id: record.id, baseVersion: record.version, ownerUid: stranger.uid, requestId: randomUUID() };
    expect((await call(body, contributor)).status).toBe(403);
    expect((await call({ action: "owners" }, contributor)).status).toBe(403);
    expect((await call({ ...body, ownerUid: staff.uid })).status).toBe(400);
    // An active Viewer can read but not create, so it cannot own a dataset.
    expect((await call({ ...body, ownerUid: viewer.uid })).status).toBe(400);
    const assigned = await call(body);
    expect(assigned.status, assigned.body.error).toBe(200);
    record = assigned.body.dataset;
    expect(record.ownerUid).toBe(stranger.uid);
    expect((await transition(record, "review", contributor)).status).toBe(403);
    expect((await transition(record, "review", stranger)).status).toBe(200);
  });
  it("pages all reporting releases without losing older correction choices", async () => {
    const record = await save();
    const refs = db.collection(`cmsDatasets/${record.id}/releases`);
    const batch = db.batch();
    const ids = Array.from({ length: 101 }, (_, index) => `reporting-${String(index).padStart(3, "0")}`);
    for (const id of ids) batch.set(refs.doc(id), { label: id, releasedOn: "2026-10-20", approvedRevision: 1 });
    await batch.commit();
    const first = await call({ action: "releases", id: record.id });
    expect(first.status).toBe(200);
    expect(first.body.releases.map(release => release.id)).toEqual(ids.slice(0, 100));
    expect(first.body).toMatchObject({ hasMore: true, nextCursor: "reporting-099" });
    const second = await call({ action: "releases", id: record.id, cursor: first.body.nextCursor });
    expect(second.status).toBe(200);
    expect(second.body.releases.map(release => release.id)).toEqual(["reporting-100"]);
    expect(second.body).toMatchObject({ hasMore: false, nextCursor: null });
    expect((await call({ action: "releases", id: record.id, cursor: "bad/path" })).status).toBe(400);
  });
  it("loads an exact historical release for correction after a newer reporting release", async () => {
    let record = await save();
    record = (await transition(record, "review")).body.dataset;
    record = (await transition(record, "approve", owner, { expectedUseCount: 0 })).body.dataset;
    const september = record.approvedReleaseId;
    const next = { ...datasetRelease(), period: { start: "2026-10-01", end: "2026-10-31", label: "October 2026" }, value: 4.4 };
    record = await save(next, owner, record);
    record = (await transition(record, "review")).body.dataset;
    record = (await transition(record, "approve", owner, { expectedUseCount: 0 })).body.dataset;
    const october = record.approvedReleaseId;
    expect(october).not.toBe(september);
    const historical = await call({ action: "release", id: record.id, releaseId: september });
    expect(historical.status).toBe(200);
    expect(historical.body.release).toMatchObject({ value: 4.2, period: { label: "September 2026" } });
    const saved = await call({ action: "save", id: record.id, baseVersion: record.version, title: record.title,
      releaseId: september, requestId: randomUUID(), release: { ...historical.body.release, value: 4.3, changeKind: "correction", changeNote: "Corrected September source value." } });
    record = (await transition(saved.body.dataset, "review")).body.dataset;
    record = (await transition(record, "approve", owner, { expectedUseCount: 0 })).body.dataset;
    expect(record.approvedReleaseId).toBe(october);
    const head = (await db.doc(`cmsDatasets/${record.id}/releases/${september}`).get()).data();
    expect(head.approvedRevision).toBe(2);
    const read = revision => call({ action: "release", id: record.id, releaseId: september, revision });
    expect((await read(1)).body.release).toEqual(historical.body.release);
    expect((await read(2)).body.release.value).toBe(4.3);
    expect((await read(3)).status).toBe(404);
    expect((await read(0)).status).toBe(400);
  });
  it("keeps a table private until a figure or a license opens it, and freezes it with a page", async () => {
    const download = (id) => reader.readDatasetDownload({ firestore: db, request: { datasetId: id, releaseId: null, revision: null, format: "json" } });
    let record = await save(datasetTable(), contributor);
    expect(record).toMatchObject({ kind: "table", state: "draft" });
    expect(await download(record.id)).toEqual({ kind: "missing" });
    record = (await transition(record, "approve", contributor, { expectedUseCount: 0 })).body.dataset;
    expect(record).toMatchObject({ kind: "table", state: "approved" });
    // Approved, but on no page and without a license: no reader gets it, and the public list does not name it.
    expect(await download(record.id)).toEqual({ kind: "gone" });
    const listed = await call({ action: "list" }, contributor);
    expect(listed.body.datasets.find((item) => item.id === record.id)).toMatchObject({ kind: "table" });
    expect((await reader.readDatasetList({ firestore: db })).datasets.map((item) => item.id)).not.toContain(record.id);
    const figure = await call({ action: "figure", id: record.id, version: { mode: "latestApproved" } }, contributor);
    expect(figure).toMatchObject({ status: 409, body: { error: expect.stringContaining("is a table") } });
    // A page can hold it as a lookup. A step of a story has no room for a search.
    const placed = { datasetId: record.id, version: { mode: "latestApproved" }, display: "expanded" };
    const freeze = (blocks) => db.runTransaction((transaction) =>
      dependencies.resolveDatasetFiguresInTransaction({ firestore: db, transaction, snapshot: { blocks } }));
    const block = { id: "tax", type: "data_figure", order: 0, visible: true, data: placed };
    const [frozen] = (await freeze([block])).datasetFigures.releases;
    expect(frozen).toMatchObject({ kind: "table", datasetId: record.id, rows: datasetTable().rows });
    for (const field of ["upload", "changeNote", "release"]) expect(frozen).not.toHaveProperty(field);
    const step = { text: "Taxes", assetId: "", alt: "", caption: "", figure: placed };
    await expect(freeze([{ id: "story", type: "scroll_story", order: 0, visible: true, data: { steps: [step] } }])).rejects.toThrow("is a table");
    // A license opens the file at approval, so an editor without the publisher right cannot approve it.
    const reuse = { ...datasetTable().reuse, exports: "allowed", license: "Public domain" };
    record = await save({ ...datasetTable(), reuse }, contributor, record);
    expect((await transition(record, "approve", contributor, { expectedUseCount: 0 })).status).toBe(403);
    expect(await download(record.id)).toEqual({ kind: "gone" });
    expect((await transition(record, "approve", owner, { expectedUseCount: 0 })).status).toBe(200);
    const open = await download(record.id);
    expect(open).toMatchObject({ kind: "download", projection: { kind: "table", rows: datasetTable().rows, reuse: { license: "Public domain" } } });
    for (const field of ["upload", "changeNote", "release"]) expect(open.projection).not.toHaveProperty(field);
    expect(JSON.stringify(open)).not.toContain("Synthetic rights fixture");
  });
  it("needs a change note when the rows of the next table differ", async () => {
    let record = await save(datasetTable(), contributor);
    record = (await transition(record, "approve", contributor, { expectedUseCount: 0 })).body.dataset;
    const next = datasetTable();
    next.rows.pop();
    next.groups.pop();
    record = await save(next, contributor, record);
    for (const action of ["review", "approve"]) {
      const refused = await transition(record, action, contributor, action === "approve" ? { expectedUseCount: 0 } : {});
      expect(refused).toMatchObject({ status: 409, body: { error: expect.stringContaining("changeNote: The rows or columns differ from the last approved release. Missing: Washington Township (Warren), code 2122.") } });
    }
    record = await save({ ...next, changeNote: "The town joined its neighbor." }, contributor, record);
    expect((await transition(record, "approve", contributor, { expectedUseCount: 0 })).status).toBe(200);
  });
  it("checks a table again on the server and does not let a table replace a measure", async () => {
    const forged = datasetTable();
    forged.rows[0].name = "<script>alert(1)</script>";
    const refused = await call({ action: "save", title: "Forged", release: forged, requestId: randomUUID() });
    expect(refused).toMatchObject({ status: 400, body: { error: "rows.0.name: A name cannot contain < or >." } });
    const measure = await save();
    expect((await call({ action: "save", title: "Swap", release: datasetTable(), id: measure.id, baseVersion: measure.version, requestId: randomUUID() })).status).toBe(409);
    // A measure keeps its lower size limit.
    const large = { ...datasetRelease(), methodNote: "x".repeat(300 * 1024) };
    expect((await call({ action: "save", title: "Large", release: large, requestId: randomUUID() })).status).toBe(400);
    expect((await call({ action: "save", title: "Larger", release: { ...large, methodNote: "x".repeat(600 * 1024) }, requestId: randomUUID() })).status).toBe(413);
  });
  it("stores the largest table that the format allows", async () => {
    const wide = datasetTable();
    const columns = Array.from({ length: 10 }, (_, index) => ({ key: `c${index}`, label: `C${index}`, unit: "number" }));
    const rows = Array.from({ length: 3000 }, (_, index) => {
      const id = String(index).padStart(4, "0");
      const name = `Town ${id} ${"x".repeat(12)}`;
      return { id, slug: name.toLowerCase().replaceAll(" ", "-"), name, values: columns.map(() => 1) };
    });
    const release = { ...wide, columns, rows, groupLabel: undefined, groups: undefined, total: undefined, upload: { id: "a", name: "b", values: columns.map((column) => column.label) } };
    const record = await save(release, contributor);
    expect((await transition(record, "approve", contributor, { expectedUseCount: 0 })).status).toBe(200);
  }, 30_000);
});
