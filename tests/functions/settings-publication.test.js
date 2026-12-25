import editorRecheck from "../../functions/lib/publication-recheck.js";
import listContent from "../../functions/list-content.js";
import { clearEmulatorFirestore, isolatedFirestore } from "../helpers/emulator-firestore.js";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { FieldValue, Query, Timestamp } from "firebase-admin/firestore";
import "../../functions/lib/firebase.js";
import settings from "../../functions/settings.js";
import legacyPublish from "../../functions/publish.js";
import publication from "../../functions/lib/settings-publication.js";
import context from "../../functions/lib/public-context-revision.js";
import deployment from "../../functions/lib/public-deployment.js";
import aggregatePublication from "../../functions/lib/public-context-publication.js";
import confirmation from "../../functions/no-build-post-confirmation.js";
import { DEFAULT_SITE_NAVIGATION, DEFAULT_PUBLIC_SITE_CHROME_SETTINGS, DEFAULT_PUBLIC_HOMEPAGE_BANNER_SETTINGS } from "../../packages/content-core/src/cms-settings";
const db = isolatedFirestore("settings-publication.test.js");

const sha = "a".repeat(40);
const actor = { uid: "settings-fixture", principal: { id: "settings-fixture", grants: [{ role: "admin" }] } };
const fixtures = {
  "site-navigation": DEFAULT_SITE_NAVIGATION,
  "public-site-chrome": DEFAULT_PUBLIC_SITE_CHROME_SETTINGS,
  "public-homepage-banner": DEFAULT_PUBLIC_HOMEPAGE_BANNER_SETTINGS,
};
const log = { error: vi.fn(), warn: vi.fn() };
const deps = () => ({ firestore: db, requirePrincipalFn: async () => actor, log });
async function call(handler, body) {
  const response = { code: 200, headersSent: false, set() {}, status(code) { this.code = code; return this; },
    json(body) { this.body = body; this.headersSent = true; return this; } };
  await handler({ method: "POST", body, rawBody: Buffer.from(JSON.stringify(body)), headers: { "content-type": "application/json" } }, response);
  return response;
}
const publish = (id, baseVersion) => call(settings.createCmsPublishSettingsHandler(deps()), {
  id, baseVersion, publicationTransport: "public-context-no-build-v1",
});
const get = id => call(settings.createCmsGetSettingsHandler(deps()), { id });
const queues = () => db.collection("cmsPublishQueue").get();
const currentRevision = async () => (await db.doc(context.PUBLIC_CONTEXT_PATH).get()).data().revision;

async function verifyAggregate(receipt, release = sha) {
  const runtime = { owner: "cloudflare", release };
  const ref = db.doc(`cmsPublishQueue/${receipt.queueId}`);
  const batch = db.batch();
  for (const output of aggregatePublication.OUTPUTS) {
    const stateRef = db.doc(`cmsBackgroundOutputs/${output}`);
    const state = (await stateRef.get()).data();
    batch.update(stateRef, { status: "verified", receipt: { rendererSha: release, revision: state.revision,
      contextDigest: receipt.contextDigest, verifiedAt: Date.now(), digest: "d".repeat(64), routeSetDigest: "e".repeat(64) } });
  }
  batch.set(ref.collection("backgroundPreparation").doc(receipt.contextDigest), { schemaVersion: 1, runtime,
    contextDigest: receipt.contextDigest, status: "verified", preparedDigest: "f".repeat(64), admissionRevision: null,
    reservation: { commitSha: release, buildBatchId: "fixture", generation: 1, cutoffAt: Timestamp.now() } });
  await batch.commit();
  expect(await aggregatePublication.settlePublicContext({ firestore: db, operationId: receipt.queueId, runtime })).toBe(true);
}

async function retryState(queueId) {
  const collections = ["cmsSettings", "cmsPublishQueue", "cmsBackgroundOutputs", "cmsVersionHistory", "admin_logs",
    `cmsPublishQueue/${queueId}/backgroundOutputs`, `cmsPublishQueue/${queueId}/backgroundPreparation`];
  const groups = await Promise.all(collections.map(path => db.collection(path).get()));
  const system = await db.getAll(db.doc("system/publicDeployment"), db.doc(context.PUBLIC_CONTEXT_PATH),
    db.doc(aggregatePublication.CURRENT_PATH), db.doc("system/cmsPublicationRuntime"));
  return [...groups.flatMap(group => group.docs), ...system].map(row => ({
    path: row.ref.path, data: row.data(), updateTime: row.updateTime,
  })).sort((a, b) => a.path.localeCompare(b.path));
}

