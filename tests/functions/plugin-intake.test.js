import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createServer } from "node:http";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { gzipSync } from "node:zlib";
import firebase from "../../functions/lib/firebase.js";
import plugins from "../../functions/plugins.js";
import pluginIntake from "../../functions/plugin-intake.js";
import pluginFiles from "../../functions/plugin-files.js";
import pluginConnections from "../../functions/lib/plugin-connections.js";
import releaseApproval from "../../functions/lib/dataset-release-approval.js";
import { withCmsEdge } from "../../functions/lib/cms-edge.js";
import { publicationTarget } from "../../functions/lib/publication-target.js";
import { datasetRelease } from "../fixtures/dataset-release.js";

// Synthetic identities only: the host and plugin repositories, ids and accounts are examples.
const { db, admin } = firebase;
const { fingerprint } = releaseApproval;
const HOST = "example-org/boardwalk-host";
const REPOSITORY = "example-org/intake-demo-plugin";
const PLUGIN = "intake-demo";
const BASE = "b".repeat(40);
const activity = async () => (await call({ action: "status", pluginId: PLUGIN })).body.activity.map(row => row.label);
const commit = () => createHash("sha1").update(randomUUID()).digest("hex");
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const manifest = (permissions = ["datasets:connect"]) => ({ manifestVersion: 1, id: PLUGIN, name: "Intake demo", description: "Synthetic plugin",
  maintainers: ["example"], version: "1.0.1", hostApi: "2026-12", permissions, screens: [], embeds: [], secrets: [],
  datasets: [{ key: "electricity", title: "Electricity price", kind: "dataset-release", visibility: "public",
    schema: "schemas/electricity.json", feed: "feeds/electricity.json" }] });
const schema = { type: "object", properties: { value: { $ref: "#/$defs/number" } }, $defs: { number: { type: "number", maximum: 50 } } };
const sample = value => ({ feedVersion: 1, plugin: PLUGIN, dataset: "electricity", generatedAt: "2026-11-25T15:00:00Z",
  data: { ...datasetRelease(), value, points: [{ period: "2026-09-30", value }] } });

function tar(files) {
  const blocks = [];
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text);
    const header = Buffer.alloc(512);
    const put = (offset, value) => header.write(value, offset, "latin1");
    put(0, name); put(100, "0000644\0"); put(108, "0000000\0"); put(116, "0000000\0");
    put(124, `${data.length.toString(8).padStart(11, "0")}\0`); put(136, "00000000000\0");
    put(148, "        "); put(156, "0"); put(257, "ustar\0"); put(263, "00");
    put(148, `${header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, "0")}\0 `);
    blocks.push(header, Buffer.concat([data, Buffer.alloc((512 - data.length % 512) % 512)]));
  }
  return Buffer.concat([...blocks, Buffer.alloc(1024)]);
}
const archive = ({ value = 4.2, permissions, schemaFile = schema, bom = false, icon } = {}) => gzipSync(tar({
  "./boardwalk-plugin.json": JSON.stringify({ ...manifest(permissions), ...(icon ? { icon: "assets/icon.png" } : {}) }),
  "./schemas/electricity.json": `${bom ? "\uFEFF" : ""}${JSON.stringify(schemaFile)}`, "./samples/electricity.json": JSON.stringify(sample(value)),
  ...(icon ? { "./assets/icon.png": icon } : {}) }));
const iconPng = (width, height = width) => sharp({ create: { width, height, channels: 3, background: "#2a5db0" } }).png().toBuffer();

const signingKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
function intakeToken(claims = {}) {
  const now = Math.floor(Date.now() / 1000);
  const part = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  const body = `${part({ alg: "RS256", kid: "synthetic-intake", typ: "JWT" })}.${part({ iss: "https://token.actions.githubusercontent.com",
    aud: "boardwalk-plugin-intake", repository: HOST, repository_id: "777", ref: "refs/heads/main", event_name: "workflow_dispatch",
    workflow_ref: `${HOST}/.github/workflows/plugin-intake.yml@refs/heads/main`, run_id: "9001", sha: "c".repeat(40), iat: now, exp: now + 300, ...claims })}`;
  return `${body}.${sign("RSA-SHA256", Buffer.from(body), signingKey.privateKey).toString("base64url")}`;
}
const jwks = { keys: [{ ...signingKey.publicKey.export({ format: "jwk" }), kid: "synthetic-intake", alg: "RS256", use: "sig" }] };
const github = { "https://token.actions.githubusercontent.com/.well-known/jwks": jwks,
  [`https://api.github.com/repos/${REPOSITORY}`]: { id: 4343, full_name: REPOSITORY, default_branch: "main" } };
const fakeGitHub = url => Promise.resolve(github[url] === undefined ? new Response("{}", { status: 404 }) : new Response(JSON.stringify(github[url]), { status: 200 }));

