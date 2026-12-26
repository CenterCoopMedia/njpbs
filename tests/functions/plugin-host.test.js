import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer } from "node:http";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import firebase from "../../functions/lib/firebase.js";
import plugins from "../../functions/plugins.js";
import pluginConnections from "../../functions/lib/plugin-connections.js";
import pluginIntake from "../../functions/lib/plugin-intake.js";
import pluginFeeds from "../../functions/plugin-feeds.js";
import pluginFeed from "../../functions/lib/plugin-feed.js";
import datasetRefresh from "../../functions/dataset-refresh.js";
import datasetDependencies from "../../functions/lib/dataset-dependencies.js";
import { withCmsEdge } from "../../functions/lib/cms-edge.js";
import { datasetRelease } from "../fixtures/dataset-release.js";
import templateSchema from "../fixtures/plugins/electricity-price.schema.json";
import templateFeed from "../fixtures/plugins/electricity-feed.json";

const { db, admin } = firebase;
const { connectionRef, publishConnectedRelease } = pluginConnections;
const REPOSITORY = "example-org/data-hub-plugin";
const COMMIT = "a".repeat(40);
const manifest = () => ({ manifestVersion: 1, id: "data-hub", name: "Data Hub", description: "Synthetic plugin", maintainers: ["example"],
  version: "1.0.0", hostApi: "2026-12", permissions: ["datasets:connect"], screens: [], embeds: [], secrets: [],
  datasets: [{ key: "electricity", title: "Electricity price", kind: "dataset-release", visibility: "public",
    schema: "schemas/electricity.json", feed: "feeds/electricity.json" }] });
const schema = { type: "object", properties: { value: { $ref: "#/$defs/number" } }, $defs: { number: { type: "number", maximum: 50 } } };
const RAW = `https://raw.githubusercontent.com/${REPOSITORY}`;
let files, servers = [], origin, nudgeOrigin, adminAccount, contributor, datasetId;
let clock = Date.UTC(2026, 10, 1);
const stamp = () => new Date(clock += 60_000).toISOString().replace(/\.\d{3}Z$/, "Z");
const signingKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
const otherKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
function githubToken(claims = {}, key = signingKey.privateKey) {
  const now = Math.floor(Date.now() / 1000);
  const part = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  const body = `${part({ alg: "RS256", kid: "synthetic", typ: "JWT" })}.${part({ iss: "https://token.actions.githubusercontent.com",
    aud: "boardwalk-plugin-nudge", repository: REPOSITORY, repository_id: "4242", ref: "refs/heads/main",
    workflow_ref: `${REPOSITORY}/.github/workflows/data.yml@refs/heads/main`, iat: now, exp: now + 300, ...claims })}`;
  return `${body}.${sign("RSA-SHA256", Buffer.from(body), key).toString("base64url")}`;
}

const unavailable = new Set();
function fakeGitHub(url) {
  if (unavailable.has(url)) return Promise.resolve(new Response("{}", { status: 503 }));
  const body = files[url];
  return Promise.resolve(body === undefined ? new Response("{}", { status: 404 })
    : new Response(Buffer.isBuffer(body) ? body : JSON.stringify(body), { status: 200 }));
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
  return { commit, generatedAt: stamp(), release, binding: { repositoryId: record.repositoryId, versionId: record.activeVersionId, schemaDigest: version.schemas.electricity.digest,
    configRevision: current.configRevision } };
}
const publish = async value => publishConnectedRelease({ firestore: db, pluginId: "data-hub", datasetKey: "electricity", feed: value, now: new Date().toISOString() });
const release = value => ({ ...datasetRelease(), value, points: [{ period: "2026-09-30", value }] });
const feedUrl = commit => `${RAW}/${commit}/feeds/electricity.json`;
function serveFeed(value) {
  const commit = randomUUID().replaceAll("-", "").padEnd(40, "0");
  files[`${RAW}/${commit}/feeds/electricity.json`] = { feedVersion: 1, plugin: "data-hub", dataset: "electricity", generatedAt: stamp(), data: value };
  return commit;
}
async function nudge(commit, token = githubToken(), body = { plugin: "data-hub", dataset: "electricity", commit }) {
  const response = await fetch(nudgeOrigin, { method: "POST", headers: { "Content-Type": "application/json", "x-njpbs-cms-edge": "synthetic-edge",
    Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
}
async function serve(inner) {
  const handler = withCmsEdge(inner, { readSecret: () => "synthetic-edge" });
  const server = createServer(async (req, res) => {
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
  servers.push(server);
  return `http://127.0.0.1:${server.address().port}`;
}
const refreshEvent = (jobId, before, after) => datasetRefresh.createDatasetRefreshHandler({ firestore: db, fetchImpl: fakeGitHub })({
  params: { jobId }, data: { before: { data: () => before }, after: { data: () => after } } });

beforeAll(async () => {
  if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST) throw new Error("Use Auth and Firestore emulators.");
  [adminAccount, contributor] = await Promise.all([account({ accessTier: "admin" }), account({ accessTier: "contributor" })]);
  origin = await serve(plugins.createPluginsHandler({ fetchImpl: fakeGitHub }));
  nudgeOrigin = await serve(pluginFeeds.createPluginNudgeHandler({ fetchImpl: fakeGitHub }));
  datasetId = `plugin-${randomUUID()}`;
  await db.doc(`cmsDatasets/${datasetId}`).set({ title: "Synthetic electricity", ownerUid: adminAccount.uid, ownerName: "Admin", version: 1,
    state: "approved", archived: false, approvedReleaseId: null, updatedBy: adminAccount.uid, updatedAt: new Date().toISOString() });
}, 20_000);
afterAll(async () => { await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve)))); });