beforeAll(() => {
  if (!/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? "") ||
      !/^demo-njpbs(?:-[a-z0-9-]+)?$/.test(process.env.GCLOUD_PROJECT ?? "")) throw new Error("Use a local demo Firestore emulator");
});
beforeEach(async () => {
  vi.clearAllMocks();
  await clearEmulatorFirestore(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${process.env.GCLOUD_PROJECT}/databases/(default)/documents`, { method: "DELETE" }, db);
  await db.doc("system/staffAccessActivation").set({ schema: 1, state: "active", cleanScan: true });
  await db.doc(`users/${actor.uid}`).set({ accessTier: "admin", active: true });
  await db.doc("system/publicDeployment").set({ ...deployment.initialPublicDeploymentPointer(), activeGeneration: 1,
    activeCommitSha: sha, activeDeploymentId: "fixture-deployment", lastReservedGeneration: 1,
    newestEligibleGeneration: 1, newestEligibleBuildBatchId: "fixture-build", mediaLifecycleReady: true });
  await db.doc("system/cmsPublicationRuntime").set({ schemaVersion: 1, phase: "ready", commitSha: sha,
    serializerId: "node-compute", cloud: { phase: "ready", commitSha: sha, serializerId: "cloudflare-publisher" } });
  await db.doc(context.PUBLIC_CONTEXT_PATH).set({ schemaVersion: 1, revision: 1 });
  for (const [id, values] of Object.entries(fixtures)) {
    await db.doc(`cmsSettings/${id}`).set({ schemaVersion: 1, values, version: 1 });
  }
});

describe("atomic public settings acceptance", () => {
  it.each(["ready", "paused", "starting"].flatMap(phase => Object.keys(fixtures).map(id => ({ phase, id }))))(
    "publishes $id through the ready cloud pin while the primary publisher is $phase", async ({ phase, id }) => {
      await db.doc("system/cmsPublicationRuntime").update({ phase });
      await db.doc("system/publicDeployment/controls/serializer").set({ schemaVersion: 1, enabled: false });
      const result = await publish(id, 1);
      expect(result.code, JSON.stringify(result.body)).toBe(200);
      expect(result.body.publication).toMatchObject({ status: "pending", transport: "public-context-no-build-v1", rendererSha: sha });
      expect((await db.doc(`cmsPublishQueue/${result.body.publication.queueId}`).get()).data().runtime)
        .toEqual({ owner: "cloudflare", release: sha });
      expect((await db.doc("system/cmsPublicationRuntime").get()).data().phase).toBe(phase);
    });
  it.each(Object.keys(fixtures))("refuses an unmarked %s publish before any publication write", async id => {
    const before = (await db.doc(`cmsSettings/${id}`).get()).data();
    const result = await call(settings.createCmsPublishSettingsHandler(deps()), { id, baseVersion: 1 });
    expect(result.code).toBe(409);
    expect(result.body).toEqual({ code: "settings_publication_client_outdated",
      error: "Boardwalk was updated. Reload this page, then publish again." });
    expect((await db.doc(`cmsSettings/${id}`).get()).data()).toEqual(before);
    expect(await currentRevision()).toBe(1);
    expect((await queues()).size).toBe(0);
    expect((await db.collection("admin_logs").get()).size).toBe(0);
    expect((await db.collection("cmsVersionHistory").get()).size).toBe(0);
    expect((await db.doc(`cmsSettings/${id}/mediaUsage/published`).get()).exists).toBe(false);
  });
  it.each(Object.keys(fixtures))("accepts %s and its exact cloud work together", async id => {
    const result = await publish(id, 1);
    expect(result.code).toBe(200);
    expect(result.body.publication).toMatchObject({ status: "pending", transport: "public-context-no-build-v1",
      sourceVersion: 1, contextRevision: 2, rendererSha: sha, missingConsumers: publication.REQUIRED_CONSUMERS });
    const rows = await queues();
    expect(rows.size).toBe(1);
    expect(rows.docs[0].id).toBe(result.body.publication.queueId);
    expect(rows.docs[0].data()).toMatchObject({ transport: "public-context-no-build-v1", status: "pending",
      runtime: { owner: "cloudflare", release: sha }, changes: [],
      settingsPublication: { id, sourceVersion: 1, contextRevision: 2,
        snapshotDigest: createHash("sha256").update(JSON.stringify(result.body.settings.published)).digest("hex") } });
    expect(await currentRevision()).toBe(2);
    expect((await db.doc(`cmsSettings/${id}/mediaUsage/published`).get()).exists).toBe(true);
    expect((await db.collection("cmsVersionHistory").get()).size).toBe(1);
    expect((await db.collection("admin_logs").get()).size).toBe(1);
    for (const other of Object.keys(fixtures).filter(other => other !== id)) {
      expect((await db.doc(`cmsSettings/${other}`).get()).data()).not.toHaveProperty("published");
    }
  });

  it("replays a lost response after a later private draft without publishing it", async () => {
    const accepted = await publish("public-site-chrome", 1);
    expect(accepted.code).toBe(200);
    const draft = { ...fixtures["public-site-chrome"], newsletterLabel: "Private unsent label" };
    const saved = await call(settings.createCmsSaveSettingsHandler(deps()), {
      id: "public-site-chrome", baseVersion: 2, values: draft });
    expect(saved.code).toBe(200);
    expect(await currentRevision()).toBe(2);
    const replay = await publish("public-site-chrome", 1);
    expect(replay.code).toBe(200);
    expect(replay.body.changed).toBe(false);
    expect(replay.body.settings).toMatchObject({ version: 3, values: draft, published: accepted.body.settings.published });
    expect(replay.body.publication).toEqual(accepted.body.publication);
    expect((await queues()).size).toBe(1);
    expect(await currentRevision()).toBe(2);
    expect((await db.collection("cmsVersionHistory").get()).size).toBe(2);
  });

  it.each(Object.keys(fixtures))("refuses an old client's legacy %s queue retry without changing atomic acceptance", async id => {
    const accepted = await publish(id, 1);
    expect(accepted.code).toBe(200);
    const queueRef = db.doc(`cmsPublishQueue/${accepted.body.publication.queueId}`);
    const before = await queueRef.get();
    const dispatches = [];
    const result = await call(legacyPublish.createCmsPublishHandler({ ...deps(),
      log: { info() {}, warn() {}, error() {} },
      fetchImpl: async (...args) => { dispatches.push(args[0]); return { ok: true, status: 202 }; },
      assertPublishedMediaSafeFn: async () => {},
    }), { changes: [{ collection: "cmsSettings", id, sourceVersion: 1 }] });
    expect(result.code).toBe(409);
    expect(result.body).toEqual({ code: "settings_publication_client_outdated",
      error: "Boardwalk was updated. Reload this page, then publish again." });
    expect(dispatches).toEqual([]);
    expect((await queues()).size).toBe(1);
    const after = await queueRef.get();
    expect(after.data()).toEqual(before.data());
    expect(after.updateTime.isEqual(before.updateTime)).toBe(true);
    expect((await get(id)).body.settings).toEqual(accepted.body.settings);
    expect(await currentRevision()).toBe(2);
    expect((await db.collection("cmsVersionHistory").get()).size).toBe(1);
    expect((await db.collection("admin_logs").get()).size).toBe(1);
  });

  it("deduplicates the original request and the current unchanged saved version", async () => {
    const first = await publish("public-site-chrome", 1);
    expect(first.code).toBe(200);
    for (const version of [1, 2, 1]) {
      const replay = await publish("public-site-chrome", version);
      expect(replay.code).toBe(200);
      expect(replay.body.publication).toEqual(first.body.publication);
    }
    expect((await queues()).size).toBe(1);
    expect((await db.collection("admin_logs").get()).size).toBe(1);
    expect(await currentRevision()).toBe(2);
  });

  it("keeps a settings acceptance compatible with the retained pure-context guard", async () => {
    const accepted = await publish("public-site-chrome", 1);
    expect(accepted.code).toBe(200);
    const retained = await db.runTransaction(transaction =>
      aggregatePublication.retainedPublicContextQueueIdsInTransaction({ transaction, firestore: db }),
    { readOnly: true });
    expect(retained).toEqual(new Set([accepted.body.publication.queueId]));
    expect((await db.doc(`cmsPublishQueue/${accepted.body.publication.queueId}`).get()).data()).toMatchObject({
      changes: [], settingsPublication: { id: "public-site-chrome", sourceVersion: 1 },
    });
  });

  it.each(["deploying", "reconciling"])("publishes for the active renderer while a release holds its %s lease", async state => {
    await db.doc("system/publicDeployment").update({ state, leaseToken: "fixture-lease",
      leaseAcquiredAt: Timestamp.now(), candidateGeneration: 2, candidateBuildBatchId: "release", candidateCommitSha: "b".repeat(40),
      lastReservedGeneration: 2, newestEligibleGeneration: 2, newestEligibleBuildBatchId: "release",
      predecessorGeneration: 1, predecessorDeploymentId: "fixture-deployment", predecessorCommitSha: sha,
      ...(state === "reconciling" ? { reconcilingAt: Timestamp.now(), cloudflareEvidenceDigest: "c".repeat(64) } : {}) });
    const result = await publish("public-site-chrome", 1);
    expect(result.code).toBe(200);
    expect((await db.doc(`cmsPublishQueue/${result.body.publication.queueId}`).get()).data().runtime)
      .toEqual({ owner: "cloudflare", release: sha });
  });

  it.each(["cloud paused", "source mismatch", "billing", "missing context", "role revoked"])(
    "refuses %s before committing snapshot, queue or audit", async gate => {
      if (gate === "cloud paused") await db.doc("system/cmsPublicationRuntime").update({ "cloud.phase": "paused" });
      if (gate === "source mismatch") await db.doc("system/cmsPublicationRuntime").update({ "cloud.commitSha": "b".repeat(40) });
      if (gate === "billing") await db.doc("system/billing").set({ disabled: true });
      if (gate === "missing context") await db.doc(context.PUBLIC_CONTEXT_PATH).delete();
      if (gate === "role revoked") await db.doc(`users/${actor.uid}`).update({ active: false });
      const result = await publish("public-site-chrome", 1);
      expect(result.code).toBeGreaterThanOrEqual(400);
      if (gate === "billing") {
        expect(result.code).toBe(409);
        expect(result.body.code).toBe("settings_publication_unavailable");
      }
      expect((await db.doc("cmsSettings/public-site-chrome").get()).data()).not.toHaveProperty("published");
      expect((await queues()).size).toBe(0);
      expect((await db.collection("cmsVersionHistory").get()).size).toBe(0);
      expect((await db.collection("admin_logs").get()).size).toBe(0);
    });

  it("keeps completion pending for missing or mixed consumer contexts", async () => {
    const result = await publish("public-site-chrome", 1);
    expect(result.code).toBe(200);
    const ref = db.doc(`cmsPublishQueue/${result.body.publication.queueId}`);
    const exact = { rendererSha: sha, contextRevision: 2, contextDigest: context.publicContextDigest(2), verifiedAt: Date.now() };
    const outputs = Object.fromEntries(publication.REQUIRED_CONSUMERS.slice(3).map(output => [output, exact]));
    await ref.update({ status: "success", aggregateReceipt: { runtime: { owner: "cloudflare", release: sha },
      contextRevision: 2, contextDigest: exact.contextDigest, outputs }, consumerReceipts: { pages: exact, posts: exact } });
    expect((await get("public-site-chrome")).body.publication).toMatchObject({ status: "pending", missingConsumers: ["home"] });
    await ref.update({ "consumerReceipts.home": { ...exact, contextDigest: context.publicContextDigest(3) } });
    expect((await get("public-site-chrome")).body.publication.status).toBe("pending");
    await ref.update({ "consumerReceipts.home": exact });
    expect((await get("public-site-chrome")).body.publication).toMatchObject({ status: "success", missingConsumers: [] });
    await ref.update({ "aggregateReceipt.runtime.release": "b".repeat(40) });
    expect((await get("public-site-chrome")).body.publication.status).toBe("pending");
  });

  it("names the Posts that keep an update open only when nothing else does", async () => {
    const id = "public-site-chrome";
    const { publication } = (await publish(id, 1)).body;
    const ref = db.doc(`cmsPublishQueue/${publication.queueId}`);
    const { proofKey } = await import("../../functions/lib/page-consumer-proof.js");
    await db.doc("cmsPosts/open-story").set({ published: { metadata: { title: "Public title" } }, title: "Private draft title" });
    const proofRef = ref.collection("confirmation").doc("page-consumers");
    await proofRef.set({ key: proofKey((await ref.get()).data()), openPosts: { ids: ["open-story"], count: 3 } });
    const answer = async () => (await get(id)).body.publication;
    // The search files and lists are not ready either, so staff keep the usual message and its retry.
    expect(await answer()).not.toHaveProperty("openPosts");
    await verifyAggregate(publication);
    expect(await answer()).toMatchObject({ status: "pending", missingConsumers: ["pages", "posts", "home"],
      openPosts: { count: 3, posts: [{ id: "open-story", title: "Public title" }] } });
    // A retry starts a new check, so the names of the old one end.
    await ref.update({ settingsRetryAt: Timestamp.now() });
    expect(await answer()).not.toHaveProperty("openPosts");
  });

  it("surfaces an overdue receipt without changing the accepted snapshot", async () => {
    const accepted = await publish("public-site-chrome", 1);
    expect(accepted.code).toBe(200);
    await db.doc(`cmsPublishQueue/${accepted.body.publication.queueId}`).update({
      triggeredAt: Timestamp.fromMillis(Date.now() - publication.PUBLICATION_BUDGET_MS - 1) });
    const loaded = await get("public-site-chrome");
    expect(loaded.body.publication).toMatchObject({ status: "pending", warning: expect.stringMatching(/retry/i) });
    expect(loaded.body.settings.published).toEqual(accepted.body.settings.published);
    expect(await currentRevision()).toBe(2);
  });

  it("retries failed aggregate work under the same snapshot, context and checkpoints", async () => {
    const accepted = await publish("public-site-chrome", 1);
    expect(accepted.code).toBe(200);
    const ref = db.doc(`cmsPublishQueue/${accepted.body.publication.queueId}`);
    const preparation = ref.collection("backgroundPreparation").doc(accepted.body.publication.contextDigest);
    expect((await ref.get()).data().consumerConfirmationPendingAt).toBeInstanceOf(Timestamp);
    // A scan that ended the row leaves no marker; the staff retry sets it again (#790).
    await ref.update({ status: "failed", consumerConfirmationPendingAt: FieldValue.delete() });
    await preparation.set({ runtime: { owner: "cloudflare", release: sha }, status: "failed", attempts: 4,
      nextAttemptAt: null, claim: null, inputDigest: "c".repeat(64), preparedDigest: "d".repeat(64) });
    await ref.collection("backgroundOutputs").doc("feed").update({ status: "failed", attempts: 4, nextAttemptAt: null });
    const retry = await publish("public-site-chrome", 1);
    expect(retry.code).toBe(200);
    expect(retry.body.publication).toMatchObject({ queueId: ref.id, status: "pending", contextRevision: 2 });
    expect((await ref.get()).data().consumerConfirmationPendingAt).toBeInstanceOf(Timestamp);
    expect(retry.body.publication).not.toHaveProperty("warning");
    expect((await preparation.get()).data()).toMatchObject({ attempts: 0, inputDigest: "c".repeat(64), preparedDigest: "d".repeat(64) });
    expect((await ref.collection("backgroundOutputs").doc("feed").get()).data()).toMatchObject({ status: "pending", attempts: 0 });
    expect((await queues()).size).toBe(1);
    expect(await currentRevision()).toBe(2);
    expect((await db.collection("cmsVersionHistory").get()).size).toBe(1);
  });

  it("refuses a retry after a newer snapshot was published", async () => {
    const first = await publish("public-site-chrome", 1);
    expect(first.code).toBe(200);
    await call(settings.createCmsSaveSettingsHandler(deps()), { id: "public-site-chrome", baseVersion: 2,
      values: { ...fixtures["public-site-chrome"], newsletterLabel: "New public label" } });
    expect((await publish("public-site-chrome", 3)).code).toBe(200);
    const replay = await publish("public-site-chrome", 1);
    expect(replay.code).toBe(409);
    expect(await currentRevision()).toBe(3);
    expect((await queues()).size).toBe(2);
  });

  it("proves every Page while the NJ Decides banner is or was on them", async () => {
    const id = "public-homepage-banner";
    const { separateHomepageBannerContent } = await import("../../packages/content-core/src/cms-settings");
    const { currentCmsSettingsSchemaFor } = await import("../../functions/lib/cms-settings-contract.js");
    const ref = db.doc(`cmsSettings/${id}`), content = separateHomepageBannerContent(fixtures[id]);
    await ref.set({ schemaVersion: currentCmsSettingsSchemaFor(id).schemaVersion, version: 1, values: content });
    const publishMode = async (njDecides, message) => {
      const { version } = (await ref.get()).data();
      await ref.update({ version: version + 1, values: { njDecides, standard: { ...content.standard, message },
        election: { ...content.election, message } } });
      const result = await publish(id, version + 1);
      expect(result.code, JSON.stringify(result.body)).toBe(200);
      const queue = db.doc(`cmsPublishQueue/${result.body.publication.queueId}`);
      return { queue, everyPage: (await queue.get()).data().settingsPublication.bannerOnEveryPage };
    };
    expect((await publishMode(false, "One")).everyPage).toBe(false);
    expect((await publishMode(true, "Two")).everyPage).toBe(true);
    // Turning the mode off removes the banner from every Page.
    expect((await publishMode(false, "Three")).everyPage).toBe(true);
    // That proof did not finish, so the next publish takes it over.
    const next = await publishMode(false, "Four");
    expect(next.everyPage).toBe(true);
    await next.queue.update({ "consumerReceipts.pages": { verifiedAt: 1 } });
    expect((await publishMode(false, "Five")).everyPage).toBe(false);
    // A retry after a newer site update proves the banner on a row of its own.
    expect((await publishMode(true, "Six")).everyPage).toBe(true);
    const retried = await publishMode(false, "Seven");
    expect((await publish("public-site-chrome", 1)).code).toBe(200);
    const { published } = (await ref.get()).data();
    const { publication } = (await publish(id, published.sourceVersion)).body;
    expect(publication.queueId).not.toBe(retried.queue.id);
    await db.doc(`cmsPublishQueue/${publication.queueId}`).update({ "consumerReceipts.pages": { verifiedAt: 1 } });
    expect((await publishMode(false, "Eight")).everyPage).toBe(false);
  });

  it("waits only for the outputs that the changed banner fields can change (#2178)", async () => {
    const id = "public-homepage-banner";
    const { separateHomepageBannerContent } = await import("../../packages/content-core/src/cms-settings");
    const { currentCmsSettingsSchemaFor } = await import("../../functions/lib/cms-settings-contract.js");
    const ref = db.doc(`cmsSettings/${id}`), content = separateHomepageBannerContent(fixtures[id]);
    await ref.set({ schemaVersion: currentCmsSettingsSchemaFor(id).schemaVersion, version: 1, values: content });
    const change = async (standard, election = {}) => {
      const { version, values } = (await ref.get()).data();
      await ref.update({ version: version + 1, values: { ...values, standard: { ...values.standard, ...standard },
        election: { ...values.election, ...election } } });
      const result = await publish(id, version + 1);
      expect(result.code, JSON.stringify(result.body)).toBe(200);
      return result.body.publication;
    };
    const prove = async ({ queueId, contextRevision, contextDigest }) => {
      const route = { rendererSha: sha, contextRevision, contextDigest, verifiedAt: Date.now() };
      await db.doc(`cmsPublishQueue/${queueId}`).update({ consumerReceipts: { pages: route, posts: route, home: route } });
    };
    const status = async () => (await get(id)).body.publication;
    const routes = ["pages", "posts", "home"], all = publication.REQUIRED_CONSUMERS;

    const first = await change({ message: "One" });
    expect(first.missingConsumers).toEqual(all);
    await prove(first);
    // The lists of the first one are open, so the next one still waits for them.
    const second = await change({ message: "Two" });
    expect(second.missingConsumers).toEqual(all);
    await prove(second);
    await verifyAggregate(second);
    const third = await change({ message: "Three", linkLabel: "Read more" });
    expect(third.missingConsumers).toEqual(routes);
    await prove(third);
    expect(await status()).toMatchObject({ queueId: third.queueId, status: "success", missingConsumers: [] });
    // Neither a newer site update nor a failed render of the lists opens it again.
    const newer = (await publish("site-navigation", 1)).body.publication;
    expect(await status()).toMatchObject({ queueId: third.queueId, status: "success" });
    expect((await status())).not.toHaveProperty("waitingForNewerContext");
    await verifyAggregate(newer);
    await publication.resumeSupersededSettingsAfterContext({ firestore: db, operationId: newer.queueId });
    expect((await publish(id, (await ref.get()).data().published.sourceVersion)).body.publication.queueId).toBe(third.queueId);
    await db.doc(`cmsPublishQueue/${third.queueId}`).update({ status: "failed" });
    expect(await status()).toMatchObject({ status: "success" });
    // A field without a row in the table waits for everything.
    expect((await change({}, { message: "Election" })).missingConsumers).toEqual(all);
  });

  it("retries a superseded context with the frozen snapshot and leaves a newer private draft alone", async () => {
    const original = await publish("public-site-chrome", 1);
    expect(original.code).toBe(200);
    const draft = { ...fixtures["public-site-chrome"], newsletterLabel: "Private unsent label" };
    await call(settings.createCmsSaveSettingsHandler(deps()), { id: "public-site-chrome", baseVersion: 2, values: draft });
    const banner = await publish("public-homepage-banner", 1);
    expect(banner.code).toBe(200);
    const retried = await publish("public-site-chrome", 1);
    expect(retried.code).toBe(200);
    expect(retried.body.publication).toMatchObject({ originalOperationId: original.body.publication.queueId,
      contextRevision: 3, status: "pending" });
    expect(retried.body.publication.queueId).not.toBe(original.body.publication.queueId);
    expect((await db.doc(`cmsPublishQueue/${retried.body.publication.queueId}`).get()).data()).toMatchObject({
      changes: [], settingsPublication: { id: "public-site-chrome", sourceVersion: 1 },
      ...(await activity(original.body.publication.queueId)),
    });
    expect(retried.body.settings).toMatchObject({ version: 3, values: draft, published: original.body.settings.published });
    expect(await currentRevision()).toBe(3);
    const replay = await publish("public-site-chrome", 1);
    expect(replay.body.publication).toEqual(retried.body.publication);
    expect((await queues()).size).toBe(3);
    expect((await get("public-site-chrome")).body.publication.queueId).toBe(retried.body.publication.queueId);
    expect((await db.doc(`cmsPublishQueue/${banner.body.publication.queueId}`).get()).data().status).toBe("pending");
    expect((await publish("public-homepage-banner", 1)).code).toBe(200);
  });

  it("resumes the original settings after exact newer aggregate proof, once and without publishing a draft", async () => {
    const id = "public-site-chrome";
    const original = await publish(id, 1);
    const draft = { ...fixtures[id], newsletterLabel: "Private unsent label" };
    await call(settings.createCmsSaveSettingsHandler(deps()), { id, baseVersion: 2, values: draft });
    const newer = (await publish("public-homepage-banner", 1)).body.publication;
    const resume = () => publication.resumeSupersededSettingsAfterContext({ firestore: db, operationId: newer.queueId });

    const waiting = (await get(id)).body.publication;
    expect(waiting).toMatchObject({ queueId: original.body.publication.queueId, status: "pending", waitingForNewerContext: true });
    await resume();
    expect((await queues()).size).toBe(2);
    await verifyAggregate(newer);
    const event = { params: { queueId: newer.queueId }, data: {
      before: { data: () => ({ status: "pending" }) }, after: await db.doc(`cmsPublishQueue/${newer.queueId}`).get(),
    } };
    const readback = vi.fn(() => { throw new Error("This fixture supplies aggregate proof only"); });
    const handler = confirmation.createNoBuildPostConfirmationHandler({ firestore: db, readback });
    const billing = db.doc("system/billing");
    await billing.set({ disabled: true });
    await expect(handler(event)).rejects.toThrow("Automatic settings publication retry deferred");
    expect(readback).not.toHaveBeenCalled();
    expect((await queues()).size).toBe(2);
    await billing.set({ disabled: false });
    await Promise.all([handler(event), handler(event)]);

    const recovered = (await get(id)).body;
    expect(recovered.settings).toMatchObject({ values: draft, published: original.body.settings.published });
    expect(recovered.publication).toMatchObject({ status: "pending", sourceVersion: 1, contextRevision: newer.contextRevision,
      originalOperationId: waiting.queueId });
    expect(recovered.publication.queueId).not.toBe(waiting.queueId);
    expect(recovered.publication).not.toHaveProperty("waitingForNewerContext");
    const successor = db.doc(`cmsPublishQueue/${recovered.publication.queueId}`);
    expect((await successor.get()).data()).toMatchObject(await activity(waiting.queueId));
    expect((await successor.collection("backgroundOutputs").get()).empty).toBe(true);
    expect(await aggregatePublication.settlePublicContext({ firestore: db, operationId: successor.id,
      runtime: { owner: "cloudflare", release: sha } })).toBe(true);
    expect((await get(id)).body.publication).toMatchObject({ status: "pending", missingConsumers: ["pages", "posts", "home"] });

    const route = { rendererSha: sha, contextRevision: newer.contextRevision, contextDigest: newer.contextDigest, verifiedAt: Date.now() };
    await successor.update({ consumerReceipts: { pages: route, posts: route, home: route } });
    expect((await get(id)).body.publication).toMatchObject({ status: "success", missingConsumers: [] });
    expect((await queues()).size).toBe(3);
    expect(await currentRevision()).toBe(newer.contextRevision);
  });

  it("starts an open update again after a release, and leaves a complete one alone", async () => {
    const open = (await publish("public-site-chrome", 1)).body.publication;
    await verifyAggregate(open);
    const complete = (await publish("site-navigation", 1)).body.publication;
    await verifyAggregate(complete);
    const route = { rendererSha: sha, contextRevision: complete.contextRevision, contextDigest: complete.contextDigest, verifiedAt: Date.now() };
    await db.doc(`cmsPublishQueue/${complete.queueId}`).update({ consumerReceipts: { pages: route, posts: route, home: route } });
    // Without a release, a newer settled context leaves the open proof to its own checks.
    await publication.resumeSupersededSettingsAfterContext({ firestore: db, operationId: complete.queueId });
    expect((await queues()).size).toBe(2);

    const release = "b".repeat(40);
    await db.doc("system/publicDeployment").update({ activeCommitSha: release });
    await db.doc("system/cmsPublicationRuntime").update({ commitSha: release, "cloud.commitSha": release });
    const newer = (await publish("public-homepage-banner", 1)).body.publication;
    await verifyAggregate(newer, release);
    const resume = () => publication.resumeSupersededSettingsAfterContext({ firestore: db, operationId: newer.queueId });
    await resume();
    const again = (await get("public-site-chrome")).body.publication;
    expect(again).toMatchObject({ status: "pending", originalOperationId: open.queueId, rendererSha: release,
      contextRevision: newer.contextRevision });
    expect(again.queueId).not.toBe(open.queueId);
    expect((await get("site-navigation")).body.publication).toMatchObject({ queueId: complete.queueId, status: "success" });
    await resume();
    expect((await queues()).size).toBe(4);
  });

  it("does not retry an older snapshot after a new version of the same settings is published", async () => {
    const id = "public-site-chrome";
    const original = (await publish(id, 1)).body.publication;
    await call(settings.createCmsSaveSettingsHandler(deps()), { id, baseVersion: 2,
      values: { ...fixtures[id], newsletterLabel: "New public label" } });
    const newer = (await publish(id, 3)).body.publication;
    await verifyAggregate(newer);
    await publication.resumeSupersededSettingsAfterContext({ firestore: db, operationId: newer.queueId });

    expect((await queues()).size).toBe(2);
    expect((await db.doc(`cmsPublishQueue/${original.queueId}`).get()).data()).not.toHaveProperty("successorOperationId");
    expect((await get(id)).body.publication).toMatchObject({ queueId: newer.queueId, sourceVersion: 3 });
  });

  it("refuses an altered snapshot digest and continues with other settings", async () => {
    const banner = (await publish("public-homepage-banner", 1)).body.publication;
    const chrome = (await publish("public-site-chrome", 1)).body.publication;
    const newer = (await publish("site-navigation", 1)).body.publication;
    const bannerRef = db.doc(`cmsPublishQueue/${banner.queueId}`);
    await bannerRef.update({ "settingsPublication.snapshotDigest": "a".repeat(64) });
    await verifyAggregate(newer);
    await publication.resumeSupersededSettingsAfterContext({ firestore: db, operationId: newer.queueId, log });

    expect(log.warn).toHaveBeenCalledWith("Automatic settings publication retry deferred",
      expect.objectContaining({ settingsId: "public-homepage-banner" }));
    expect((await bannerRef.get()).data()).not.toHaveProperty("successorOperationId");
    expect((await get("public-site-chrome")).body.publication).toMatchObject({ originalOperationId: chrome.queueId,
      contextRevision: newer.contextRevision });
    expect((await queues()).size).toBe(4);
  });

  it("keeps a retry's billing refusal specific and leaves its accepted work intact", async () => {
    const original = await publish("public-site-chrome", 1);
    expect(original.code).toBe(200);
    await db.doc(`cmsPublishQueue/${original.body.publication.queueId}`).update({ status: "failed" });
    await db.doc("system/billing").set({ disabled: true });
    const retry = await publish("public-site-chrome", 1);
    expect(retry.code).toBe(409);
    expect(retry.body.error).toMatch(/billing/i);
    expect(retry.body.error).not.toMatch(/replaced/i);
    expect(await currentRevision()).toBe(2);
  });

  it("refuses retry while a Post owns pending aggregate outputs without reporting a server failure", async () => {
    const original = await publish("public-site-chrome", 1);
    const ref = db.doc(`cmsPublishQueue/${original.body.publication.queueId}`);
    await ref.update({ triggeredAt: Timestamp.fromMillis(Date.now() - publication.PUBLICATION_BUDGET_MS - 1) });
    // A Post publication replaces a shared family with a non-context-only task.
    const output = db.doc("cmsBackgroundOutputs/listings");
    await output.update({ contextOnly: false, postId: "post-fixture", contextDigest: null, status: "pending",
      taskPath: "cmsPublishQueue/post-publication/backgroundOutputs/listings", receipt: null });
    const before = (await output.get()).data();
    const beforeRetry = await retryState(ref.id);
    const retry = await publish("public-site-chrome", 1);
    expect(retry.code).toBe(409);
    expect(retry.body.error).toMatch(/another publication.*try.*again/i);
    expect(log.warn.mock.calls).toEqual([["Settings publication retry refused", { code: "settings_retry_guard_refused" }]]);
    expect(log.error).not.toHaveBeenCalled();
    expect(await retryState(ref.id)).toEqual(beforeRetry);
    expect((await output.get()).data()).toEqual(before);
    expect((await get("public-site-chrome")).body.settings).toEqual(original.body.settings);
    expect(await currentRevision()).toBe(2);
    expect((await queues()).size).toBe(1);
  });

  it.each(["missing output", "foreign output", "missing task", "foreign preparation"])(
    "safely diagnoses a retry with %s and leaves accepted work unchanged", async kind => {
      const original = await publish("public-site-chrome", 1);
      expect(original.code).toBe(200);
      const queueId = original.body.publication.queueId;
      await db.doc(`cmsPublishQueue/${queueId}`).update({
        triggeredAt: Timestamp.fromMillis(Date.now() - publication.PUBLICATION_BUDGET_MS - 1),
      });
      const output = db.doc("cmsBackgroundOutputs/listings");
      const state = (await output.get()).data();
      if (kind === "missing output") await output.delete();
      if (kind === "foreign output") await output.update({ runtime: { owner: "cloudflare", release: "b".repeat(40) },
        privateDiagnostic: "PRIVATE fixture detail" });
      if (kind === "missing task") await db.doc(state.taskPath).delete();
      if (kind === "foreign preparation") await db.doc(
        `cmsPublishQueue/${queueId}/backgroundPreparation/${context.publicContextDigest(2)}`,
      ).set({ runtime: { owner: "cloudflare", release: "b".repeat(40) }, privateDiagnostic: "PRIVATE fixture detail" });
      const before = await retryState(queueId);
      const retry = await publish("public-site-chrome", 1);
      expect(retry.code).toBe(409);
      expect(retry.body).toEqual({ code: "settings_publication_unavailable",
        error: "Another publication is updating the public outputs. Try this site update again shortly." });
      expect(log.warn.mock.calls).toEqual([["Settings publication retry refused", { code: "settings_retry_guard_refused" }]]);
      expect(log.error).not.toHaveBeenCalled();
      expect(await retryState(queueId)).toEqual(before);
    });

  it("settles exact aggregate receipts for same-context settings aliases without claiming Page, Post or Home completion", async () => {
    expect((await publish("public-site-chrome", 1)).code).toBe(200);
    const banner = await publish("public-homepage-banner", 1);
    const chrome = await publish("public-site-chrome", 1);
    expect(chrome.code).toBe(200);
    for (const output of aggregatePublication.OUTPUTS) {
      const ref = db.doc(`cmsBackgroundOutputs/${output}`);
      const state = (await ref.get()).data();
      // Family receipts retain immutable manifest and route digests; context
      // settlement projects these fields into its compact aggregate receipt.
      await ref.update({ status: "verified", receipt: { revision: state.revision,
        rendererSha: sha, contextDigest: context.publicContextDigest(3), verifiedAt: Date.now(),
        digest: "d".repeat(64), routeSetDigest: "e".repeat(64) } });
    }
    expect(await aggregatePublication.settlePublicContext({ firestore: db, operationId: chrome.body.publication.queueId,
      runtime: { owner: "cloudflare", release: sha } })).toBe(true);
    for (const id of [banner.body.publication.queueId, chrome.body.publication.queueId]) {
      const queue = (await db.doc(`cmsPublishQueue/${id}`).get()).data();
      expect(queue.status).toBe("success");
      expect(Object.keys(queue.aggregateReceipt.outputs)).toEqual(aggregatePublication.OUTPUTS);
      expect(queue.aggregateReceipt.outputs.search).toMatchObject({ contextRevision: 3,
        contextDigest: context.publicContextDigest(3), rendererSha: sha });
    }
    expect((await get("public-homepage-banner")).body.publication).toMatchObject({ status: "pending", missingConsumers: ["pages", "posts", "home"] });
    expect((await get("public-site-chrome")).body.publication).toMatchObject({ status: "pending", missingConsumers: ["pages", "posts", "home"] });
  });

  it("lets an overdue settings alias retry the shared owner's failed tasks and checkpoint", async () => {
    expect((await publish("public-site-chrome", 1)).code).toBe(200);
    const banner = await publish("public-homepage-banner", 1);
    const chrome = await publish("public-site-chrome", 1);
    expect(chrome.code).toBe(200);
    const ownerRef = db.doc(`cmsPublishQueue/${chrome.body.publication.queueId}`);
    await ownerRef.collection("backgroundOutputs").doc("feed").update({ status: "failed", attempts: 4, nextAttemptAt: null });
    const preparation = ownerRef.collection("backgroundPreparation").doc(context.publicContextDigest(3));
    await preparation.set({ runtime: { owner: "cloudflare", release: sha }, status: "failed", attempts: 4,
      claim: null, nextAttemptAt: null, inputDigest: "c".repeat(64) });
    await aggregatePublication.settlePublicContext({ firestore: db, operationId: ownerRef.id, runtime: { owner: "cloudflare", release: sha } });
    await db.doc(`cmsPublishQueue/${banner.body.publication.queueId}`).update({ triggeredAt: Timestamp.fromMillis(Date.now() - publication.PUBLICATION_BUDGET_MS - 1) });
    const retry = await publish("public-homepage-banner", 1);
    expect(retry.code).toBe(200);
    expect(retry.body.publication).toMatchObject({ queueId: banner.body.publication.queueId, status: "pending" });
    expect((await ownerRef.collection("backgroundOutputs").doc("feed").get()).data()).toMatchObject({ status: "pending", attempts: 0 });
    expect((await preparation.get()).data()).toMatchObject({ attempts: 0, inputDigest: "c".repeat(64) });
    expect(await currentRevision()).toBe(3);
    expect((await queues()).size).toBe(3);
  });
});

/** The person and the date of an update, which its next queue record keeps. */
async function activity(queueId) {
  const { triggeredBy, triggeredByEmail, triggeredAt } = (await db.doc(`cmsPublishQueue/${queueId}`).get()).data();
  expect(triggeredAt).toBeInstanceOf(Timestamp);
  return { triggeredBy, triggeredByEmail, triggeredAt };
}

it("rechecks a failed settings update only after its exact route consumers prove it", async () => {
  const result = await publish("site-navigation", 1);
  expect(result.code).toBe(200);
  const { queueId } = result.body.publication;
  const ref = db.doc(`cmsPublishQueue/${queueId}`);
  const { runtime, settingsPublication: identity } = (await ref.get()).data();
  const edge = { rendererSha: sha, contextRevision: identity.contextRevision, contextDigest: identity.contextDigest, verifiedAt: 100 };
  const batch = db.batch();
  batch.update(ref, { status: "failed", error: "background_generation_failed" });
  for (const family of aggregatePublication.OUTPUTS) {
    const target = db.doc(`cmsBackgroundOutputs/${family}`);
    batch.update(target, { status: "verified", receipt: { ...edge, revision: 1,
      digest: "c".repeat(64), routeSetDigest: "d".repeat(64) }, runtime });
  }
  await batch.commit();
  const recheck = () => editorRecheck.recheckPublication({ firestore: db, queueId, actor });
  expect(await recheck()).toMatchObject({ outcome: "failed" });
  await ref.update({ consumerReceipts: { pages: edge, home: edge, posts: { ...edge, contextRevision: identity.contextRevision + 1 } } });
  expect(await recheck()).toMatchObject({ outcome: "failed" });
  await ref.update({ "consumerReceipts.posts": edge });
  expect(await recheck()).toMatchObject({ outcome: "confirmed_late" });
  expect((await ref.get()).data()).toMatchObject({ status: "failed", error: "background_generation_failed", aggregateReceipt: null,
    lastPublicCheck: { outcome: "confirmed_late" } });
});

it("gives a settings update a row in Publish activity, with its person and date", async () => {
  const result = await publish("site-navigation", 1);
  expect(result.code).toBe(200);
  const { queueId } = result.body.publication;
  const ref = db.doc(`cmsPublishQueue/${queueId}`);
  expect((await ref.get()).data()).toMatchObject({ triggeredBy: actor.uid, triggeredAt: expect.any(Timestamp) });
  // The query of the list: Firestore leaves a record without the sort field out.
  expect((await db.collection("cmsPublishQueue").orderBy("triggeredAt", "desc").get()).docs.map(row => row.id)).toEqual([queueId]);
  await ref.update({ status: "success", createdAt: Timestamp.now() });
  const response = await call(listContent.createCmsListContentHandler(deps()), { view: "publish_activity", includePostProofRecovery: true });
  expect(response.code).toBe(200);
  expect(response.body.contextRecheckIds).toEqual([queueId]);
});

it("lists each counted update that has no date, before the settings updates with an open check", async () => {
  const { queueId } = (await publish("site-navigation", 1)).body.publication;
  await db.doc(`cmsPublishQueue/${queueId}`).update({ status: "success" });
  const automatic = { transport: "public-context-no-build-v1", changes: [], createdAt: Timestamp.fromMillis(1_000) };
  const [failed, checked, done] = ["F", "C", "D"].map(letter => letter.repeat(20));
  await db.doc(`cmsPublishQueue/${failed}`).set({ ...automatic, status: "failed" });
  await db.doc(`cmsPublishQueue/${checked}`).set({ ...automatic, status: "failed",
    lastPublicCheck: { outcome: "superseded", queueStatus: "failed", alertEpoch: null } });
  await db.doc(`cmsPublishQueue/${done}`).set({ ...automatic, status: "success" });
  const response = await call(listContent.createCmsListContentHandler(deps()), { view: "publish_activity", includePostProofRecovery: true });
  expect(response.body).toMatchObject({ recoveryCount: 1, contextRecheckIds: [failed, queueId] });
});

it("reads only the requests that can count, not every publish request ever made", async () => {
  const batch = db.batch(), row = (id, data) => batch.set(db.doc(`cmsPublishQueue/${id}`), data);
  for (let index = 0; index < 50; index += 1)
    row(`done${index}`, index % 2 ? { status: "success", transport: "public-context-no-build-v1" }
      : { status: "success", transport: "post-no-build-v1", postProof: { status: "verified" } });
  row("setting", { status: "success", transport: "public-context-no-build-v1", settingsPublication: { contextRevision: 2 }, createdAt: Timestamp.fromMillis(2) });
  row("card", { status: "success", transport: "public-context-no-build-v1", libraryCardPublication: { contextRevision: 1 }, createdAt: Timestamp.fromMillis(1) });
  row("reserved", { status: "reserved" });
  row("unconfirmed", { status: "public_unconfirmed" });
  const id = "P".repeat(20);
  row(id, { status: "success", transport: "post-no-build-v1", noBuildPost: { postId: "story" },
    postProof: { status: "failed", nextAttemptAt: null, attempts: 4 } });
  batch.set(db.doc("system/publicDeployment/noBuildPostOwners/story"), { postId: "story", operationId: id });
  batch.set(db.doc("cmsPosts/story"), { publiclyVisible: true, publicSourceVersion: 1, published: { sourceVersion: 1 },
    publicPostProof: { operationId: id, sourceVersion: 1, status: "failed", retryPending: false },
    publishBuildSettlement: { status: "success", sourceVersion: 1, operation: "publish" } });
  await batch.commit();
  let documentsRead = 0;
  const get = Query.prototype.get;
  const spy = vi.spyOn(Query.prototype, "get").mockImplementation(async function () {
    const rows = await get.call(this);
    documentsRead += rows.size;
    return rows;
  });
  const handler = listContent.createCmsListContentHandler(deps());
  const home = await call(handler, { view: "publish_activity" });
  expect(home.body).toEqual({ success: true, activeCount: 1, recoveryCount: 2 });
  expect(documentsRead).toBe(3);
  documentsRead = 0;
  // Publish activity also reads the setting and card updates, here one of each.
  const activity = await call(handler, { view: "publish_activity", includePostProofRecovery: true });
  spy.mockRestore();
  expect(activity.body).toMatchObject({ activeCount: 1, recoveryCount: 2, postProofRecoveryIds: [id], contextRecheckIds: ["setting", "card"] });
  expect(documentsRead).toBe(5);
});

it("accepts public settings and a lost-response retry", async () => {
  const result = await publish("public-site-chrome", 1);
  expect(result.code, JSON.stringify(result.body)).toBe(200);
  expect((await db.doc("cmsSettings/public-site-chrome").get()).data().published.sourceVersion).toBe(1);
  expect((await publish("public-site-chrome", 1)).code).toBe(200);
});