const stored = new Map();
const store = { save: async (path, bytes) => { stored.set(path, Buffer.from(bytes)); }, read: async path => stored.get(path) };
let offset = 0;
const now = () => new Date(Date.now() + offset).toISOString();
let servers = [], dispatches = [], stops = [], pluginsOrigin, intakeOrigin, adminAccount, contributor, reviewer, otherAutomation;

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
    res.send = value => { res.end(value); return res; };
    await handler(req, res);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  return `http://127.0.0.1:${server.address().port}`;
}
async function account(profile, { uid = `intake-${randomUUID()}`, automation = false } = {}) {
  await admin.auth().createUser({ uid, email: `${uid}@example.test`, emailVerified: true });
  await db.doc("system/staffAccessActivation").set({ schema: 1, state: "active", cleanScan: true });
  await db.doc(`users/${uid}`).set({ active: true, ...profile });
  if (automation) await db.doc(`cmsAutomationAccounts/${uid}`).set({ purpose: "synthetic" });
  const response = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=synthetic`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token: await admin.auth().createCustomToken(uid), returnSecureToken: true }),
  });
  if (!response.ok) throw new Error("Synthetic emulator sign-in failed.");
  return { uid, token: (await response.json()).idToken };
}
async function post(origin, body, token) {
  const response = await fetch(origin, { method: "POST", headers: { "Content-Type": "application/json", "x-njpbs-cms-edge": "synthetic-edge",
    Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
}
const call = (body, actor = adminAccount) => post(pluginsOrigin, body, actor.token);
async function send(sha, bytes = archive(), { token = intakeToken(), digest = sha256(bytes), origin = intakeOrigin, request } = {}) {
  return post(origin, { plugin: PLUGIN, repository: REPOSITORY, commit: sha, digest, archive: bytes.toString("base64"), ...(request ? { request } : {}) }, token);
}
const plugin = async () => (await db.doc(`cmsPlugins/${PLUGIN}`).get()).data();
const version = async sha => (await db.doc(`cmsPluginVersions/${PLUGIN}-${sha}`).get()).data();
const resultFor = async (sha, fields = {}) => {
  const { reviewJobId } = await version(sha);
  const job = (await db.doc(`cmsPluginReviewJobs/${reviewJobId}`).get()).data();
  return { jobId: job.id, plugin: job.plugin, baseCommit: job.baseCommit, commit: job.commit, digest: job.digest, verdict: "pass", blockingFindings: 0, ...fields };
};
const audits = async action => (await db.collection("admin_logs").where("action", "==", action).get()).docs.map(row => row.data());

beforeAll(async () => {
  if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST) throw new Error("Use Auth and Firestore emulators.");
  const reviewUid = `review${randomUUID().replaceAll("-", "")}`;
  vi.stubEnv("PLUGIN_INTAKE_REPOSITORY", HOST);
  vi.stubEnv("PLUGIN_INTAKE_REPOSITORY_ID", "777");
  vi.stubEnv("PLUGIN_REVIEW_UID", reviewUid);
  [adminAccount, contributor, reviewer, otherAutomation] = await Promise.all([account({ accessTier: "admin" }), account({ accessTier: "contributor" }),
    account({ accessTier: "contributor" }, { uid: reviewUid, automation: true }), account({ accessTier: "admin" }, { automation: true })]);
  pluginsOrigin = await serve(plugins.createPluginsHandler({ store, now, fetchImpl: fakeGitHub,
    intakeDispatch: { available: () => true, prepare: async ({ plugin, commit, request }) => async () => {
      dispatches.push({ plugin: plugin.id, repository: plugin.repository, commit, request });
      return "requested";
    }, cancel: async ({ plugin, request }) => { stops.push({ plugin, request }); return "requested"; } },
  }));
  intakeOrigin = await serve(pluginIntake.createPluginIntakeHandler({ store, now, fetchImpl: fakeGitHub }));
  await db.doc(`cmsPluginVersions/${PLUGIN}-${BASE}`).set({ schemaVersion: 1, pluginId: PLUGIN, commit: BASE, repositoryId: 4343,
    manifest: manifest(), manifestDigest: "0".repeat(64), schemas: { electricity: { schema, digest: "1".repeat(64) } } });
  await db.doc(`cmsPlugins/${PLUGIN}`).set({ schemaVersion: 1, id: PLUGIN, name: "Intake demo", repository: REPOSITORY, repositoryId: 4343,
    defaultBranch: "main", activeVersionId: `${PLUGIN}-${BASE}`, previousVersionId: null, requireVersionApproval: false, enabled: true,
    version: 1, installedAt: now(), installedBy: adminAccount.uid, updatedAt: now(), updatedBy: adminAccount.uid });
}, 20_000);
afterAll(async () => {
  vi.unstubAllEnvs();
  await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
  if (process.env.FIRESTORE_EMULATOR_HOST) await db.doc(`cmsPlugins/${PLUGIN}`).delete();
});

describe("plugin host intake", () => {
  it("takes builds only from the host intake workflow on main", async () => {
    const sha = commit();
    const pluginWorkflow = { repository: REPOSITORY, repository_id: "4343", workflow_ref: `${REPOSITORY}/.github/workflows/plugin-intake.yml@refs/heads/main` };
    for (const claims of [pluginWorkflow, { ...pluginWorkflow, event_name: "repository_dispatch" }, { event_name: "push" }, { ref: "refs/heads/feature" },
      { job_workflow_ref: `${REPOSITORY}/.github/workflows/build.yml@refs/heads/main` }, { run_id: undefined }, { run_id: "0" }]) {
      expect((await send(sha, archive(), { token: intakeToken(claims) })).status).toBe(403);
    }
    expect((await send(sha, archive(), { token: intakeToken({ aud: "boardwalk-plugin-nudge" }) })).status).toBe(401);
    expect(await version(sha)).toBeUndefined();
  });

  it("refuses an archive that differs from the digest the workflow computed", async () => {
    const sha = commit();
    const refused = await send(sha, archive(), { digest: sha256(archive({ value: 5 })) });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toMatch(/does not match its digest/);
    expect(await version(sha)).toBeUndefined();
  });

  it("accepts each intake token only in its own environment", async () => {
    const developmentOrigin = await serve(pluginIntake.createPluginIntakeHandler({
      store, now, fetchImpl: fakeGitHub, projectId: publicationTarget("development").projectId,
    }));
    const developmentToken = intakeToken({ aud: "boardwalk-plugin-intake-development" });
    const sha = commit();
    const bytes = archive();
    expect((await send(sha, bytes, { token: developmentToken })).status).toBe(401);
    expect((await send(sha, bytes, { origin: developmentOrigin })).status).toBe(401);
    expect(await version(sha)).toBeUndefined();
    const accepted = await send(sha, bytes, { origin: developmentOrigin, token: developmentToken });
    expect(accepted.status, accepted.body.error).toBe(202);
    expect(accepted.body.passed).toBe(true);
  });

  it("records a failed check with no review job and leaves the active version", async () => {
    const sha = commit();
    const failed = await send(sha, archive({ value: 99 }));
    expect(failed.status, failed.body.error).toBe(202);
    expect(failed.body.passed).toBe(false);
    expect(failed.body.problems).toEqual([expect.objectContaining({ check: "data", path: "samples/electricity.json" })]);
    expect(await version(sha)).toMatchObject({ reviewJobId: null, waitReason: "A build check failed.", build: { passed: false } });
    expect((await plugin()).activeVersionId).toBe(`${PLUGIN}-${BASE}`);
    // Each schema Firestore cannot store fails the build with a record, instead of a server error. The emulator
    // does not apply the 1 MiB document limit; production refuses it with the same INVALID_ARGUMENT code.
    const nested = levels => { let value = {}; for (let level = 0; level < levels; level += 1) value = { nested: value }; return value; };
    for (const extra of [{ examples: [nested(16)] }, { examples: [[[1, 2]]] }, { examples: [{ ["x".repeat(1501)]: 1 }] }]) {
      const sha = commit();
      const refused = await send(sha, archive({ schemaFile: { ...schema, ...extra } }));
      expect(refused.status, refused.body.error).toBe(202);
      expect(refused.body.problems).toEqual([expect.objectContaining({ path: "schemas/electricity.json", message: expect.stringMatching(/cannot store/) })]);
      expect(await version(sha)).toMatchObject({ schemas: {}, reviewJobId: null, build: { passed: false } });
    }
    // One level less is the deepest schema Firestore stores.
    const deepest = await send(commit(), archive({ schemaFile: { ...schema, examples: [nested(15)] } }));
    expect(deepest.body, deepest.body.error).toMatchObject({ passed: true });
  });

  it("keeps a re-encoded icon with a passing build and fails a build whose icon is not square", async () => {
    const sha = commit();
    const passed = await send(sha, archive({ icon: await iconPng(128) }));
    expect(passed.body, passed.body.error).toMatchObject({ passed: true });
    const stored = (await db.doc(`cmsPluginVersions/${PLUGIN}-${sha}/assets/icon`).get()).data();
    expect(stored).toMatchObject({ contentType: "image/png", size: 128 });
    expect((await version(sha)).iconDigest).toBe(stored.digest);
    const wide = commit();
    const failed = await send(wide, archive({ icon: await iconPng(200, 128) }));
    expect(failed.body.passed).toBe(false);
    expect(failed.body.problems).toEqual([{ check: "static", path: "assets/icon.png", message: "The icon must be square." }]);
    expect((await db.doc(`cmsPluginVersions/${PLUGIN}-${wide}/assets/icon`).get()).exists).toBe(false);
  });

  it("activates a version only on one matching pass from the review identity", async () => {
    const sha = commit();
    const bytes = archive();
    expect((await send(sha, bytes)).status).toBe(202);
    expect((await plugin()).activeVersionId).toBe(`${PLUGIN}-${BASE}`);
    const marked = await send(commit(), archive({ bom: true }));
    expect(marked.body, marked.body.error).toMatchObject({ passed: true });
    const jobs = await call({ action: "reviewJobs" }, reviewer);
    expect(jobs.status, jobs.body.error).toBe(200);
    // The job names its intake run and the install's author choice at build time; an install from before the
    // choice reads as unknown, and a later change to the install does not relabel a job already open.
    expect(jobs.body.jobs).toContainEqual(expect.objectContaining({ commit: sha, baseCommit: BASE, digest: sha256(bytes), repository: REPOSITORY,
      runId: "9001", authorProvider: "unknown" }));
    await db.doc(`cmsPlugins/${PLUGIN}`).update({ authorProvider: "openai" });
    const later = commit();
    expect((await send(later, archive())).status).toBe(202);
    const relisted = (await call({ action: "reviewJobs" }, reviewer)).body.jobs;
    expect(relisted).toContainEqual(expect.objectContaining({ commit: sha, authorProvider: "unknown" }));
    expect(relisted).toContainEqual(expect.objectContaining({ commit: later, authorProvider: "openai" }));
    const { jobId } = await resultFor(sha);
    const fetched = await call({ action: "reviewArchive", jobId }, reviewer);
    expect(Buffer.from(fetched.body.archive, "base64").equals(bytes)).toBe(true);

    for (const actor of [adminAccount, contributor, otherAutomation]) {
      expect((await call({ action: "reviewJobs" }, actor)).status).toBe(403);
      expect((await call({ action: "reviewResult", result: await resultFor(sha) }, actor)).status).toBe(403);
    }
    for (const fields of [{ digest: "d".repeat(64) }, { baseCommit: "e".repeat(40) }]) {
      expect((await call({ action: "reviewResult", result: await resultFor(sha, fields) }, reviewer)).status).toBe(409);
    }
    expect((await plugin()).activeVersionId).toBe(`${PLUGIN}-${BASE}`);

    const passed = await call({ action: "reviewResult", result: await resultFor(sha) }, reviewer);
    expect(passed.status, passed.body.error).toBe(200);
    expect(passed.body).toMatchObject({ activated: true, activeVersionId: `${PLUGIN}-${sha}` });
    expect(await plugin()).toMatchObject({ activeVersionId: `${PLUGIN}-${sha}`, previousVersionId: `${PLUGIN}-${BASE}` });
    expect((await call({ action: "reviewResult", result: await resultFor(sha) }, reviewer)).status).toBe(409);
    expect((await call({ action: "reviewArchive", jobId }, reviewer)).status).toBe(404);
    const target = `cmsPluginVersions/${PLUGIN}-${sha}`;
    expect((await audits("plugin.version.build")).filter(row => row.target === target)).toHaveLength(1);
    expect((await audits("plugin.version.review")).filter(row => row.target === target)).toEqual([
      expect.objectContaining({ actorUid: reviewer.uid, after: expect.objectContaining({ verdict: "pass", digest: sha256(bytes) }) })]);
  });

  it("keeps the first record and its review when the workflow sends one build again (#1921)", async () => {
    const sha = commit();
    const bytes = archive({ value: 6.1 });
    const attempt = (number) => send(sha, bytes, { token: intakeToken({ run_attempt: number }) });
    const target = `cmsPluginVersions/${PLUGIN}-${sha}`;
    const builds = async () => (await audits("plugin.version.build")).filter(row => row.target === target);
    // Two copies of one request can also arrive together.
    const [first, copy] = await Promise.all([attempt("1"), attempt("1")]);
    expect([first.status, copy.status]).toEqual([202, 202]);
    expect(copy.body).toEqual(first.body);
    expect(await builds()).toHaveLength(1);
    const reviewed = await call({ action: "reviewResult", result: await resultFor(sha, { verdict: "fail", blockingFindings: 1 }) }, reviewer);
    expect(reviewed.status, reviewed.body.error).toBe(200);
    const kept = await version(sha);
    expect(kept.review).toMatchObject({ verdict: "fail" });

    const late = await attempt("1");
    expect(late.status).toBe(202);
    expect(late.body).toEqual(first.body);
    expect(await version(sha)).toEqual(kept);
    expect(await builds()).toHaveLength(1);

    // Staff ran the workflow again, so the build gets a new review.
    expect((await attempt("2")).status).toBe(202);
    expect(await version(sha)).toMatchObject({ review: null, build: { runAttempt: "2" } });
    expect((await version(sha)).reviewJobId).not.toBe(kept.reviewJobId);
    expect(await builds()).toHaveLength(2);
  });

  it("keeps the active version on a failing verdict, an expired job or a changed stored archive", async () => {
    const before = (await plugin()).activeVersionId;
    const failing = commit();
    await send(failing);
    const rejected = await call({ action: "reviewResult", result: await resultFor(failing, { verdict: "fail", blockingFindings: 2 }) }, reviewer);
    expect(rejected.body).toMatchObject({ activated: false, reason: "The code review found a blocking problem." });
    expect(await activity()).toContain("Code review found a problem in version 1.0.1");
    // A rebuild clears the version's review but not its history. Another repository's late review stays out,
    // and a version with no manifest has a plain name.
    await send(failing);
    expect((await version(failing)).review).toBeNull();
    const foreign = db.doc(`cmsPluginVersions/${PLUGIN}-${commit()}`);
    await foreign.set({ pluginId: PLUGIN, repositoryId: -1, manifest: null });
    const log = fields => db.collection("admin_logs").add({ at: "2099-01-01T00:00:00Z", ...fields });
    const added = await Promise.all([
      log({ action: "plugin.version.review", target: foreign.path, after: { verdict: "pass" } }),
      log({ action: "plugin.version.activate", target: `cmsPlugins/${PLUGIN}`, after: { activeVersionId: foreign.id } })]);
    const rows = await activity();
    expect(rows[0]).toBe("Updated to another version");
    expect(rows).toContain("Code review found a problem in version 1.0.1");
    expect(rows).not.toContain("Code review passed for another version");
    await Promise.all([foreign, ...added].map(ref => ref.delete()));

    const late = commit();
    const bytes = archive({ value: 4.3 });
    await send(late, bytes);
    const { jobId } = await resultFor(late);
    stored.set(`plugins/${PLUGIN}/${sha256(bytes)}.tgz`, archive({ value: 4.4 }));
    expect((await call({ action: "reviewArchive", jobId }, reviewer)).status).toBe(409);
    offset = 49 * 3_600_000;
    try {
      const expired = await call({ action: "reviewResult", result: await resultFor(late) }, reviewer);
      expect(expired.status).toBe(409);
      expect(expired.body.error).toMatch(/expired/);
    } finally { offset = 0; }
    expect((await plugin()).activeVersionId).toBe(before);
  });

  it("lists live jobs past expired and replaced ones", async () => {
    const expired = new Date(Date.now() - 3_600_000).toISOString();
    await Promise.all(Array.from({ length: 51 }, (_, index) => db.doc(`cmsPluginReviewJobs/--expired-synthetic-job-${String(index).padStart(4, "0")}`)
      .set({ id: `expired-synthetic-job-${index}`, plugin: PLUGIN, baseCommit: BASE, commit: commit(), digest: "f".repeat(64),
        createdAt: expired, expiresAt: expired, state: "open" })));
    const sha = commit();
    await send(sha);
    const replaced = (await version(sha)).reviewJobId;
    await send(sha);
    const live = (await version(sha)).reviewJobId;
    expect((await db.doc(`cmsPluginReviewJobs/${replaced}`).get()).data().state).toBe("replaced");
    const ids = (await call({ action: "reviewJobs" }, reviewer)).body.jobs.map(job => job.id);
    expect(ids).toContain(live);
    expect(ids).not.toContain(replaced);
  });

  it("holds a version with one more permission for an admin, who can activate and roll back", async () => {
    const before = await plugin();
    const sha = commit();
    await send(sha, archive({ permissions: ["datasets:connect", "datasets:read"] }));
    const waited = await call({ action: "reviewResult", result: await resultFor(sha) }, reviewer);
    expect(waited.body).toMatchObject({ activated: false });
    expect(waited.body.reason).toMatch(/Waits for an admin: .*datasets:read/);
    const request = { action: "activate", pluginId: PLUGIN, versionId: `${PLUGIN}-${sha}`, baseVersion: (await plugin()).version };
    expect((await call(request, contributor)).status).toBe(403);
    const activated = await call(request);
    expect(activated.status, activated.body.error).toBe(200);
    expect(activated.body.plugin).toMatchObject({ activeVersionId: `${PLUGIN}-${sha}`, previousVersionId: before.activeVersionId });
    // The plugin page names the version that a rollback brings back.
    const shown = (await call({ action: "status", pluginId: PLUGIN })).body.previousVersion;
    expect(shown).toEqual({ version: "1.0.1", accessIncrease: [], losesCharts: false });
    // The rollback target keeps the record it was reviewed with.
    const rebuilt = await send(before.activeVersionId.slice(PLUGIN.length + 1), archive({ value: 99 }));
    expect(rebuilt.status).toBe(409);
    expect(await version(before.activeVersionId.slice(PLUGIN.length + 1))).toMatchObject({ review: { verdict: "pass" }, build: { passed: true } });
    const rolled = await call({ action: "rollback", pluginId: PLUGIN, baseVersion: activated.body.plugin.version });
    expect(rolled.status, rolled.body.error).toBe(200);
    expect(rolled.body.plugin.activeVersionId).toBe(before.activeVersionId);
    expect((await audits("plugin.version.rollback")).filter(row => row.target === `cmsPlugins/${PLUGIN}`)).toHaveLength(1);
    // The plugin page names each step of the update, newest first.
    expect((await activity()).slice(0, 3)).toEqual(
      ["Returned to version 1.0.1", "Updated to version 1.0.1", "Code review passed for version 1.0.1"]);
    // After a removal and a new install under the same id, the old install's versions and reviews stay out.
    const { installedAt } = await plugin();
    await db.doc(`cmsPlugins/${PLUGIN}`).update({ installedAt: now() });
    expect((await activity()).filter(label => label.includes("version"))).toEqual([]);
    await db.doc(`cmsPlugins/${PLUGIN}`).update({ installedAt });

    // Install is the first approval only: a new commit comes through intake, its checks and its review.
    const pinned = commit();
    github[`https://raw.githubusercontent.com/${REPOSITORY}/${pinned}/boardwalk-plugin.json`] = manifest();
    github[`https://raw.githubusercontent.com/${REPOSITORY}/${pinned}/schemas/electricity.json`] = schema;
    const reinstall = await call({ action: "install", repository: REPOSITORY, commit: pinned, repositoryId: 4343, screenAudience: "admin", authorProvider: "claude", baseVersion: rolled.body.plugin.version });
    expect(reinstall.status).toBe(409);
    expect((await plugin()).activeVersionId).toBe(before.activeVersionId);
  });

  it("refuses a build from a repository that took over the approved name", async () => {
    const sha = commit();
    github[`https://api.github.com/repos/${REPOSITORY}`] = { id: 9999, full_name: REPOSITORY, default_branch: "main" };
    try {
      const refused = await send(sha);
      expect(refused.status).toBe(409);
      expect(await version(sha)).toBeUndefined();
    } finally { github[`https://api.github.com/repos/${REPOSITORY}`] = { id: 4343, full_name: REPOSITORY, default_branch: "main" }; }
  });
});