describe("plugin host data path", () => {
  it("installs only for settings managers and refuses a remote $ref or a loose schema", async () => {
    files = { [`https://api.github.com/repos/${REPOSITORY}`]: { id: 4242, full_name: REPOSITORY, default_branch: "main" },
      "https://token.actions.githubusercontent.com/.well-known/jwks": { keys: [{ ...signingKey.publicKey.export({ format: "jwk" }), kid: "synthetic", alg: "RS256", use: "sig" }] },
      [`https://raw.githubusercontent.com/${REPOSITORY}/${COMMIT}/boardwalk-plugin.json`]: manifest(),
      [`https://raw.githubusercontent.com/${REPOSITORY}/${COMMIT}/schemas/electricity.json`]: { ...schema, $defs: { number: { $ref: "https://example.test/number.json" } } } };
    expect((await call({ action: "install", repository: REPOSITORY, commit: COMMIT, repositoryId: 4242, screenAudience: "admin", authorProvider: "claude", baseVersion: 0 }, contributor)).status).toBe(403);
    files[`https://raw.githubusercontent.com/${REPOSITORY}/${COMMIT}/boardwalk-plugin.json`] = { ...manifest(), hostApi: "2025-01" };
    expect((await call({ action: "install", repository: REPOSITORY, commit: COMMIT, repositoryId: 4242, screenAudience: "admin", authorProvider: "claude", baseVersion: 0 })).status).toBe(400);
    files[`https://raw.githubusercontent.com/${REPOSITORY}/${COMMIT}/boardwalk-plugin.json`] = manifest();
    const remote = await call({ action: "install", repository: REPOSITORY, commit: COMMIT, repositoryId: 4242, screenAudience: "admin", authorProvider: "claude", baseVersion: 0 });
    expect(remote.status).toBe(400);
    expect(remote.body.error).toMatch(/another file or host/);
    files[`https://raw.githubusercontent.com/${REPOSITORY}/${COMMIT}/schemas/electricity.json`] = { ...schema, maxLenght: 3 };
    const loose = await call({ action: "install", repository: REPOSITORY, commit: COMMIT, repositoryId: 4242, screenAudience: "admin", authorProvider: "claude", baseVersion: 0 });
    expect(loose.status).toBe(400);
    expect(loose.body.error).toMatch(/strict JSON Schema/);
    files[`https://raw.githubusercontent.com/${REPOSITORY}/${COMMIT}/schemas/electricity.json`] = schema;
    // Branding comes from the manifest at the pinned commit; the icon is a square PNG that Boardwalk re-encodes.
    const iconUrl = `https://raw.githubusercontent.com/${REPOSITORY}/${COMMIT}/assets/icon.png`;
    files[`https://raw.githubusercontent.com/${REPOSITORY}/${COMMIT}/boardwalk-plugin.json`] = { ...manifest(),
      summary: "Electricity prices, monthly.", publisher: "Example newsroom", features: ["Monthly prices"], icon: "assets/icon.png" };
    files[iconUrl] = await sharp({ create: { width: 200, height: 128, channels: 3, background: "#123456" } }).png().toBuffer();
    const notSquare = await call({ action: "install", repository: REPOSITORY, commit: COMMIT, repositoryId: 4242, screenAudience: "admin", authorProvider: "claude", baseVersion: 0 });
    expect(notSquare).toMatchObject({ status: 400, body: { error: "The icon must be square." } });
    files[iconUrl] = await sharp({ create: { width: 128, height: 128, channels: 3, background: "#123456" } }).png().toBuffer();
    // Preview reads and checks the same files as install, for settings managers only, and saves nothing.
    expect((await call({ action: "preview", repository: REPOSITORY, commit: COMMIT }, contributor)).status).toBe(403);
    const previewed = await call({ action: "preview", repository: REPOSITORY, commit: COMMIT });
    expect(previewed.status, previewed.body.error).toBe(200);
    expect(previewed.body.preview).toMatchObject({ pluginId: "data-hub", repository: REPOSITORY, repositoryId: 4242, commit: COMMIT, installed: false,
      manifest: { permissions: ["datasets:connect"], publisher: "Example newsroom" },
      manifestDigest: expect.stringMatching(/^[a-f0-9]{64}$/), schemaDigests: { electricity: expect.stringMatching(/^[a-f0-9]{64}$/) },
      icon: { contentType: "image/png", size: 128, digest: expect.stringMatching(/^[a-f0-9]{64}$/) } });
    expect((await db.doc("cmsPlugins/data-hub").get()).exists).toBe(false);
    expect((await db.doc(`cmsPluginVersions/data-hub-${COMMIT}`).get()).exists).toBe(false);
    // A preview refuses what install refuses.
    files[iconUrl] = await sharp({ create: { width: 200, height: 128, channels: 3, background: "#123456" } }).png().toBuffer();
    expect(await call({ action: "preview", repository: REPOSITORY, commit: COMMIT })).toMatchObject({ status: 400, body: { error: "The icon must be square." } });
    files[iconUrl] = await sharp({ create: { width: 128, height: 128, channels: 3, background: "#123456" } }).png().toBuffer();
    // Install records who sees the plugin's screens and who wrote its code, and needs a known value for each.
    expect((await call({ action: "install", repository: REPOSITORY, commit: COMMIT, repositoryId: 4242, screenAudience: "everyone", authorProvider: "claude", baseVersion: 0 })).status).toBe(400);
    expect((await call({ action: "install", repository: REPOSITORY, commit: COMMIT, repositoryId: 4242, screenAudience: "admin", authorProvider: "gemini", baseVersion: 0 })).status).toBe(400);
    expect((await call({ action: "install", repository: REPOSITORY, commit: COMMIT, repositoryId: 4242, screenAudience: "admin", baseVersion: 0 })).status).toBe(400);
    expect((await call({ action: "install", repository: REPOSITORY, commit: COMMIT, repositoryId: 4242, baseVersion: 0 })).status).toBe(400);
    const installed = await call({ action: "install", repository: REPOSITORY, commit: COMMIT, repositoryId: 4242, screenAudience: "admin", authorProvider: "claude", baseVersion: 0 });
    expect(installed.status, installed.body.error).toBe(200);
    // An installed plugin stays off until an admin turns it on: installing changes nothing live.
    expect(installed.body.plugin).toMatchObject({ id: "data-hub", repositoryId: 4242, defaultBranch: "main", enabled: false, version: 1,
      activeVersionId: `data-hub-${COMMIT}`, screenAudience: "admin", authorProvider: "claude" });
    expect((await call({ action: "preview", repository: REPOSITORY, commit: COMMIT })).body.preview.installed).toBe(true);
    const off = await call({ action: "connect", pluginId: "data-hub", datasetKey: "electricity", datasetId, baseVersion: 0 });
    expect(off.status).toBe(409);
    expect(off.body.error).toMatch(/Turn the plugin on/);
    expect((await call({ action: "enable", pluginId: "data-hub", baseVersion: 1 }, contributor)).status).toBe(403);
    const enabled = await call({ action: "enable", pluginId: "data-hub", baseVersion: 1 });
    expect(enabled.status, enabled.body.error).toBe(200);
    expect(enabled.body.plugin).toMatchObject({ enabled: true, version: 2 });
    const version = (await db.doc(`cmsPluginVersions/data-hub-${COMMIT}`).get()).data();
    expect(version.schemas.electricity.digest).toMatch(/^[a-f0-9]{64}$/);
    expect(version.manifest).toMatchObject({ publisher: "Example newsroom", icon: "assets/icon.png" });
    expect((await call({ action: "icon", pluginId: "data-hub" }, contributor)).status).toBe(403);
    const icon = await call({ action: "icon", pluginId: "data-hub" });
    expect(icon.body.icon).toMatchObject({ contentType: "image/png", size: 128, digest: version.iconDigest });
    expect((await sharp(Buffer.from(icon.body.icon.data, "base64")).metadata()).width).toBe(128);
    const audit = await db.collection("admin_logs").where("target", "==", "cmsPlugins/data-hub").where("action", "==", "plugin.install").get();
    expect(audit.size).toBe(1);
  });

  it("holds the first feed for one approval, then publishes later feeds with no staff call", async () => {
    expect((await call({ action: "connect", pluginId: "data-hub", datasetKey: "electricity", datasetId, baseVersion: 0 }, contributor)).status).toBe(403);
    // The plugin's own version (1) is not the base version of a dataset that has no connection.
    const unconnected = await call({ action: "connect", pluginId: "data-hub", datasetKey: "electricity", datasetId, baseVersion: 1 });
    expect(unconnected.status).toBe(409);
    expect(unconnected.body.error).toBe("This dataset has no connection yet, so its version is 0, not 1. Reload it before continuing.");
    const mismatched = `plugin-${randomUUID()}`;
    const approvedReleaseId = randomUUID();
    const datasetRef = db.doc(`cmsDatasets/${mismatched}`);
    const releaseRef = datasetRef.collection("releases").doc(approvedReleaseId);
    const approvedRelease = release(65);
    const approvedDigest = datasetDependencies.digest(approvedRelease);
    await datasetRef.set({ archived: false, approvedReleaseId, state: "draft", workingRelease: release(15) });
    await releaseRef.set({ approvedRevision: 1, approvedDigest });
    await releaseRef.collection("revisions").doc("1").set({
      datasetId: mismatched, releaseId: approvedReleaseId, revision: 1, digest: approvedDigest, release: approvedRelease,
    });
    const incompatible = await call({ action: "connect", pluginId: "data-hub", datasetKey: "electricity", datasetId: mismatched, baseVersion: 0 });
    expect(incompatible).toMatchObject({ status: 409, body: { error: "This dataset does not match the data this plugin sends. Fields to check: Value. Correct the dataset, or choose a different one." } });
    expect(await connection()).toBeUndefined();

    const connected = await call({ action: "connect", pluginId: "data-hub", datasetKey: "electricity", datasetId, baseVersion: 0 });
    expect(connected.status, connected.body.error).toBe(200);
    expect(connected.body.connection).toMatchObject({ configRevision: 1, authorizedConfigRevision: null, paused: false });
    const stale = await call({ action: "connect", pluginId: "data-hub", datasetKey: "electricity", datasetId, baseVersion: 0 });
    expect(stale.status).toBe(409);
    expect(stale.body.error).toBe("This connection is at version 1, not 0. Reload it before continuing.");
    expect(await publish(await feed(release(17.1)))).toEqual({ pendingApproval: true });
    const waiting = (await call({ action: "status", pluginId: "data-hub" })).body.connections[0];
    expect(waiting).toMatchObject({ pendingGeneratedAt: expect.any(String), pendingPointCount: 1,
      pendingRelease: { value: 17.1, points: [{ period: "2026-09-30", value: 17.1 }] }, currentRelease: null });
    // The list stays small: only one plugin's own status carries the numbers.
    const listed = (await call({ action: "list", cursor: null })).body.plugins.find(({ plugin }) => plugin.id === "data-hub").connections[0];
    expect(listed).not.toHaveProperty("pendingRelease");
    expect((await db.doc(`cmsDatasets/${datasetId}`).get()).data().approvedReleaseId).toBeNull();
    // Approval saves nothing while a staff draft is open on the bound dataset.
    await db.doc(`cmsDatasets/${datasetId}`).update({ state: "draft" });
    // Approval names the feed the publisher saw; any other digest is refused.
    expect(await call({ action: "approve", pluginId: "data-hub", datasetKey: "electricity", pendingDigest: "0".repeat(64), baseVersion: 1 }))
      .toMatchObject({ status: 409, body: { error: "The feed changed since you looked. Review it again." } });
    const refused = await call({ action: "approve", pluginId: "data-hub", datasetKey: "electricity", pendingDigest: (await connection()).pendingDigest, baseVersion: 1 });
    expect(refused.status).toBe(409);
    expect((await connection()).authorizedConfigRevision).toBeNull();
    await db.doc(`cmsDatasets/${datasetId}`).update({ state: "approved" });
    const approved = await call({ action: "approve", pluginId: "data-hub", datasetKey: "electricity", pendingDigest: (await connection()).pendingDigest, baseVersion: 1 });
    expect(approved.status, approved.body.error).toBe(200);
    expect(approved.body.publication).toMatchObject({ published: true });
    const first = approved.body.publication.releaseId;
    let dataset = (await db.doc(`cmsDatasets/${datasetId}`).get()).data();
    expect(dataset).toMatchObject({ state: "approved", approvedReleaseId: first, refreshJobId: approved.body.publication.refreshJobId, updatedBy: "system:plugin:data-hub" });
    expect(dataset).not.toHaveProperty("refreshStatus");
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
    // A feed that failed a dataset rule clears its own failure when it passes after staff repair the dataset.
    const repaired = await feed(release(18.4));
    await pluginConnections.recordFeedFailure({ firestore: db, ref: connectionRef(db, "data-hub", "electricity"), now: new Date().toISOString(),
      reason: "Repair the dataset uses.", commit: repaired.commit, basis: await connection(), generatedAt: repaired.generatedAt });
    expect((await connection()).feedFailure).toMatchObject({ reason: "Repair the dataset uses.", after: repaired.generatedAt });
    expect(await publish(repaired)).toEqual({ unchanged: true });
    expect(await connection()).toMatchObject({ lastHoldReason: null, feedFailure: null });
    // Feed times order at full precision, with Z and +00:00 alike.
    const last = (await connection()).lastGoodGeneratedAt.slice(0, 19);
    expect(await publish({ ...await feed(release(18.4)), generatedAt: `${last}.000000001+00:00` })).toEqual({ unchanged: true });
    expect(await publish({ ...await feed(release(18.4)), generatedAt: `${last}.000000001Z` })).toEqual({ stale: true });
  });

  it("holds every feed for a decision when staff ask for it, and does not offer a declined feed again", async () => {
    const at = { pluginId: "data-hub", datasetKey: "electricity" };
    const base = async () => ({ ...at, baseVersion: (await connection()).version });
    const live = async () => (await db.doc(`cmsDatasets/${datasetId}`).get()).data().approvedReleaseId;
    const before = await live();
    expect((await call({ action: "reviewFeeds", ...await base(), reviewFeeds: true }, contributor)).status).toBe(403);
    expect((await call({ action: "reviewFeeds", ...await base(), reviewFeeds: "yes" })).status).toBe(400);
    const on = await call({ action: "reviewFeeds", ...await base(), reviewFeeds: true });
    // The authorization stays, because public plugin charts read it.
    expect(on.body.connection, on.body.error).toMatchObject({ reviewFeeds: true, authorizedConfigRevision: 1, configRevision: 1 });
    // The same numbers in a newer feed need no decision.
    expect(await publish(await feed(release(18.4)))).toEqual({ unchanged: true });

    const wrong = await feed(release(44));
    expect(await publish(wrong)).toEqual({ pendingApproval: true });
    expect(await live()).toBe(before);
    expect(await call({ action: "reviewFeeds", ...await base(), reviewFeeds: false }))
      .toMatchObject({ status: 409, body: { error: "Approve or decline the waiting feed first." } });
    const { pendingDigest } = await connection();
    const decline = { action: "decline", ...await base(), pendingDigest, reason: " The table shows a sum. " };
    expect((await call(decline, contributor)).status).toBe(403);
    expect((await call({ ...decline, reason: "  " })).status).toBe(400);
    expect((await call({ ...decline, pendingDigest: "0".repeat(64) })).status).toBe(409);
    // Two clicks at once record one decision.
    expect((await Promise.all([call(decline), call(decline)])).map(({ status }) => status).sort()).toEqual([200, 409]);
    expect((await call({ action: "status", pluginId: "data-hub" })).body.connections[0]).toMatchObject({ pendingCommit: null,
      declined: { reason: "The table shows a sum.", byName: expect.any(String), at: expect.any(String) } });
    const log = await db.collection("admin_logs").where("action", "==", "plugin.connection.decline").get();
    expect(log.docs.map(row => row.data().after)).toEqual([expect.objectContaining({ commit: wrong.commit, reason: "The table shows a sum." })]);
    expect(await publish(wrong)).toEqual({ stale: true });
    expect(await live()).toBe(before);
    // A slow check of the declined feed cannot report a failure that no decision could clear.
    await pluginConnections.recordFeedFailure({ firestore: db, ref: connectionRef(db, "data-hub", "electricity"), now: new Date().toISOString(),
      reason: "Late.", commit: wrong.commit, basis: await connection(), generatedAt: wrong.generatedAt });
    expect((await connection()).feedFailure).toBeNull();

    // A later feed waits again, and its approval publishes only that feed.
    const { period, geography, adjustment, source, reuse: { evidence, ...reuse } } = release(19);
    const measure = { ...release(19), marginOfError: 0.4, breakdowns: [{ title: "County", rows: [{ label: "Essex", value: 49.4, marginOfError: 0.2 }] }],
      comparators: [{ label: "United States", unit: "percent", value: 21, marginOfError: 0.1, period, geography, adjustment, source, comparisonNote: "" }] };
    expect(await publish(await feed({ ...measure, nextReviewOn: "2030-01-01" }))).toEqual({ pendingApproval: true });
    // The publisher gets every field that the approval publishes, and neither the permission evidence nor the review date.
    expect(evidence).toBeTruthy();
    const compared = (await call({ action: "status", pluginId: "data-hub" })).body.connections[0];
    expect(compared.pendingRelease).toEqual({ ...measure, reuse });
    expect(compared.currentRelease).toEqual({ ...release(18.4), reuse });
    const approved = await call({ action: "approve", ...await base(), pendingDigest: (await connection()).pendingDigest });
    expect(approved.body.publication, approved.body.error).toMatchObject({ published: true });
    expect(await publish(await feed(release(18.4)))).toEqual({ pendingApproval: true });
    const last = await call({ action: "approve", ...await base(), pendingDigest: (await connection()).pendingDigest });
    expect(last.body.publication, last.body.error).toMatchObject({ published: true });
    const off = await call({ action: "reviewFeeds", ...await base(), reviewFeeds: false });
    expect(off.body.connection).toMatchObject({ reviewFeeds: false });
  });

  it("refuses or holds each unsafe feed and keeps the last good release", async () => {
    const before = (await db.doc(`cmsDatasets/${datasetId}`).get()).data().approvedReleaseId;
    expect(await publish({ ...await feed(release(19)), binding: { ...(await feed(release(19))).binding, schemaDigest: "0".repeat(64) } })).toEqual({ revalidate: true });
    expect(await publish(await feed({ ...release(19), changeKind: "correction" }))).toEqual({ held: "A correction needs staff review in Boardwalk." });
    const incomplete = release(19);
    delete incomplete.source;
    expect((await publish(await feed(incomplete))).held).toBeTruthy();
    expect((await connection()).feedFailure.reason).toBeTruthy();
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
    // A newer installed version that drops datasets:connect publishes nothing through the old connection.
    const active = (await plugin()).activeVersionId;
    const pinned = (await db.doc(`cmsPluginVersions/${active}`).get()).data();
    await db.doc("cmsPluginVersions/data-hub-newer").set({ ...pinned, manifest: { ...pinned.manifest, version: "1.1.0", permissions: [] } });
    await db.doc("cmsPlugins/data-hub").update({ activeVersionId: "data-hub-newer" });
    expect(await publish(await feed(release(20)))).toEqual({ held: "The active plugin version does not ask for automatic data updates." });
    // A version that removes the dataset key still lets staff pause its connection, which frees its slot.
    await db.doc("cmsPluginVersions/data-hub-newer").update({ "manifest.datasets": [] });
    const orphan = await call({ action: "pause", pluginId: "data-hub", datasetKey: "electricity", baseVersion: (await connection()).version });
    expect(orphan.status, orphan.body.error).toBe(200);
    expect((await connection()).paused).toBe(true);
    await db.doc("cmsPlugins/data-hub").update({ activeVersionId: active });
    expect((await call({ action: "resume", pluginId: "data-hub", datasetKey: "electricity", baseVersion: (await connection()).version })).status).toBe(200);
    expect((await db.doc(`cmsDatasets/${datasetId}`).get()).data().approvedReleaseId).toBe(before);
    const rebound = `plugin-${randomUUID()}`;
    await db.doc(`cmsDatasets/${rebound}`).set({ title: "Second dataset", ownerUid: adminAccount.uid, ownerName: "Admin", version: 1,
      state: "approved", archived: false, approvedReleaseId: null, updatedBy: adminAccount.uid, updatedAt: new Date().toISOString() });
    current = await connection();
    expect((await call({ action: "connect", pluginId: "data-hub", datasetKey: "electricity", datasetId: rebound, baseVersion: current.version })).status).toBe(200);
    expect((await connection()).lastGoodDigest).toBeNull();
    // A first feed that the dataset rules refuse at publication never becomes ready for approval.
    const brokenUse = db.doc(`cmsDatasetUses/plugin-${randomUUID()}`);
    await brokenUse.set({ datasetId: rebound, collection: "cmsMedia", documentId: "x", blockId: "y", releasePolicy: "pinned" });
    expect(await publish(await feed(release(18.4)))).toEqual({ held: "A dataset use needs repair before approval." });
    expect((await connection()).pendingData).toBeNull();
    await brokenUse.delete();
    expect(await publish(await feed(release(18.4)))).toEqual({ pendingApproval: true });
    expect((await db.doc(`cmsDatasets/${rebound}`).get()).data().approvedReleaseId).toBeNull();
    // A dataset use that breaks after the feed became pending refuses the approval: nothing is authorized.
    await brokenUse.set({ datasetId: rebound, collection: "cmsMedia", documentId: "x", blockId: "y", releasePolicy: "pinned" });
    const refused = await call({ action: "approve", pluginId: "data-hub", datasetKey: "electricity", pendingDigest: (await connection()).pendingDigest, baseVersion: (await connection()).version });
    expect(refused).toMatchObject({ status: 409, body: { error: "A dataset use needs repair before approval." } });
    expect((await connection()).authorizedConfigRevision).not.toBe((await connection()).configRevision);
    await brokenUse.delete();
    const moved = await call({ action: "approve", pluginId: "data-hub", datasetKey: "electricity", pendingDigest: (await connection()).pendingDigest, baseVersion: (await connection()).version });
    expect(moved.body.publication).toMatchObject({ published: true });
    expect((await db.doc(`cmsDatasets/${rebound}`).get()).data().approvedReleaseId).toBe(moved.body.publication.releaseId);
    const status = await call({ action: "status", pluginId: "data-hub" });
    expect(status.body.connections).toHaveLength(1);
    expect(status.body.activity).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: "Feed published", at: expect.any(String) }),
      expect.objectContaining({ label: "Feed approved", at: expect.any(String) }),
    ]));
    expect(status.body.activity.every(event => Object.keys(event).sort().join(",") === "at,id,label")).toBe(true);
    expect(status.body.activeVersion.schemaDigests.electricity).toMatch(/^[a-f0-9]{64}$/);
    // The plugin page lists every install with what status returns for it, holdKind included.
    expect((await call({ action: "list", cursor: null }, contributor)).status).toBe(403);
    const listed = await call({ action: "list", cursor: null });
    expect(listed.status, listed.body.error).toBe(200);
    expect(listed.body.plugins.map(item => item.plugin.id)).toEqual(["data-hub"]);
    expect(listed.body.nextCursor).toBeNull();
    expect(listed.body.plugins[0].activeVersion.iconDigest).toMatch(/^[a-f0-9]{64}$/);
    expect((await call({ action: "list", cursor: "data-hub" })).body).toMatchObject({ plugins: [], nextCursor: null });
    const { activity, previousVersion, ...summary } = status.body;
    expect(previousVersion).toBeNull();
    expect({ success: true, ...listed.body.plugins[0] }).toEqual(summary);
    expect(activity).toHaveLength(6);
    // This version was installed from GitHub and never went through the host build.
    expect(summary.activeVersion.built).toBe(false);
    expect(listed.body.plugins[0].connections[0]).toHaveProperty("holdKind");
  });
});

