import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import firebase from "../../functions/lib/firebase.js";
import plugins from "../../functions/plugins.js";
import pluginConnections from "../../functions/lib/plugin-connections.js";
import { withCmsEdge } from "../../functions/lib/cms-edge.js";
import { datasetRelease } from "../fixtures/dataset-release.js";

const { db, admin } = firebase;
const { connectionRef, publishConnectedRelease } = pluginConnections;
const REPOSITORY = "example-org/data-hub-plugin";
const COMMIT = "a".repeat(40);
const manifest = () => ({ manifestVersion: 1, id: "data-hub", name: "Data Hub", description: "Synthetic plugin", maintainers: ["example"],
  version: "1.0.0", hostApi: "2026-12", permissions: ["datasets:connect"], screens: [], embeds: [], secrets: [],
  datasets: [{ key: "electricity", title: "Electricity price", kind: "dataset-release", visibility: "public",
    schema: "schemas/electricity.json", feed: "feeds/electricity.json" }] });
const schema = { type: "object", properties: { value: { $ref: "#/$defs/number" } }, $defs: { number: { type: "number" } } };
let files, server, origin, adminAccount, contributor, datasetId;

function fakeGitHub(url) {
  const body = files[url];
  return Promise.resolve(body === undefined ? new Response("{}", { status: 404 }) : new Response(JSON.stringify(body), { status: 200 }));
}
async function account(profile) {
  const uid = `plugins-${randomUUID()}`;
  await admin.auth().createUser({ uid, email: `${uid}@example.test`, emailVerified: true });
  await db.doc("system/staffAccessActivation").set({ schema: 1, state: "active", cleanScan: true });
  await db.doc(`users/${uid}`).set({ active: true, ...profile });
  const response = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=synthetic`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token: await admin.auth().createCustomToken(uid), returnSecureToken: true }),
  });
  if (!response.ok) throw new Error("Synthetic emulator sign-in failed.");
  return { uid, token: (await response.json()).idToken };
}
async function call(body, actor = adminAccount) {
  const response = await fetch(origin, { method: "POST", headers: { "Content-Type": "application/json", "x-njpbs-cms-edge": "synthetic-edge",
    Authorization: `Bearer ${actor.token}` }, body: JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
}
const connection = async () => (await connectionRef(db, "data-hub", "electricity").get()).data();
const plugin = async () => (await db.doc("cmsPlugins/data-hub").get()).data();
async function feed(release, commit = randomUUID().replaceAll("-", "").padEnd(40, "0")) {
  const [record, current] = await Promise.all([plugin(), connection()]);
  const version = (await db.doc(`cmsPluginVersions/${record.activeVersionId}`).get()).data();
  return { commit, release, binding: { versionId: record.activeVersionId, schemaDigest: version.schemas.electricity.digest,
    configRevision: current.configRevision } };
}
const publish = async value => publishConnectedRelease({ firestore: db, pluginId: "data-hub", datasetKey: "electricity", feed: value, now: new Date().toISOString() });
const release = value => ({ ...datasetRelease(), value, points: [{ period: "2026-09-30", value }] });

beforeAll(async () => {
  if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST) throw new Error("Use Auth and Firestore emulators.");
  [adminAccount, contributor] = await Promise.all([account({ accessTier: "admin" }), account({ accessTier: "contributor" })]);
  const handler = withCmsEdge(plugins.createPluginsHandler({ fetchImpl: fakeGitHub }), { readSecret: () => "synthetic-edge" });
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
  datasetId = `plugin-${randomUUID()}`;
  await db.doc(`cmsDatasets/${datasetId}`).set({ title: "Synthetic electricity", ownerUid: adminAccount.uid, ownerName: "Admin", version: 1,
    state: "approved", archived: false, approvedReleaseId: null, updatedBy: adminAccount.uid, updatedAt: new Date().toISOString() });
}, 20_000);
afterAll(async () => { if (server) await new Promise(resolve => server.close(resolve)); });

describe("plugin host data path", () => {
  it("installs only for settings managers and refuses a schema with a remote $ref", async () => {
    files = { [`https://api.github.com/repos/${REPOSITORY}`]: { id: 4242, full_name: REPOSITORY },
      [`https://raw.githubusercontent.com/${REPOSITORY}/${COMMIT}/boardwalk-plugin.json`]: manifest(),
      [`https://raw.githubusercontent.com/${REPOSITORY}/${COMMIT}/schemas/electricity.json`]: { ...schema, $defs: { number: { $ref: "https://example.test/number.json" } } } };
    expect((await call({ action: "install", repository: REPOSITORY, commit: COMMIT, baseVersion: 0 }, contributor)).status).toBe(403);
    files[`https://raw.githubusercontent.com/${REPOSITORY}/${COMMIT}/boardwalk-plugin.json`] = { ...manifest(), hostApi: "2025-01" };
    expect((await call({ action: "install", repository: REPOSITORY, commit: COMMIT, baseVersion: 0 })).status).toBe(400);
    files[`https://raw.githubusercontent.com/${REPOSITORY}/${COMMIT}/boardwalk-plugin.json`] = manifest();
    const remote = await call({ action: "install", repository: REPOSITORY, commit: COMMIT, baseVersion: 0 });
    expect(remote.status).toBe(400);
    expect(remote.body.error).toMatch(/another file or host/);
    files[`https://raw.githubusercontent.com/${REPOSITORY}/${COMMIT}/schemas/electricity.json`] = schema;
    const installed = await call({ action: "install", repository: REPOSITORY, commit: COMMIT, baseVersion: 0 });
    expect(installed.status, installed.body.error).toBe(200);
    expect(installed.body.plugin).toMatchObject({ id: "data-hub", repositoryId: 4242, enabled: true, version: 1, activeVersionId: `data-hub-${COMMIT}` });
    const version = (await db.doc(`cmsPluginVersions/data-hub-${COMMIT}`).get()).data();
    expect(version.schemas.electricity.digest).toMatch(/^[a-f0-9]{64}$/);
    const audit = await db.collection("admin_logs").where("target", "==", "cmsPlugins/data-hub").where("action", "==", "plugin.install").get();
    expect(audit.size).toBe(1);
  });

  it("holds the first feed for one approval, then publishes later feeds with no staff call", async () => {
    expect((await call({ action: "connect", pluginId: "data-hub", datasetKey: "electricity", datasetId, baseVersion: 0 }, contributor)).status).toBe(403);
    const connected = await call({ action: "connect", pluginId: "data-hub", datasetKey: "electricity", datasetId, baseVersion: 0 });
    expect(connected.status, connected.body.error).toBe(200);
    expect(connected.body.connection).toMatchObject({ configRevision: 1, authorizedConfigRevision: null, paused: false });
    expect(await publish(await feed(release(17.1)))).toEqual({ pendingApproval: true });
    expect((await db.doc(`cmsDatasets/${datasetId}`).get()).data().approvedReleaseId).toBeNull();
    const approved = await call({ action: "approve", pluginId: "data-hub", datasetKey: "electricity", baseVersion: 1 });
    expect(approved.status, approved.body.error).toBe(200);
    expect(approved.body.publication).toMatchObject({ published: true });
    const first = approved.body.publication.releaseId;
    let dataset = (await db.doc(`cmsDatasets/${datasetId}`).get()).data();
    expect(dataset).toMatchObject({ state: "approved", approvedReleaseId: first, refreshJobId: approved.body.publication.refreshJobId, updatedBy: "system:plugin:data-hub" });
    const revision = (await db.doc(`cmsDatasets/${datasetId}/releases/${first}/revisions/1`).get()).data();
    expect(revision).toMatchObject({ approvedBy: "system:plugin:data-hub", authorizedBy: adminAccount.uid });
    expect((await db.doc(`cmsDatasetRefreshJobs/${dataset.refreshJobId}`).get()).exists).toBe(true);
    const second = await publish(await feed(release(18.4)));
    expect(second).toMatchObject({ published: true });
    dataset = (await db.doc(`cmsDatasets/${datasetId}`).get()).data();
    expect(dataset.approvedReleaseId).toBe(second.releaseId);
    const audit = await db.collection("admin_logs").where("target", "==", `cmsDatasets/${datasetId}`).where("action", "==", "plugin.data.publish").get();
    expect(audit.size).toBe(2);
    expect(await publish(await feed(release(18.4)))).toEqual({ unchanged: true });
  });

  it("refuses or holds each unsafe feed and keeps the last good release", async () => {
    const before = (await db.doc(`cmsDatasets/${datasetId}`).get()).data().approvedReleaseId;
    expect(await publish({ ...await feed(release(19)), binding: { ...(await feed(release(19))).binding, schemaDigest: "0".repeat(64) } })).toEqual({ revalidate: true });
    expect(await publish(await feed({ ...release(19), changeKind: "correction" }))).toEqual({ held: "A correction needs staff review in Boardwalk." });
    const incomplete = release(19);
    delete incomplete.source;
    expect((await publish(await feed(incomplete))).held).toBeTruthy();
    expect((await connection()).lastHoldReason).toBeTruthy();
    await db.doc(`cmsDatasets/${datasetId}`).update({ state: "draft" });
    expect(await publish(await feed(release(19)))).toEqual({ held: "Staff have a draft or review open on this dataset." });
    await db.doc(`cmsDatasets/${datasetId}`).update({ state: "approved" });
    const job = (await db.doc(`cmsDatasets/${datasetId}`).get()).data().refreshJobId;
    await db.doc(`cmsDatasetRefreshJobs/${job}`).update({ status: "pending" });
    const pending = await feed(release(19.5));
    expect(await publish(pending)).toEqual({ held: "The last dataset refresh has not finished." });
    expect((await connection()).pendingData.commit).toBe(pending.commit);
    await db.doc(`cmsDatasetRefreshJobs/${job}`).update({ status: "success" });
    let current = await connection();
    expect((await call({ action: "pause", pluginId: "data-hub", datasetKey: "electricity", baseVersion: current.version })).status).toBe(200);
    expect(await publish(await feed(release(20)))).toEqual({ refused: "paused" });
    current = await connection();
    expect((await call({ action: "resume", pluginId: "data-hub", datasetKey: "electricity", baseVersion: current.version })).status).toBe(200);
    expect((await call({ action: "disable", pluginId: "data-hub", baseVersion: (await plugin()).version })).status).toBe(200);
    expect(await publish(await feed(release(20)))).toEqual({ refused: "plugin-off" });
    current = await connection();
    expect((await call({ action: "resume", pluginId: "data-hub", datasetKey: "electricity", baseVersion: current.version })).status).toBe(409);
    expect((await call({ action: "enable", pluginId: "data-hub", baseVersion: (await plugin()).version })).status).toBe(200);
    expect((await db.doc(`cmsDatasets/${datasetId}`).get()).data().approvedReleaseId).toBe(before);
    const rebound = `plugin-${randomUUID()}`;
    await db.doc(`cmsDatasets/${rebound}`).set({ title: "Second dataset", ownerUid: adminAccount.uid, ownerName: "Admin", version: 1,
      state: "approved", archived: false, approvedReleaseId: null, updatedBy: adminAccount.uid, updatedAt: new Date().toISOString() });
    current = await connection();
    expect((await call({ action: "connect", pluginId: "data-hub", datasetKey: "electricity", datasetId: rebound, baseVersion: current.version })).status).toBe(200);
    expect((await connection()).lastGoodDigest).toBeNull();
    expect(await publish(await feed(release(18.4)))).toEqual({ pendingApproval: true });
    const moved = await call({ action: "approve", pluginId: "data-hub", datasetKey: "electricity", baseVersion: (await connection()).version });
    expect(moved.body.publication).toMatchObject({ published: true });
    expect((await db.doc(`cmsDatasets/${rebound}`).get()).data().approvedReleaseId).toBe(moved.body.publication.releaseId);
    const status = await call({ action: "status", pluginId: "data-hub" });
    expect(status.body.connections).toHaveLength(1);
    expect(status.body.activeVersion.schemaDigests.electricity).toMatch(/^[a-f0-9]{64}$/);
  });
});