describe("plugin screens", () => {
  const screenManifest = { ...manifest(["datasets:connect", "datasets:read", "screens"]),
    screens: [{ id: "editor", title: "Prices", entry: "screens/editor.html", icon: "file" }] };
  const page = "<!doctype html><title>Prices</title>";
  const bytes = gzipSync(tar({ "./screens/editor.html": page }));
  const digest = sha256(bytes);
  const id = "screen-demo";
  let filesOrigin;
  const file = async (body, edge = "synthetic-edge") => {
    const response = await fetch(filesOrigin, { method: "POST", headers: { "Content-Type": "application/json", "x-njpbs-cms-edge": edge }, body: JSON.stringify(body) });
    return { status: response.status, text: await response.text() };
  };
  const screensFor = async actor => (await call({ action: "screens" }, actor)).body.plugins.filter(item => item.id === id);
  beforeAll(async () => {
    filesOrigin = await serve(pluginFiles.createPluginFileHandler({ store }));
    stored.set(`plugins/${id}/${digest}.tgz`, bytes);
    await db.doc(`cmsPluginVersions/${id}-${BASE}`).set({ pluginId: id, commit: BASE, manifest: { ...screenManifest, id }, build: { digest, passed: true } });
    await db.doc(`cmsPlugins/${id}`).set({ id, name: "Screen demo", activeVersionId: `${id}-${BASE}`, enabled: true, screenAudience: "editor", version: 1 });
  });
  afterAll(() => db.doc(`cmsPlugins/${id}`).delete());

  it("lists a built screen only to staff at the chosen level, and only while the plugin is on", async () => {
    expect(await screensFor(adminAccount)).toEqual([{ id, name: "Screen demo", version: "1.0.1", hostApi: "2026-12", digest,
      permissions: screenManifest.permissions, screens: screenManifest.screens, datasets: [{ key: "electricity", title: "Electricity price", datasetId: null }] }]);
    expect(await screensFor(contributor)).toEqual([]);
    await db.doc(`cmsPlugins/${id}`).update({ screenAudience: "contributor" });
    expect(await screensFor(contributor)).toHaveLength(1);
    await db.doc(`cmsPlugins/${id}`).update({ enabled: false });
    expect(await screensFor(adminAccount)).toEqual([]);
    await db.doc(`cmsPlugins/${id}`).update({ enabled: true });
  });
  it("leaves out an installed version that host intake never built", async () => {
    const ref = db.doc(`cmsPluginVersions/${id}-${BASE}`);
    const { build } = (await ref.get()).data();
    await ref.update({ build: admin.firestore.FieldValue.delete() });
    expect(await screensFor(adminAccount)).toEqual([]);
    await ref.update({ build });
  });
  it("serves files of the active build of an enabled plugin to the edge only", async () => {
    const wanted = { plugin: id, digest, path: "screens/editor.html" };
    expect(await file(wanted)).toEqual({ status: 200, text: page });
    expect((await file(wanted, "wrong")).status).toBe(403);
    for (const change of [{ path: "../boardwalk-plugin.json" }, { path: "missing.js" }, { digest: "0".repeat(64) }, { plugin: PLUGIN }, { plugin: "../x" }, { path: 4 }])
      expect((await file({ ...wanted, ...change })).status).toBe(404);
    await db.doc(`cmsPlugins/${id}`).update({ enabled: false });
    expect((await file(wanted)).status).toBe(404);
    await db.doc(`cmsPlugins/${id}`).update({ enabled: true });
  });
  it("reads an archive once for files asked for together, and again after a failed read", async () => {
    const read = vi.fn(store.read);
    read.mockRejectedValueOnce(new Error("storage offline"));
    const own = await serve(pluginFiles.createPluginFileHandler({ store: { ...store, read } }));
    const ask = async () => (await fetch(own, { method: "POST", headers: { "Content-Type": "application/json", "x-njpbs-cms-edge": "synthetic-edge" },
      body: JSON.stringify({ plugin: id, digest, path: "screens/editor.html" }) })).status;
    expect(await ask()).toBe(503);
    expect(await Promise.all([ask(), ask(), ask(), ask()])).toEqual([200, 200, 200, 200]);
    expect(read).toHaveBeenCalledTimes(2);
  });
});