describe("plugin recent activity", () => {
  it("lists the newest shown events when more than a page of newer unshown actions follows them", async () => {
    const log = (action, at) => db.collection("admin_logs").add({ action, target: "cmsPlugins/data-hub", at });
    const shown = [["plugin.install", "Installed"], ["plugin.enable", "Turned on"], ["plugin.disable", "Turned off"],
      ["plugin.enable", "Turned on"], ["plugin.disable", "Turned off"], ["plugin.enable", "Turned on"]]
      .map(([action, label], index) => ({ action, label, at: `2098-01-01T00:00:0${index}Z` }));
    const rows = await Promise.all([
      ...shown.map(event => log(event.action, event.at)),
      ...Array.from({ length: 25 }, (_, index) => log("plugin.version.build.request", `2099-01-01T00:00:${String(index).padStart(2, "0")}Z`)),
    ]);
    const { activity } = (await call({ action: "status", pluginId: "data-hub" })).body;
    expect(activity.map(({ label, at }) => ({ label, at }))).toEqual(shown.reverse().map(({ label, at }) => ({ label, at })));
    await Promise.all(rows.map(row => row.delete()));
  });
});

describe("plugin feed ingress", () => {
  it("takes nudges with a verified GitHub token, retries a held feed after its refresh and recovers by sweep", async () => {
    const bound = (await connection()).config.datasetId;
    const dataset = async () => (await db.doc(`cmsDatasets/${bound}`).get()).data();
    const publications = async () => (await db.collection("admin_logs").where("target", "==", `cmsDatasets/${bound}`)
      .where("action", "==", "plugin.data.publish").get()).size;
    const valid = serveFeed(release(21));
    expect((await nudge(valid, githubToken({ repository: "example-org/other-plugin" }))).status).toBe(403);
    expect((await nudge(valid, githubToken({ ref: "refs/heads/feature" }))).status).toBe(403);
    expect((await nudge(valid, githubToken({}, otherKey.privateKey)))).toMatchObject({ status: 401 });
    expect((await nudge(valid, githubToken(), { plugin: "data-hub", dataset: "electricity", commit: "short" })).status).toBe(400);
    const schemaFailure = serveFeed(release(60));
    expect(await nudge(schemaFailure)).toEqual({ status: 202, body: { accepted: true } });
    expect((await connection()).feedFailure.reason).toMatch(/^data\/value: must be <= 50/);

    // Two nudges while a refresh runs: the newer feed waits, and the refresh completion publishes it.
    const running = (await dataset()).refreshJobId;
    await db.doc(`cmsDatasetRefreshJobs/${running}`).update({ status: "pending" });
    const published = await publications();
    expect((await nudge(valid)).status).toBe(202);
    const newer = serveFeed(release(22));
    expect((await nudge(newer)).status).toBe(202);
    expect((await connection()).pendingData.commit).toBe(newer);
    // Still newer feeds fail validation, the last with no readable time. The older pending feed publishes
    // after the refresh, and a repeat check of it during the refresh does not hide the failure.
    expect((await nudge(serveFeed(release(61)))).status).toBe(202);
    const untimed = serveFeed(release(22.5));
    files[feedUrl(untimed)].generatedAt = "not a time";
    expect((await nudge(untimed)).status).toBe(202);
    const watermark = (await connection()).feedFailure.after;
    expect(watermark > (await connection()).pendingData.generatedAt).toBe(true);
    expect(await pluginFeed.checkPluginFeed({ firestore: db, fetchImpl: fakeGitHub, pluginId: "data-hub", datasetKey: "electricity",
      commit: newer, now: new Date().toISOString() })).toEqual({ held: "The last dataset refresh has not finished." });
    expect((await connection()).feedFailure.commit).toBe(untimed);
    expect(await publications()).toBe(published);
    await db.doc(`cmsDatasetRefreshJobs/${running}`).update({ status: "success" });
    await refreshEvent(running, { status: "pending", datasetId: bound }, { status: "success", datasetId: bound });
    expect(await publications()).toBe(published + 1);
    expect((await dataset()).workingRelease.value).toBe(22);
    expect(await connection()).toMatchObject({ pendingData: null, lastHoldReason: null, feedFailure: { commit: untimed, after: watermark } });
    // An older failure does not replace the newer one; a failure from the future counts as untimed.
    const ref = connectionRef(db, "data-hub", "electricity");
    const fail = async (reason, generatedAt, basis, commit = "c".repeat(40)) => pluginConnections.recordFeedFailure({ firestore: db, ref,
      now: new Date().toISOString(), reason, commit, basis: basis ?? await connection(), generatedAt });
    const stored = await connection();
    await fail("older", "2026-01-01T00:00:00Z");
    expect((await connection()).feedFailure).toMatchObject({ commit: untimed, after: watermark });
    await fail("future", "2099-01-01T00:00:00Z");
    expect((await connection()).feedFailure).toMatchObject({ reason: "future", after: watermark });
    // An untimed failure from a check that began before another check stored a result cannot be ordered, so it is dropped.
    await fail("unordered", null, stored);
    expect((await connection()).feedFailure.reason).toBe("future");

    // A failed refresh keeps the pending feed; the staff retry that succeeds publishes it.
    const failing = (await dataset()).refreshJobId;
    await db.doc(`cmsDatasetRefreshJobs/${failing}`).update({ status: "partial" });
    const held = serveFeed(release(23));
    expect((await nudge(held)).status).toBe(202);
    await refreshEvent(failing, { status: "pending", datasetId: bound, retryNonce: 0 }, { status: "partial", datasetId: bound, retryNonce: 0 });
    expect((await connection()).pendingData.commit).toBe(held);
    await db.doc(`cmsDatasetRefreshJobs/${failing}`).update({ status: "success" });
    await refreshEvent(failing, { status: "partial", datasetId: bound }, { status: "success", datasetId: bound });
    expect((await dataset()).workingRelease.value).toBe(23);
    expect((await connection()).feedFailure).toBeNull();
    // A recheck of the published feed against newer rules records its failure; the same failure from a
    // check that began before another check stored a result is dropped. Another commit at that time is recorded.
    const beforeRecheck = await connection();
    await fail("recheck", beforeRecheck.lastGoodGeneratedAt, undefined, held);
    expect((await connection()).feedFailure.reason).toBe("recheck");
    await fail("overlap", beforeRecheck.lastGoodGeneratedAt, beforeRecheck, held);
    expect((await connection()).feedFailure.reason).toBe("recheck");
    await fail("other commit", beforeRecheck.lastGoodGeneratedAt, beforeRecheck);
    expect((await connection()).feedFailure.reason).toBe("other commit");
    // An older feed sent late changes nothing.
    expect(await pluginFeed.checkPluginFeed({ firestore: db, fetchImpl: fakeGitHub, pluginId: "data-hub", datasetKey: "electricity",
      commit: valid, now: new Date().toISOString() })).toEqual({ stale: true });

    let current = await connection();
    expect((await call({ action: "pause", pluginId: "data-hub", datasetKey: "electricity", baseVersion: current.version })).status).toBe(200);
    expect(await nudge(serveFeed(release(24)))).toMatchObject({ status: 409, body: { reason: "paused" } });
    current = await connection();
    expect((await call({ action: "resume", pluginId: "data-hub", datasetKey: "electricity", baseVersion: current.version })).status).toBe(200);
    await connectionRef(db, "data-hub", "electricity").update({ nudgedAt: Array.from({ length: 12 }, () => new Date().toISOString()) });
    expect((await nudge(serveFeed(release(24)))).status).toBe(429);

    // A repository without the data branch says so on the connection. A failed read of the branch does not.
    const branch = `https://api.github.com/repos/${REPOSITORY}/branches/boardwalk-data`;
    unavailable.add(branch);
    await pluginFeed.sweepPluginFeeds({ firestore: db, fetchImpl: fakeGitHub });
    expect((await connection()).lastHoldReason ?? "").not.toContain("boardwalk-data");
    unavailable.delete(branch);
    await pluginFeed.sweepPluginFeeds({ firestore: db, fetchImpl: fakeGitHub });
    expect(await connection()).toMatchObject({ holdKind: "source",
      lastHoldReason: "Boardwalk cannot find the boardwalk-data branch in the plugin repository, so it has no feed to read." });

    // The sweep reads the data branch head and publishes the feed a missed nudge left behind.
    const missed = serveFeed(release(25));
    files[`https://api.github.com/repos/${REPOSITORY}/branches/boardwalk-data`] = { commit: { sha: missed } };
    await db.doc(`cmsDatasetRefreshJobs/${(await dataset()).refreshJobId}`).update({ status: "success" });
    await pluginFeed.sweepPluginFeeds({ firestore: db, fetchImpl: fakeGitHub });
    expect((await dataset()).workingRelease.value).toBe(25);
    expect((await connection()).lastHoldReason).toBeNull();
    // The branch disappears and returns with the feed that is already public: the hold ends without a new feed.
    const branchHead = files[branch];
    delete files[branch];
    await pluginFeed.sweepPluginFeeds({ firestore: db, fetchImpl: fakeGitHub });
    expect((await connection()).holdKind).toBe("source");
    files[branch] = branchHead;
    await pluginFeed.sweepPluginFeeds({ firestore: db, fetchImpl: fakeGitHub });
    expect(await connection()).toMatchObject({ holdKind: null, lastHoldReason: null, lastGoodCommit: missed });
  });

  it("retries a GitHub read failure, pages every connection, restarts feed order on reconnect and keeps newer state", async () => {
    const bound = (await connection()).config.datasetId;
    const dataset = async () => (await db.doc(`cmsDatasets/${bound}`).get()).data();
    let current;
    // A GitHub failure during the refresh retry fails the event, so the trigger retries it. Paused
    // connections on the same dataset fill the first page, so the retry must read past it.
    const fillers = db.batch();
    for (let index = 0; index < 100; index += 1) {
      fillers.set(db.doc(`cmsPluginConnections/0-filler-${index}`), { pluginId: "filler", datasetKey: "x", config: { datasetId: bound }, paused: true });
    }
    await fillers.commit();
    await connectionRef(db, "data-hub", "electricity").update({ nudgedAt: [] });
    const busy = (await dataset()).refreshJobId;
    await db.doc(`cmsDatasetRefreshJobs/${busy}`).update({ status: "pending" });
    const later = serveFeed(release(26));
    expect((await nudge(later)).status).toBe(202);
    const unread = serveFeed(release(27));
    unavailable.add(feedUrl(unread));
    expect((await nudge(unread)).status).toBe(503);
    unavailable.add(feedUrl(later));
    await db.doc(`cmsDatasetRefreshJobs/${busy}`).update({ status: "success" });
    await expect(refreshEvent(busy, { status: "pending", datasetId: bound }, { status: "success", datasetId: bound })).rejects.toThrow(/another attempt/);
    expect((await connection()).pendingData.commit).toBe(later);
    unavailable.delete(feedUrl(later));
    await refreshEvent(busy, { status: "pending", datasetId: bound }, { status: "success", datasetId: bound });
    expect((await dataset()).workingRelease.value).toBe(26);

    // A reconnect starts feed order again: the current head waits for the new approval.
    await db.doc(`cmsDatasetRefreshJobs/${(await dataset()).refreshJobId}`).update({ status: "success" });
    files[`https://api.github.com/repos/${REPOSITORY}/branches/boardwalk-data`] = { commit: { sha: later } };
    current = await connection();
    expect((await call({ action: "connect", pluginId: "data-hub", datasetKey: "electricity", datasetId: bound, baseVersion: current.version })).status).toBe(200);
    // The repeated feed still meets the dataset checks before it can wait for approval.
    await db.doc(`cmsDatasets/${bound}`).update({ state: "draft" });
    await pluginFeed.sweepPluginFeeds({ firestore: db, fetchImpl: fakeGitHub });
    expect((await connection()).pendingData).toBeNull();
    await db.doc(`cmsDatasets/${bound}`).update({ state: "approved" });
    await pluginFeed.sweepPluginFeeds({ firestore: db, fetchImpl: fakeGitHub });
    expect((await connection()).pendingData.commit).toBe(later);
    expect((await db.doc("system/pluginFeedSweep").get()).data().after).toBe(connectionRef(db, "data-hub", "electricity").id);

    // A check that started before a repeat check of the same feed was stored cannot leave its hold on it.
    const basis = await connection();
    expect(await pluginFeed.checkPluginFeed({ firestore: db, fetchImpl: fakeGitHub, pluginId: "data-hub", datasetKey: "electricity",
      commit: later, now: new Date().toISOString() })).toEqual({ pendingApproval: true });
    current = await connection();
    expect(current.pendingData).toEqual(basis.pendingData);
    const ref = connectionRef(db, "data-hub", "electricity");
    await pluginConnections.recordHold({ firestore: db, ref, now: new Date().toISOString(), reason: "older", basis, kind: "source" });
    expect((await connection()).lastHoldReason).toBeNull();
    await pluginConnections.recordHold({ firestore: db, ref, now: new Date().toISOString(), reason: "current", basis: current, kind: "source" });
    expect((await connection()).lastHoldReason).toBe("current");

    // A feed that fails validation keeps a dataset hold; it clears a read hold, so staff can approve the pending feed.
    const check = commit => pluginFeed.checkPluginFeed({ firestore: db, fetchImpl: fakeGitHub, pluginId: "data-hub", datasetKey: "electricity",
      commit, now: new Date().toISOString() });
    await db.doc(`cmsDatasets/${bound}`).update({ state: "draft" });
    expect(await check(later)).toEqual({ held: "Staff have a draft or review open on this dataset." });
    expect((await check(serveFeed(release(70)))).held).toMatch(/^data\/value/);
    expect(await connection()).toMatchObject({ lastHoldReason: "Staff have a draft or review open on this dataset.", holdKind: "dataset" });
    await db.doc(`cmsDatasets/${bound}`).update({ state: "approved" });
    expect(await check(later)).toEqual({ pendingApproval: true });
    await pluginConnections.recordHold({ firestore: db, ref, now: new Date().toISOString(), reason: "The feed could not be read at this commit.",
      basis: await connection(), kind: "source" });
    const invalid = serveFeed(release(71));
    expect((await check(invalid)).held).toMatch(/^data\/value/);
    expect(await connection()).toMatchObject({ lastHoldReason: null, holdKind: null, feedFailure: { commit: invalid } });
    const approved = await call({ action: "approve", pluginId: "data-hub", datasetKey: "electricity", pendingDigest: (await connection()).pendingDigest, baseVersion: (await connection()).version });
    expect(approved.status, approved.body.error).toBe(200);

    // A refresh hold that a read hold replaced still retries: the pending feed publishes when the refresh succeeds.
    const refreshing = (await dataset()).refreshJobId;
    await db.doc(`cmsDatasetRefreshJobs/${refreshing}`).update({ status: "pending" });
    const waiting = serveFeed(release(28));
    expect(await check(waiting)).toEqual({ held: "The last dataset refresh has not finished." });
    await pluginConnections.recordHold({ firestore: db, ref, now: new Date().toISOString(), reason: "The feed could not be read at this commit.",
      basis: await connection(), kind: "source" });
    expect((await check(serveFeed(release(72)))).held).toMatch(/^data\/value/);
    expect(await connection()).toMatchObject({ lastHoldReason: null, pendingData: { commit: waiting } });
    await db.doc(`cmsDatasetRefreshJobs/${refreshing}`).update({ status: "success" });
    await refreshEvent(refreshing, { status: "pending", datasetId: bound }, { status: "success", datasetId: bound });
    expect((await dataset()).workingRelease.value).toBe(28);
  });
});

// After the data path: the Data Hub install above is the plugin these requests name.
describe("plugin requests", () => {
  it("keeps one Ask an admin row per person and plugin, read and cleared by admins only", async () => {
    const [viewer, publisher] = await Promise.all([account({ accessTier: "viewer" }), account({ accessTier: "publisher", displayName: "Pat Publisher" })]);
    expect((await call({ action: "request", subject: null, note: "A tide plugin, please." }, viewer)).status).toBe(403);
    expect((await call({ action: "request", subject: null, note: "   " }, publisher)).status).toBe(400);
    expect((await call({ action: "request", subject: null, note: "x".repeat(501) }, publisher)).status).toBe(400);
    expect((await call({ action: "request", subject: "not-installed", note: "Turn it on." }, publisher)).status).toBe(404);
    const first = await call({ action: "request", subject: "data-hub", note: "Turn it on, please." }, publisher);
    expect(first.status, first.body.error).toBe(200);
    expect(first.body.request).toMatchObject({ id: `data-hub:${publisher.uid}`, subject: "data-hub", pluginName: "Data Hub", requestedByName: "Pat Publisher" });
    // A second request about the same plugin replaces the first.
    expect((await call({ action: "request", subject: "data-hub", note: "  We need the rates feed.  " }, publisher)).status).toBe(200);
    expect((await call({ action: "request", subject: null, note: "A tide gauge plugin." }, publisher)).status).toBe(200);
    expect((await call({ action: "requests" }, publisher)).status).toBe(403);
    const listed = await call({ action: "requests" });
    const mine = listed.body.requests.filter(row => row.id.endsWith(`:${publisher.uid}`));
    expect(mine.map(row => [row.subject, row.note])).toEqual([[null, "A tide gauge plugin."], ["data-hub", "We need the rates feed."]]);
    expect(listed.body.requests[0]).not.toHaveProperty("requestedBy");
    const shown = mine.find(row => row.subject === "data-hub");
    const clear = (requestedAt, actor) => call({ action: "dismissRequest", requestId: `data-hub:${publisher.uid}`, requestedAt }, actor);
    expect((await clear(shown.requestedAt, publisher)).status).toBe(403);
    // A request replaced after the admin read the list is not removed by clearing the one they saw.
    expect((await clear(first.body.request.requestedAt)).status).toBe(409);
    expect((await clear(shown.requestedAt)).status).toBe(200);
    expect((await clear(shown.requestedAt)).status).toBe(404);
    expect((await call({ action: "requests" })).body.requests.filter(row => row.id.endsWith(`:${publisher.uid}`))).toHaveLength(1);
    const audit = await db.collection("admin_logs").where("target", "==", `cmsPluginRequests/data-hub:${publisher.uid}`).get();
    expect(audit.docs.map(row => row.data().action).sort()).toEqual(["plugin.request", "plugin.request", "plugin.request.dismiss"]);
  });

  it("returns open requests newest first in one read and says when the cap hides older ones", async () => {
    // Older than the rows above, so these fill the end of the list.
    await Promise.all(Array.from({ length: 200 }, (_, i) => db.doc(`cmsPluginRequests/+new:capped-${String(i).padStart(3, "0")}`).set({
      schemaVersion: 1, id: `+new:capped-${String(i).padStart(3, "0")}`, subject: null, pluginName: null, note: `Request ${i}`,
      requestedBy: `capped-${i}`, requestedByName: null, requestedAt: new Date(Date.UTC(2020, 0, 1, 0, 0, i)).toISOString() })));
    const listed = await call({ action: "requests" });
    expect(listed.status, listed.body.error).toBe(200);
    expect(listed.body.requests).toHaveLength(200);
    expect(listed.body.more).toBe(true);
    expect(listed.body.requests.map(row => row.requestedAt)).toEqual([...listed.body.requests.map(row => row.requestedAt)].sort().reverse());
    // The newest rows come first; the oldest seeded row is the one left out.
    expect(listed.body.requests.some(row => row.id === "+new:capped-000")).toBe(false);
    expect((await call({ action: "requests", after: null })).status).toBe(400);
  });
});