describe("plugin embeds", () => {
  const id = "embed-demo";
  const datasetId = "embed-demo-data";
  const html = "<!doctype html><title>Price</title><link rel=stylesheet href=number.css><p>{{electricity:value}} on {{electricity:$approvedOn}}</p>";
  const embeds = [{ id: "price", title: "Price", entry: "embeds/number.html", datasets: ["electricity"], scripted: false },
    { id: "live", title: "Live", entry: "embeds/number.html", datasets: ["electricity"], scripted: true },
    { id: "large", title: "Large", entry: "embeds/large.html", datasets: ["electricity"], scripted: false },
    { id: "grows", title: "Grows", entry: "embeds/grows.html", datasets: ["electricity"], scripted: false },
    { id: "two", title: "Two", entry: "embeds/number.html", datasets: ["electricity", "gas"], scripted: false }];
  const bytes = gzipSync(tar({ "./embeds/number.html": html, "./embeds/number.css": "p{}", "./embeds/sub/a.svg": "<svg/>", "./screens/secret.css": "x{}",
    "./embeds/big.css": "a".repeat(1024 * 1024 + 1), "./embeds/large.html": "a".repeat(1024 * 1024 + 1),
    "./embeds/grows.html": "{{electricity:chartText}}".repeat(30_000) }));
  const digest = sha256(bytes);
  const pluginRef = db.doc(`cmsPlugins/${id}`);
  const versionRef = db.doc(`cmsPluginVersions/${id}-${BASE}`);
  const connection = pluginConnections.connectionRef(db, id, "electricity");
  const dataset = db.doc(`cmsDatasets/${datasetId}`);
  const revision = dataset.collection("releases").doc("r1").collection("revisions").doc("1");
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  let embedOrigin;
  const ask = async (change = {}, edge = "synthetic-edge") => {
    const response = await fetch(embedOrigin, { method: "POST", headers: { "Content-Type": "application/json", "x-njpbs-cms-edge": edge },
      body: JSON.stringify({ mode: "plugin-embed-v1", request: { plugin: id, embed: "price", datasetId, file: null, ...change } }) });
    return { status: response.status, ...(response.status === 200 ? await response.json() : {}) };
  };
  /** Runs one check with a changed record, then restores the record. */
  const changed = async (ref, patch, check) => {
    const before = (await ref.get()).data();
    await ref.update(patch);
    try { await check(); } finally { await ref.set(before); }
  };
  beforeAll(async () => {
    embedOrigin = await serve(pluginFiles.createPluginFileHandler({ store }));
    stored.set(`plugins/${id}/${digest}.tgz`, bytes);
    await versionRef.set({ pluginId: id, commit: BASE, manifest: { ...manifest(["datasets:connect", "embeds"]), id, embeds }, schemas: {}, build: { digest, passed: true } });
    await pluginRef.set({ id, name: "Embed demo", activeVersionId: `${id}-${BASE}`, enabled: true, version: 1 });
    await connection.set({ pluginId: id, datasetKey: "electricity", config: { datasetId }, configRevision: 2, authorizedConfigRevision: 2 });
    const release = datasetRelease();
    const approved = fingerprint(release);
    await dataset.set({ title: "Embed data", archived: false, approvedReleaseId: "r1", publishedUseCount: 1, version: 1 });
    await dataset.collection("releases").doc("r1").set({ approvedRevision: 1, approvedDigest: approved });
    await revision.set({ release, datasetId, releaseId: "r1", revision: 1, digest: approved, shownPublicly: true, approvedBy: "staff-1", approvedAt: "2026-10-20T14:00:00.000Z" });
  });
  afterAll(async () => { log.mockRestore(); await Promise.all([pluginRef.delete(), versionRef.delete(), connection.delete(), db.recursiveDelete(dataset)]); });

  it("puts the approved values into the active build's page, for the edge only", async () => {
    expect(await ask()).toEqual({ status: 200, kind: "page", html: html.replace("{{electricity:value}}", "4.2").replace("{{electricity:$approvedOn}}", "2026-10-20") });
    expect((await ask({}, "wrong")).status).toBe(403);
    expect((await ask({ file: "../screens/secret.css" })).status).toBe(400);
    expect((await ask({ plugin: "../x" })).status).toBe(400);
  });
  it("lists each embed for staff with its dataset or the reason it cannot be placed", async () => {
    const listed = async () => {
      const reply = await call({ action: "embeds" }, contributor);
      expect(reply.status, reply.body.error).toBe(200);
      return Object.fromEntries(reply.body.embeds.filter((embed) => embed.plugin === id).map((embed) => [embed.id, embed]));
    };
    const found = await listed();
    expect(found.price).toEqual({ plugin: id, pluginName: "Embed demo", id: "price", title: "Price", entry: "embeds/number.html", digest,
      datasetKey: "electricity", datasetId, problem: null });
    expect(found.live).toMatchObject({ datasetId: null, problem: "scripts" });
    expect(found.two).toMatchObject({ datasetId: null, problem: "datasets" });
    await changed(connection, { authorizedConfigRevision: 1 }, async () =>
      expect((await listed()).price).toMatchObject({ datasetId: null, problem: "feed" }));
    await changed(versionRef, { build: admin.firestore.FieldValue.delete() }, async () =>
      expect((await listed()).price).toMatchObject({ digest: null, datasetId: null, problem: "build" }));
    await changed(pluginRef, { enabled: false }, async () => expect(await listed()).toEqual({}));
    expect((await call({ action: "embeds", pluginId: id })).status).toBe(400);
  });
  it("serves the files in the page's own folder only", async () => {
    expect(await ask({ file: "number.css" })).toEqual({ status: 200, kind: "file", base64: Buffer.from("p{}").toString("base64") });
    expect((await ask({ file: "sub/a.svg" })).kind).toBe("file");
    for (const file of ["secret.css", "screens/secret.css", "big.css"]) expect((await ask({ file })).kind).toBe("missing");
    await changed(pluginRef, { enabled: false }, async () => expect((await ask({ file: "number.css" })).kind).toBe("missing"));
  });
  it("gives only the public approved data when the plugin may not draw it", async () => {
    const figure = async (change) => {
      const reply = await ask(change);
      expect(reply.kind).toBe("figure");
      expect(reply.projection).toMatchObject({ datasetId, releaseId: "r1", revision: 1 });
      expect(JSON.stringify(reply)).not.toMatch(/Synthetic rights fixture|staff-1|<p>/);
    };
    await changed(pluginRef, { enabled: false }, figure);
    await changed(pluginRef, { activeVersionId: "none" }, figure);
    await changed(versionRef, { build: admin.firestore.FieldValue.delete() }, figure);
    await changed(versionRef, { "build.digest": "0".repeat(64) }, figure);
    await changed(connection, { authorizedConfigRevision: 1 }, figure);
    await changed(connection, { "config.datasetId": "another" }, figure);
    for (const embed of ["live", "two", "large", "grows", "removed"]) await figure({ embed });
    await figure({ plugin: "never-installed" });
  });
  it("follows a return to the previous version and back, with the approved data in place throughout", async () => {
    const earlier = db.doc(`cmsPluginVersions/${id}-${"e".repeat(40)}`);
    const { manifest: current, ...rest } = (await versionRef.get()).data();
    await earlier.set({ ...rest, commit: "e".repeat(40), manifest: { ...current, version: "1.0.0", embeds: [] } });
    try {
      await changed(pluginRef, { previousVersionId: earlier.id }, async () => {
        expect((await ask()).kind).toBe("page");
        const shown = async () => {
          const reply = await call({ action: "status", pluginId: id });
          expect(reply.status, reply.body.error).toBe(200);
          return { drawsCharts: reply.body.activeVersion.drawsCharts, previousVersion: reply.body.previousVersion };
        };
        const back = (baseVersion, who) => call({ action: "rollback", pluginId: id, baseVersion }, who);
        expect((await back(1, contributor)).status).toBe(403);
        expect(await shown()).toEqual({ drawsCharts: true, previousVersion: { version: "1.0.0", accessIncrease: [], losesCharts: true } });
        const [price, , ...others] = embeds.filter((embed) => embed.id !== "two");
        for (const [patch, view] of [
          [{ "manifest.embeds": [price, ...others] }, { accessIncrease: [], losesCharts: false }],
          [{ "manifest.embeds": [price, ...others], build: admin.firestore.FieldValue.delete() }, { accessIncrease: [], losesCharts: true }],
          [{ "manifest.embeds": [{ ...price, scripted: true }, ...others] }, { accessIncrease: ["scripted embed price"], losesCharts: true }],
          [{ "manifest.embeds": [{ ...price, datasets: ["gas"] }, ...others] }, { accessIncrease: [], losesCharts: true }],
          [{ "manifest.embeds": [price, ...others], "manifest.secrets": ["FEED_KEY"], "manifest.datasets": [...current.datasets, { ...current.datasets[0], key: "gas" }] },
            { accessIncrease: ["dataset gas", "secret FEED_KEY"], losesCharts: false }],
        ]) await changed(earlier, patch, async () => expect((await shown()).previousVersion).toEqual({ version: "1.0.0", ...view }));
        const returned = await back(1);
        expect(returned.status, returned.body.error).toBe(200);
        expect(returned.body.plugin).toMatchObject({ activeVersionId: earlier.id, previousVersionId: versionRef.id, version: 2 });
        expect(await ask()).toMatchObject({ kind: "figure", projection: { datasetId, releaseId: "r1" } });
        // From here a return would add the scripts of `live`, and no chart is there to lose.
        expect(await shown()).toEqual({ drawsCharts: false,
          previousVersion: { version: current.version, accessIncrease: ["scripted embed live"], losesCharts: false } });
        // A second admin whose page still shows the old version changes nothing.
        expect((await back(1)).status).toBe(409);
        expect((await back(2)).status).toBe(200);
        expect((await ask()).kind).toBe("page");
      });
    } finally { await earlier.delete(); }
  });
  it("shows nothing of a dataset that readers may not see", async () => {
    await changed(revision, { shownPublicly: false }, async () => expect(await ask()).toEqual({ status: 200, kind: "missing" }));
    await changed(dataset, { publishedUseCount: 0 }, async () => expect(await ask()).toEqual({ status: 200, kind: "missing" }));
    await changed(dataset, { approvedReleaseId: null }, async () => expect(await ask()).toEqual({ status: 200, kind: "missing" }));
    await changed(dataset, { archived: true }, async () => expect(await ask()).toEqual({ status: 200, kind: "gone" }));
    expect(await ask({ datasetId: "unknown" })).toEqual({ status: 200, kind: "missing" });
  });
});