describe("install approval", () => {
  it("refuses an install when the repository at that name changed since the preview", async () => {
    // The admin approved the repository with id 4242; one replaced at the same name is refused before any check of the install.
    files[`https://api.github.com/repos/${REPOSITORY}`] = { id: 9999, full_name: REPOSITORY, default_branch: "main" };
    try {
      const replaced = await call({ action: "install", repository: REPOSITORY, commit: COMMIT, repositoryId: 4242, screenAudience: "admin", authorProvider: "claude", baseVersion: 0 });
      expect(replaced).toMatchObject({ status: 409, body: { error: "The repository changed since the preview. Review it again." } });
      expect((await plugin()).repositoryId).toBe(4242);
    } finally { files[`https://api.github.com/repos/${REPOSITORY}`] = { id: 4242, full_name: REPOSITORY, default_branch: "main" }; }
  });
});

describe("install from a link", () => {
  const LINKED = "example-org/link-plugin";
  const API = `https://api.github.com/repos/${LINKED}`;
  const RELEASES = `${API}/releases?per_page=100&page=1`;
  const [STABLE, RC, OLD, NIGHTLY, HEAD, MOVED, TAG_OBJECT] = ["1", "2", "3", "4", "5", "6", "7"].map(digit => digit.repeat(40));
  const source = commit => {
    files[`https://raw.githubusercontent.com/${LINKED}/${commit}/boardwalk-plugin.json`] = { ...manifest(), id: "link-demo", name: "Link demo" };
    files[`https://raw.githubusercontent.com/${LINKED}/${commit}/schemas/electricity.json`] = schema;
  };
  const tagRef = (tag, object) => { files[`${API}/git/ref/tags/${tag.split("/").map(encodeURIComponent).join("/")}`] = { ref: `refs/tags/${tag}`, object }; };
  const release = (tag, publishedAt, patch = {}) => ({ tag_name: tag, name: tag, draft: false, prerelease: false, published_at: publishedAt,
    target_commitish: "main", ...patch });
  const review = link => call({ action: "reviewInstall", link });

  it("reviews the newest release, an exact tag or the default branch head, and installs the commit it showed", async () => {
    files[API] = { id: 5151, full_name: LINKED, default_branch: "main" };
    // Listed in creation order; the newest publication is a prerelease, and a draft never shows.
    files[RELEASES] = [release("v1.1.0", "2026-11-01T00:00:00Z"), release("v1.0.0", "2026-10-01T00:00:00Z"),
      release("v1.2.0-rc.1", "2026-11-20T00:00:00Z", { prerelease: true }), release("v9.0.0", null, { draft: true })];
    tagRef("v1.1.0", { type: "commit", sha: STABLE });
    tagRef("v1.0.0", { type: "commit", sha: OLD });
    tagRef("v1.2.0-rc.1", { type: "commit", sha: RC });
    // An annotated tag with a slash in its name, never published as a release.
    tagRef("nightly/2026-12", { type: "tag", sha: TAG_OBJECT });
    files[`${API}/git/tags/${TAG_OBJECT}`] = { sha: TAG_OBJECT, object: { type: "commit", sha: NIGHTLY } };
    files[`${API}/git/ref/heads/main`] = { ref: "refs/heads/main", object: { type: "commit", sha: HEAD } };
    for (const commit of [STABLE, RC, OLD, NIGHTLY, HEAD, MOVED]) source(commit);

    expect((await call({ action: "reviewInstall", link: LINKED }, contributor)).status).toBe(403);
    expect(await review("https://example.org/example-org/link-plugin")).toMatchObject({ status: 400,
      body: { error: "Paste a GitHub repository link or owner/name, or the link to one of its releases or tags." } });

    const newest = await review(`https://github.com/${LINKED}`);
    expect(newest.status, newest.body.error).toBe(200);
    expect(newest.body.releases.map(item => [item.tag, item.prerelease])).toEqual([["v1.2.0-rc.1", true], ["v1.1.0", false], ["v1.0.0", false]]);
    expect(newest.body.selection).toMatchObject({ kind: "release", tag: "v1.2.0-rc.1", commit: RC, branch: null });
    expect(newest.body.preview).toMatchObject({ pluginId: "link-demo", repository: LINKED, repositoryId: 5151, commit: RC, installed: false });

    // The exact pasted tag replaces the default, through a release link, a tree link or an annotated tag.
    expect((await review(`https://github.com/${LINKED}/releases/tag/v1.0.0`)).body.selection).toMatchObject({ kind: "release", tag: "v1.0.0", commit: OLD });
    const nightly = await review(`https://github.com/${LINKED}/tree/nightly/2026-12`);
    expect(nightly.body.selection).toMatchObject({ kind: "tag", tag: "nightly/2026-12", release: null, commit: NIGHTLY });
    expect(nightly.body.preview.commit).toBe(NIGHTLY);
    // A /tree/ link names a tag only: a branch of that name is not resolved.
    expect(await review(`https://github.com/${LINKED}/tree/main`)).toMatchObject({ status: 404, body: { error: "This repository has no tag named main." } });

    // No release and no tag: the default branch head, and the review says so.
    const saved = files[RELEASES];
    files[RELEASES] = [];
    const branch = await review(LINKED);
    expect(branch.body.selection).toEqual({ kind: "branch", tag: null, branch: "main", release: null, commit: HEAD });
    expect(branch.body.releases).toEqual([]);
    files[RELEASES] = saved;

    // A file check is read-only and uses the same release resolution and source checks.
    const check = link => call({ action: "checkInstall", link });
    expect((await call({ action: "checkInstall", link: LINKED }, contributor)).status).toBe(403);
    const readyToInstall = await check(LINKED);
    expect(readyToInstall.body).toMatchObject({ preview: { commit: RC }, sourceProblems: [],
      buildProblems: [{ path: "package.json" }, { path: "package-lock.json" }, { path: "samples/electricity.json" }] });
    delete files[`https://raw.githubusercontent.com/${LINKED}/${RC}/boardwalk-plugin.json`];
    const needsRepair = await check(LINKED);
    expect(needsRepair).toMatchObject({ status: 200, body: { repository: LINKED, preview: null, selection: { commit: RC },
      sourceProblems: [{ path: "boardwalk-plugin.json", repair: expect.stringContaining("repository root") }],
      buildProblems: [{ path: "package.json" }, { path: "package-lock.json" }] } });
    expect((await db.doc("cmsPlugins/link-demo").get()).exists).toBe(false);
    source(RC);

    // The tag moves after the review: install pins the commit the admin saw and resolves nothing again.
    const stable = await review(`https://github.com/${LINKED}/releases/tag/v1.1.0`);
    expect(stable.body.selection.commit).toBe(STABLE);
    tagRef("v1.1.0", { type: "commit", sha: MOVED });
    const installed = await call({ action: "install", repository: stable.body.preview.repository, repositoryId: stable.body.preview.repositoryId,
      commit: stable.body.selection.commit, screenAudience: "admin", authorProvider: "claude", baseVersion: 0 });
    expect(installed.status, installed.body.error).toBe(200);
    expect(installed.body.plugin.activeVersionId).toBe(`link-demo-${STABLE}`);
    expect((await db.doc(`cmsPluginVersions/link-demo-${MOVED}`).get()).exists).toBe(false);
    // A later review of the installed plugin says so; updates come through its own panel.
    expect((await review(LINKED)).body.preview.installed).toBe(true);
  });
});

describe("connecting a dataset checks it against the template schema", () => {
  const TEMPLATE = "example-org/template-plugin";
  const templateRelease = (patch = {}) => ({ ...templateFeed.data, ...patch });
  // Boardwalk requires comparisons in the release's own unit.
  const inUnit = unit => ({ unit, comparators: templateFeed.data.comparators.map(item => ({ ...item, unit })) });
  async function approvedDataset(release) {
    const id = `plugin-${randomUUID()}`, releaseId = randomUUID(), ref = db.doc(`cmsDatasets/${id}`);
    await ref.set({ title: "Template dataset", ownerUid: adminAccount.uid, ownerName: "Admin", version: 1, state: "approved",
      archived: false, approvedReleaseId: releaseId, updatedBy: adminAccount.uid, updatedAt: new Date().toISOString() });
    await approve(ref, releaseId, release);
    return id;
  }
  async function approve(ref, releaseId, release) {
    const digest = datasetDependencies.digest(release);
    await ref.collection("releases").doc(releaseId).set({ approvedRevision: 1, approvedDigest: digest });
    await ref.collection("releases").doc(releaseId).collection("revisions").doc("1").set({ datasetId: ref.id, releaseId, revision: 1, digest, release });
  }
  const connect = (datasetId, baseVersion) => call({ action: "connect", pluginId: "template-hub", datasetKey: "electricity", datasetId, baseVersion });

  it("refuses another kind of data, accepts a staff correction and Boardwalk-only fields, and allows the bound dataset again after a schema change", async () => {
    files = { ...files, [`https://api.github.com/repos/${TEMPLATE}`]: { id: 4343, full_name: TEMPLATE, default_branch: "main" },
      [`https://raw.githubusercontent.com/${TEMPLATE}/${COMMIT}/boardwalk-plugin.json`]: { ...manifest(), id: "template-hub", name: "Template hub" },
      [`https://raw.githubusercontent.com/${TEMPLATE}/${COMMIT}/schemas/electricity.json`]: templateSchema };
    const installed = await call({ action: "install", repository: TEMPLATE, commit: COMMIT, repositoryId: 4343, screenAudience: "admin", authorProvider: "claude", baseVersion: 0 });
    expect(installed.status, installed.body.error).toBe(200);
    expect((await call({ action: "enable", pluginId: "template-hub", baseVersion: 1 })).status).toBe(200);

    // The dev mistake: an electricity source pointed at the minimum wage dataset.
    const wage = await approvedDataset(templateRelease({ label: "New Jersey minimum hourly wage", ...inUnit("usd_hour") }));
    expect(await connect(wage, 0)).toMatchObject({ status: 409,
      body: { error: "This dataset does not match the data this plugin sends. Fields to check: Unit, Reviewed comparisons. Correct the dataset, or choose a different one." } });

    // The plugin's example fills in a new dataset, for people who can connect one.
    const sample = (actor) =>
      call({ action: "datasetSample", pluginId: "template-hub", datasetKey: "electricity" }, actor);
    const samplePath = `https://raw.githubusercontent.com/${TEMPLATE}/${COMMIT}/samples/electricity.json`;
    expect((await sample(contributor)).status).toBe(403);
    expect(await sample()).toMatchObject({
      status: 409,
      body: { error: expect.stringContaining("samples/electricity.json") },
    });
    files[samplePath] = {
      ...templateFeed,
      plugin: "template-hub",
      dataset: "electricity",
      data: templateRelease({ unit: "usd_hour" }),
    };
    expect((await sample()).status).toBe(409);
    files[samplePath] = { ...templateFeed, plugin: "template-hub", dataset: "electricity" };
    const filled = await sample();
    expect(filled).toMatchObject({
      status: 200,
      body: { sample: { title: "Electricity price", release: templateFeed.data } },
    });
    expect((await call({ action: "datasetSample", pluginId: "template-hub", datasetKey: "other" })).status).toBe(404);

    // A first release typed by hand, with the parts that the form does not require left out.
    const source = { ...templateFeed.data.source };
    delete source.seriesId;
    const typed = await approvedDataset(templateRelease({ comparators: [], source }));
    expect(await connect(typed, 0)).toMatchObject({ status: 409,
      body: { error: "This dataset does not match the data this plugin sends. Fields to check: Reviewed comparisons, Source series. Correct the dataset, or choose a different one." } });

    // A staff correction keeps its release, so the latest approved revision says "correction".
    const corrected = await approvedDataset(templateRelease({ changeKind: "correction", changeNote: "Fixed the September rate." }));
    const first = await connect(corrected, 0);
    expect(first.status, first.body.error).toBe(200);

    // After a schema change the bound dataset's release predates the new schema; connecting it again clears the hold.
    const releaseId = (await db.doc(`cmsDatasets/${corrected}`).get()).data().approvedReleaseId;
    await approve(db.doc(`cmsDatasets/${corrected}`), releaseId, templateRelease(inUnit("percent")));
    const again = await connect(corrected, 1);
    expect(again.status, again.body.error).toBe(200);
    expect(again.body.connection).toMatchObject({ configRevision: 2, config: { datasetId: corrected } });
    // A dataset created in Boardwalk keeps reuse.license, which the plugin does not send: not a mismatch.
    const licensed = await approvedDataset(templateRelease({ reuse: { ...templateFeed.data.reuse, license: "" } }));
    const moved = await connect(licensed, 2);
    expect(moved.status, moved.body.error).toBe(200);
    // Another dataset with the release that no longer matches is still refused.
    expect((await connect(await approvedDataset(templateRelease(inUnit("percent"))), 3)).status).toBe(409);
  });
});