describe("plugin updates from releases", () => {
  const API = `https://api.github.com/repos/${REPOSITORY}`;
  const RELEASES = `${API}/releases?per_page=100&page=1`;
  const release = (tag, publishedAt, patch = {}) => ({ tag_name: tag, name: tag, draft: false, prerelease: false, published_at: publishedAt, ...patch });
  const tagged = (tag, sha) => { github[`${API}/git/ref/tags/${tag}`] = { ref: `refs/tags/${tag}`, object: { type: "commit", sha } }; };
  const compared = (base, head, status) => {
    github[`${API}/compare/${base}...${head}?per_page=1`] = { status, ahead_by: status === "ahead" ? 1 : 0, behind_by: status === "behind" ? 1 : 0,
      base_commit: { sha: base }, merge_base_commit: { sha: status === "ahead" ? base : head } };
  };
  const activeCommit = async () => (await plugin()).activeVersionId.slice(PLUGIN.length + 1);
  const check = (actor = adminAccount) => call({ action: "checkUpdate", pluginId: PLUGIN }, actor);

  it("prefers a newer stable release and otherwise offers a newer prerelease from the approved repository", async () => {
    expect((await check(contributor)).status).toBe(403);
    github[RELEASES] = [];
    expect((await check()).body.update).toEqual({ state: "no-release", release: null, commit: null });

    const base = await activeCommit();
    const older = commit();
    const prerelease = commit();
    github[RELEASES] = [release("v0.9.0", "2026-10-01T00:00:00Z"), release("v2.0.0-rc.1", "2026-12-01T00:00:00Z", { prerelease: true })];
    tagged("v0.9.0", older);
    tagged("v2.0.0-rc.1", prerelease);
    compared(base, prerelease, "ahead");
    compared(base, older, "ahead");
    expect((await check()).body.update).toMatchObject({ state: "available", release: { tag: "v0.9.0", prerelease: false }, commit: older });
    compared(base, older, "behind");
    expect((await check()).body.update).toMatchObject({ state: "available", release: { tag: "v2.0.0-rc.1", prerelease: true }, commit: prerelease });
    tagged("v2.0.0-rc.1", base);
    expect((await check()).body.update).toMatchObject({ state: "current", release: { tag: "v2.0.0-rc.1" }, commit: base });
    github[RELEASES] = [release("v0.9.0", "2026-10-01T00:00:00Z")];
    expect((await check()).body.update).toMatchObject({ state: "not-ahead", release: { tag: "v0.9.0" }, commit: older });
    tagged("v0.9.0", base);
    expect((await check()).body.update).toMatchObject({ state: "current", commit: base });

    // A repository that took over the approved name is refused before any release is read.
    github[API] = { id: 9999, full_name: REPOSITORY, default_branch: "main" };
    try {
      expect(await check()).toMatchObject({ status: 409, body: { error: "This repository is not the one staff approved for the plugin." } });
    } finally { github[API] = { id: 4343, full_name: REPOSITORY, default_branch: "main" }; }
  });

  it("reviews the stored build of the announced release and applies it only by the reviewed digest", async () => {
    const base = await activeCommit();
    const next = commit();
    const bytes = archive({ permissions: ["datasets:connect", "datasets:read"] });
    expect((await send(next, bytes)).status).toBe(202);
    // One more permission: the review passes, and the version waits for an admin.
    expect((await call({ action: "reviewResult", result: await resultFor(next) }, reviewer)).body.activated).toBe(false);
    github[RELEASES] = [release("v1.1.0", "2026-12-02T00:00:00Z")];
    tagged("v1.1.0", next);
    compared(base, next, "ahead");

    const checked = await check();
    expect(checked.body.update).toMatchObject({ state: "available", release: { tag: "v1.1.0", prerelease: false }, commit: next });
    expect((await call({ action: "reviewUpdate", pluginId: PLUGIN, tag: "v1.1.0", commit: base })).status).toBe(409);
    expect((await call({ action: "reviewUpdate", pluginId: PLUGIN, tag: "v1.1.0", commit: next }, contributor)).status).toBe(403);
    const reviewed = await call({ action: "reviewUpdate", pluginId: PLUGIN, tag: "v1.1.0", commit: next });
    expect(reviewed.status, reviewed.body.error).toBe(200);
    expect(reviewed.body.review).toMatchObject({ source: "build", build: { state: "ready", reason: null }, versionId: `${PLUGIN}-${next}`,
      digest: sha256(bytes), baseVersion: (await plugin()).version, accessIncrease: ["permission datasets:read"],
      preview: { pluginId: PLUGIN, commit: next, manifest: { permissions: ["datasets:connect", "datasets:read"] } } });

    const apply = (fields, actor) => call({ action: "applyUpdate", pluginId: PLUGIN, versionId: `${PLUGIN}-${next}`, digest: sha256(bytes),
      baseVersion: reviewed.body.review.baseVersion, ...fields }, actor);
    expect((await apply({}, contributor)).status).toBe(403);
    expect(await apply({ digest: "e".repeat(64) })).toMatchObject({ status: 409, body: { error: "The build changed since you reviewed it. Review the update again." } });
    expect((await apply({ baseVersion: reviewed.body.review.baseVersion - 1 })).status).toBe(409);
    expect((await plugin()).activeVersionId).toBe(`${PLUGIN}-${base}`);
    const applied = await apply({});
    expect(applied.status, applied.body.error).toBe(200);
    expect(applied.body.plugin).toMatchObject({ activeVersionId: `${PLUGIN}-${next}`, previousVersionId: `${PLUGIN}-${base}` });
    expect((await check()).body.update).toMatchObject({ state: "current", commit: next });
  });

  it("shows the GitHub source of a release with no passing build, which cannot be applied", async () => {
    const base = await activeCommit();
    const unbuilt = commit();
    github[RELEASES] = [release("v1.2.0", "2026-12-03T00:00:00Z")];
    tagged("v1.2.0", unbuilt);
    compared(base, unbuilt, "ahead");
    github[`https://raw.githubusercontent.com/${REPOSITORY}/${unbuilt}/boardwalk-plugin.json`] = manifest();
    github[`https://raw.githubusercontent.com/${REPOSITORY}/${unbuilt}/schemas/electricity.json`] = schema;
    const reviewed = await call({ action: "reviewUpdate", pluginId: PLUGIN, tag: "v1.2.0", commit: unbuilt });
    expect(reviewed.status, reviewed.body.error).toBe(200);
    expect(reviewed.body.review).toMatchObject({ source: "github", build: { state: "none" }, digest: null, preview: { commit: unbuilt, pluginId: PLUGIN } });
    expect((await call({ action: "applyUpdate", pluginId: PLUGIN, versionId: `${PLUGIN}-${unbuilt}`, digest: "f".repeat(64),
      baseVersion: (await plugin()).version })).status).toBe(404);
    const start = { action: "startUpdateBuild", pluginId: PLUGIN, tag: "v1.2.0", commit: unbuilt };
    expect((await call(start, contributor)).status).toBe(403);
    expect((await call({ ...start, commit: base })).status).toBe(409);
    expect(dispatches).toHaveLength(0);
    const outcomes = await Promise.all([call(start), call(start)]);
    expect(outcomes.map(outcome => outcome.status).sort()).toEqual([200, 409]);
    expect(dispatches).toEqual([{ plugin: PLUGIN, repository: REPOSITORY, commit: unbuilt, request: expect.any(String) }]);
    const runsUrl = `https://api.github.com/repos/${HOST}/actions/workflows/plugin-intake.yml/runs?branch=main&event=repository_dispatch&per_page=30`;
    const unseenRequest = dispatches[0].request;
    github[runsUrl] = { workflow_runs: [] };
    expect((await call({ ...start, action: "reviewUpdate" })).body.review).toMatchObject({
      canStartBuild: true, run: { state: "notFound", url: null },
    });
    expect((await call(start)).status).toBe(200);
    const currentRequest = dispatches[1].request;
    expect(currentRequest).not.toBe(unseenRequest);
    github[runsUrl] = { workflow_runs: [
      { display_title: "Boardwalk intake unrelated", id: 12345, status: "completed", conclusion: "failure" },
      { display_title: `Boardwalk intake ${currentRequest}`, id: 9001, status: "in_progress" },
    ] };
    expect((await call({ ...start, action: "reviewUpdate" })).body.review).toMatchObject({
      canStartBuild: false, run: { state: "running", url: `https://github.com/${HOST}/actions/runs/9001` },
    });
    const bytes = archive({ value: 99 });
    const token = intakeToken({ event_name: "repository_dispatch" });
    expect((await send(unbuilt, bytes, { token, request: unseenRequest })).status).toBe(403);
    expect(await version(unbuilt)).toBeUndefined();
    // A matching request can record a failed build, but Boardwalk still will not apply it.
    expect((await send(unbuilt, bytes, { token, request: currentRequest })).body.passed).toBe(false);
    const anotherRun = intakeToken({ event_name: "repository_dispatch", run_id: "9002" });
    expect((await send(unbuilt, bytes, { token: anotherRun, request: currentRequest })).status).toBe(403);
    github[runsUrl] = { workflow_runs: [] };
    expect((await call({ ...start, action: "reviewUpdate" })).body.review).toMatchObject({
      source: "github", build: { state: "failed" }, canStartBuild: true,
      run: { state: "sent", url: `https://github.com/${HOST}/actions/runs/9001` },
    });
    expect((await plugin()).activeVersionId).toBe(`${PLUGIN}-${base}`);
  });

  it("stops a requested build once, refuses its late result, and lets a new build finish", async () => {
    const base = await activeCommit();
    const next = commit();
    github[RELEASES] = [release("v1.2.1", "2026-12-03T12:00:00Z")];
    tagged("v1.2.1", next);
    compared(base, next, "ahead");
    github[`https://raw.githubusercontent.com/${REPOSITORY}/${next}/boardwalk-plugin.json`] = manifest();
    github[`https://raw.githubusercontent.com/${REPOSITORY}/${next}/schemas/electricity.json`] = schema;
    const runsUrl = `https://api.github.com/repos/${HOST}/actions/workflows/plugin-intake.yml/runs?branch=main&event=repository_dispatch&per_page=30`;
    const release121 = { pluginId: PLUGIN, tag: "v1.2.1", commit: next };
    const stop = { action: "stopUpdateBuild", pluginId: PLUGIN, commit: next, buildRequest: "00000000-0000-4000-8000-000000000000" };
    const review = async () => (await call({ ...release121, action: "reviewUpdate" })).body.review;
    const request = async () => (await db.doc(`cmsPlugins/${PLUGIN}/intakeRequests/${next}`).get()).data();
    const token = intakeToken({ event_name: "repository_dispatch" });
    const stopRows = async () => (await audits("plugin.version.build.stop")).filter(row => row.after.commit === next);

    expect(await call(stop)).toMatchObject({ status: 409, body: { error: "No build of this release is running." } });
    expect((await call({ ...release121, action: "startUpdateBuild" })).status).toBe(200);
    const first = dispatches.at(-1).request;
    github[runsUrl] = { workflow_runs: [{ display_title: `Boardwalk intake ${first}`, id: 9101, status: "in_progress" }] };
    expect(await review()).toMatchObject({ canStartBuild: false, canStopBuild: true, run: { state: "running" } });

    const changed = { status: 409, body: { error: "This build changed. Check its status." } };
    expect(await call(stop)).toMatchObject(changed);
    stop.buildRequest = (await review()).run.request;
    expect(stop.buildRequest).toBe(first);
    expect((await call(stop, contributor)).status).toBe(403);
    expect((await request()).state).toBe("requested");
    const outcomes = await Promise.all([call(stop), call(stop), call(stop)]);
    expect(outcomes.map(outcome => [outcome.status, outcome.body.run])).toEqual(Array(3).fill([200, { state: "stopped", url: null, request: first }]));
    expect(stops).toEqual([{ plugin: PLUGIN, request: first }]);
    expect(await stopRows()).toHaveLength(1);
    // The run may end after the stop. Its archive leaves no version behind.
    expect((await send(next, archive(), { token, request: first })).status).toBe(403);
    expect(await version(next)).toBeUndefined();
    expect(await review()).toMatchObject({ canStartBuild: true, canStopBuild: false, build: { state: "none" }, run: { state: "stopped" } });

    // A build that fails its file checks names the files, and can be started again.
    expect((await call({ ...release121, action: "startUpdateBuild" })).status).toBe(200);
    const second = dispatches.at(-1).request;
    expect(second).not.toBe(first);
    expect((await send(next, archive(), { token, request: first })).status).toBe(403);
    // A slow stop of the first build leaves the second one alone.
    expect(await call(stop)).toMatchObject(changed);
    expect(await request()).toMatchObject({ id: second, state: "requested" });
    stop.buildRequest = second;
    expect((await send(next, archive({ value: 99 }), { token, request: second })).body.passed).toBe(false);
    expect(await call(stop)).toMatchObject({ status: 409, body: { error: "Boardwalk already received this build. Check its status." } });
    expect(await review()).toMatchObject({ canStartBuild: true, canStopBuild: false, build: { state: "failed" },
      problems: [{ path: "samples/electricity.json", message: expect.stringContaining("50") }] });

    expect((await call({ ...release121, action: "startUpdateBuild" })).status).toBe(200);
    const third = dispatches.at(-1).request;
    const finished = await send(next, archive(), { token: intakeToken({ event_name: "repository_dispatch", run_id: "9103" }), request: third });
    expect(finished.body, finished.body.error).toMatchObject({ passed: true });
    expect(await review()).toMatchObject({ build: { state: "reviewing" }, run: null, canStartBuild: false, canStopBuild: false, problems: [] });
    expect(stops).toHaveLength(1);

    // Another version became active after this build passed: staff see a new build that has not started.
    await db.doc(`cmsPluginVersions/${PLUGIN}-${next}`).update({ review: { verdict: "pass" }, "build.baseVersionId": "older" });
    expect(await review()).toMatchObject({ build: { state: "stale" }, run: null, canStartBuild: true, canStopBuild: false });
  });

  it("lets a reinstall from another repository start its build at a commit the removed install built", async () => {
    const base = await activeCommit();
    const shared = commit();
    github[RELEASES] = [release("v1.3.0", "2026-12-04T00:00:00Z")];
    tagged("v1.3.0", shared);
    compared(base, shared, "ahead");
    github[`https://raw.githubusercontent.com/${REPOSITORY}/${shared}/boardwalk-plugin.json`] = manifest();
    github[`https://raw.githubusercontent.com/${REPOSITORY}/${shared}/schemas/electricity.json`] = schema;
    // The old repository built and reviewed this commit through Boardwalk.
    const oldRequest = { id: randomUUID(), state: "requested", runId: 4242 };
    await db.doc(`cmsPluginVersions/${PLUGIN}-${shared}`).set({ schemaVersion: 1, pluginId: PLUGIN, commit: shared, repositoryId: 4343,
      build: { passed: true, baseVersionId: `${PLUGIN}-${base}`, accessIncrease: false }, review: { verdict: "pass" } });
    await db.doc(`cmsPlugins/${PLUGIN}/intakeRequests/${shared}`).set(oldRequest);
    const removed = await call({ action: "remove", pluginId: PLUGIN, baseVersion: (await plugin()).version });
    expect(removed.status, removed.body.error).toBe(200);
    expect((await db.doc(`cmsPlugins/${PLUGIN}/intakeRequests/${shared}`).get()).exists).toBe(false);
    expect((await db.doc(`cmsPluginRemovals/${removed.body.removed.removalId}/intakeRequests/${shared}`).get()).data()).toEqual(oldRequest);

    // The same id, installed again from a repository with another id at the same base.
    github[API] = { id: 5454, full_name: REPOSITORY, default_branch: "main" };
    try {
      await db.doc(`cmsPluginVersions/${PLUGIN}-${base}`).update({ repositoryId: 5454 });
      await db.doc(`cmsPlugins/${PLUGIN}`).set({ schemaVersion: 1, id: PLUGIN, name: "Intake demo", repository: REPOSITORY, repositoryId: 5454,
        defaultBranch: "main", activeVersionId: `${PLUGIN}-${base}`, previousVersionId: null, requireVersionApproval: false, enabled: true,
        version: 1, installedAt: now(), installedBy: adminAccount.uid, updatedAt: now(), updatedBy: adminAccount.uid });
      const reviewed = await call({ action: "reviewUpdate", pluginId: PLUGIN, tag: "v1.3.0", commit: shared });
      expect(reviewed.body.review, reviewed.body.error).toMatchObject({ build: { state: "none" } });
      const sent = dispatches.length;
      const started = await call({ action: "startUpdateBuild", pluginId: PLUGIN, tag: "v1.3.0", commit: shared });
      expect(started.status, started.body.error).toBe(200);
      expect(dispatches).toHaveLength(sent + 1);
    } finally { github[API] = { id: 4343, full_name: REPOSITORY, default_branch: "main" }; }
  });
});