describe("removing a plugin", () => {
  const OLD = "example-org/old-hub", NEW = "example-org/new-hub", NEXT = "b".repeat(40);
  const moving = () => ({ ...manifest(), id: "moving-hub", name: "Moving hub" });
  const connect = (datasetId, baseVersion) => call({ action: "connect", pluginId: "moving-hub", datasetKey: "electricity", datasetId, baseVersion });
  const remove = (baseVersion, actor) => call({ action: "remove", pluginId: "moving-hub", baseVersion }, actor);
  const live = connectionRef(db, "moving-hub", "electricity");
  const FEED_COMMIT = "f".repeat(40);
  async function movingFeed() {
    const record = (await db.doc("cmsPlugins/moving-hub").get()).data();
    const version = (await db.doc(`cmsPluginVersions/${record.activeVersionId}`).get()).data();
    return { commit: FEED_COMMIT, generatedAt: stamp(), release: templateFeed.data, binding: { repositoryId: record.repositoryId, versionId: record.activeVersionId,
      schemaDigest: version.schemas.electricity.digest, configRevision: (await live.get()).data().configRevision } };
  }
  const publishMoving = async () => publishConnectedRelease({ firestore: db, pluginId: "moving-hub", datasetKey: "electricity", feed: await movingFeed(), now: new Date().toISOString() });
  const approve = async () => call({ action: "approve", pluginId: "moving-hub", datasetKey: "electricity", pendingDigest: (await live.get()).data().pendingDigest, baseVersion: 1 });

  it("archives the install and its connections for admins only, frees the id and refuses the old repository's nudges", async () => {
    files = { ...files, [`https://api.github.com/repos/${OLD}`]: { id: 5151, full_name: OLD, default_branch: "main" },
      [`https://api.github.com/repos/${NEW}`]: { id: 6262, full_name: NEW, default_branch: "main" },
      [`https://raw.githubusercontent.com/${OLD}/${COMMIT}/boardwalk-plugin.json`]: moving(),
      [`https://raw.githubusercontent.com/${OLD}/${COMMIT}/schemas/electricity.json`]: templateSchema,
      [`https://raw.githubusercontent.com/${NEW}/${NEXT}/boardwalk-plugin.json`]: moving(),
      [`https://raw.githubusercontent.com/${NEW}/${NEXT}/schemas/electricity.json`]: templateSchema };
    const empty = `plugin-${randomUUID()}`;
    await db.doc(`cmsDatasets/${empty}`).set({ title: "Empty dataset", ownerUid: adminAccount.uid, ownerName: "Admin", version: 1, state: "approved",
      archived: false, approvedReleaseId: null, updatedBy: adminAccount.uid, updatedAt: new Date().toISOString() });
    const install = (repository, commit, repositoryId) => call({ action: "install", repository, commit, repositoryId, screenAudience: "admin", authorProvider: "claude", baseVersion: 0 });
    expect((await install(OLD, COMMIT, 5151)).status).toBe(200);
    expect((await call({ action: "enable", pluginId: "moving-hub", baseVersion: 1 })).status).toBe(200);
    const first = await connect(empty, 0);
    expect(first.status, first.body.error).toBe(200);
    expect(await publishMoving()).toEqual({ pendingApproval: true });
    const published = await approve();
    expect(published.status, published.body.error).toBe(200);
    const releaseId = published.body.publication.releaseId;
    expect(releaseId).toEqual(expect.any(String));
    // A held feed waits on the connection with its whole release.
    await live.update({ pendingData: { ...(await movingFeed()), commit: NEXT }, pendingDigest: "d".repeat(64) });
    expect((await install(NEW, NEXT, 6262)).status).toBe(409);

    expect((await remove(2, contributor)).status).toBe(403);
    expect((await remove(1)).status).toBe(409);
    const removed = await remove(2);
    expect(removed.status, removed.body.error).toBe(200);
    expect((await remove(2)).status).toBe(404);

    // The install and its connection leave the live paths; the removal record keeps both, with the configuration rows.
    expect((await db.doc("cmsPlugins/moving-hub").get()).exists).toBe(false);
    expect((await live.get()).exists).toBe(false);
    expect((await live.collection("configurations").get()).size).toBe(0);
    const record = db.doc(`cmsPluginRemovals/${removed.body.removed.removalId}`);
    expect((await record.get()).data()).toMatchObject({ pluginId: "moving-hub", connectionCount: 1, removedBy: adminAccount.uid,
      plugin: { repository: OLD, repositoryId: 5151, enabled: true } });
    // The archive keeps the pending feed's commit and digest, not its release, so it stays small.
    const archived = (await record.collection("connections").doc(live.id).get()).data();
    expect(archived).toMatchObject({ config: { datasetId: empty }, pendingCommit: NEXT, pendingDigest: "d".repeat(64) });
    expect(archived).not.toHaveProperty("pendingData");
    expect(Buffer.byteLength(JSON.stringify(archived))).toBeLessThan(2048);
    expect((await record.collection("connections").doc(live.id).collection("configurations").doc("1").get()).exists).toBe(true);
    expect((await db.doc(`cmsPluginVersions/moving-hub-${COMMIT}`).get()).exists).toBe(true);
    const audit = (await db.collection("admin_logs").where("target", "==", "cmsPlugins/moving-hub").where("action", "==", "plugin.remove").get()).docs;
    expect(audit.map(row => row.data().after)).toEqual([{ removal: record.path, connections: 1 }]);

    // The old repository's workflow no longer reaches Boardwalk.
    const oldToken = githubToken({ repository: OLD, repository_id: "5151", workflow_ref: `${OLD}/.github/workflows/data.yml@refs/heads/main` });
    expect((await nudge(COMMIT, oldToken, { plugin: "moving-hub", dataset: "electricity", commit: COMMIT })).status).toBe(403);

    // The same id installs from another repository and connects again at the reused connection path.
    const again = await install(NEW, NEXT, 6262);
    expect(again.status, again.body.error).toBe(200);
    expect(again.body.plugin).toMatchObject({ repository: NEW, repositoryId: 6262, enabled: false, version: 3 });
    // A page opened before the removal holds the version of the old install, so it cannot change the new one.
    for (const baseVersion of [1, 2]) {
      expect((await call({ action: "enable", pluginId: "moving-hub", baseVersion })).status).toBe(409);
      expect((await remove(baseVersion)).status).toBe(409);
    }
    expect((await db.doc("cmsPlugins/moving-hub").get()).data()).toEqual(again.body.plugin);
    expect((await call({ action: "enable", pluginId: "moving-hub", baseVersion: 3 })).status).toBe(200);
    const reconnected = await connect(empty, 0);
    expect(reconnected.status, reconnected.body.error).toBe(200);
    expect(reconnected.body.connection).toMatchObject({ configRevision: 1, config: { datasetId: empty } });

    // A feed read from the old repository while the move happened goes back to validation, even when its
    // version, schema and connection revision match the new install.
    const late = await movingFeed();
    expect(await publishConnectedRelease({ firestore: db, pluginId: "moving-hub", datasetKey: "electricity",
      feed: { ...late, binding: { ...late.binding, repositoryId: 5151 } }, now: new Date().toISOString() })).toEqual({ revalidate: true });

    // The first feed after the move names the release the old install published with the same data:
    // approval publishes nothing new instead of failing on the existing release.
    expect(await publishMoving()).toEqual({ pendingApproval: true });
    const reapproved = await approve();
    expect(reapproved.status, reapproved.body.error).toBe(200);
    expect(reapproved.body.publication).toEqual({ unchanged: true });
    expect((await db.doc(`cmsDatasets/${empty}`).get()).data().approvedReleaseId).toBe(releaseId);
    // Staff see the adopted release as publishing, not as a connection waiting for its first feed.
    const adopted = (await call({ action: "status", pluginId: "moving-hub" })).body.connections[0];
    expect(adopted).toMatchObject({ lastGoodAt: expect.any(String) });

    // A version built or reviewed under the old install does not activate under the new one, even on the same base.
    const plugin = (await db.doc("cmsPlugins/moving-hub").get()).data();
    const oldVersion = { ...(await db.doc(`cmsPluginVersions/moving-hub-${COMMIT}`).get()).data(),
      build: { baseVersionId: plugin.activeVersionId, passed: true, accessIncrease: false }, review: { verdict: "approve" } };
    const otherRepository = { activate: false, reason: "This version came from another repository. Run intake again." };
    expect(pluginIntake.versionActivation(oldVersion, plugin)).toEqual(otherRepository);
    expect(pluginIntake.manualVersionActivation(oldVersion, plugin)).toEqual(otherRepository);
  });
});
