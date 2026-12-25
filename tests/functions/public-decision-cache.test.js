import { clearEmulatorFirestore } from "../helpers/emulator-firestore.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AsyncLocalStorage } from "node:async_hooks";
import { gunzipSync } from "node:zlib";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { DocumentReference, Firestore, Query, Transaction } from "@google-cloud/firestore";
import content from "../../functions/public-content.js";
import cache from "../../functions/lib/public-decision-cache.js";
import context from "../../functions/lib/public-context-revision.js";
import ownership from "../../functions/lib/no-build-page-ownership.js";
import { db } from "../../functions/lib/firebase.js";
import save from "../../functions/save.js";
import lifecycle from "../../functions/lifecycle-transition.js";
import registry from "../../functions/lib/no-build-post-ownership.js";
import snapshots from "../../functions/lib/publish-snapshot.js";
import deployment from "../../functions/lib/public-deployment.js";
import { backgroundStorageFixture } from "./background-storage-fixture";
import { schedulePacketFixture } from "./page-schedule-packet-fixture";
import { rendererSha, seedHomeDecisionFixture, seedOwnedHomeDecisionFixture } from "./fixtures/home-decision-3441.js";

// Billing counts one read per looked-up document and per returned query
// document, with a minimum of one read per query. Nested SDK calls count once.
let reads = 0;
const inRead = new AsyncLocalStorage();
function countReads(prototype, method, cost) {
  const original = prototype[method];
  return vi.spyOn(prototype, method).mockImplementation(async function (...args) {
    if (inRead.getStore()) return original.apply(this, args);
    const result = await inRead.run(true, () => original.apply(this, args));
    reads += cost(args, result);
    return result;
  });
}
const querySize = result => Math.max(1, result.size);
beforeAll(() => {
  countReads(Transaction.prototype, "get", (_args, result) => result.docs ? querySize(result) : 1);
  countReads(Transaction.prototype, "getAll", args => args.filter(arg => arg instanceof DocumentReference).length);
  countReads(Firestore.prototype, "getAll", args => args.filter(arg => arg instanceof DocumentReference).length);
  countReads(DocumentReference.prototype, "get", () => 1);
  countReads(Query.prototype, "get", (_args, result) => querySize(result));
});
afterAll(() => vi.restoreAllMocks());

function response() {
  return { headers: {}, statusCode: 200, headersSent: false,
    set(name, value) { this.headers[name.toLowerCase()] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.text = JSON.stringify(body); this.headersSent = true; return this; },
    send(body) {
      this.text = Buffer.isBuffer(body) && this.headers["content-encoding"] === "gzip"
        ? gunzipSync(body).toString("utf8") : String(body);
      this.headersSent = true; return this;
    } };
}
async function measured(handler, body, headers = {}) {
  const result = response();
  reads = 0;
  await handler({ method: "POST", body, headers }, result);
  return { ...result, reads, body: result.text === undefined ? undefined : JSON.parse(result.text) };
}

describe("public Page decisions", () => {
  let app;
  let firestore;
  let packetFixture;
  let packetBoundary;
  afterEach(async () => { vi.useRealTimers(); await packetFixture?.close(); packetFixture = undefined; if (app) await deleteApp(app); app = undefined; });
  const page = (path = "/") => ({ mode: "no-build-page-v1", path, rendererSha, method: "GET" });
  beforeAll(async () => {
    if (!/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? "")) throw new Error("Use the local Firestore emulator");
    packetBoundary = await backgroundStorageFixture("njpbs-dev-public-artifacts");
  });
  beforeEach(async () => {
    // A new client keeps no Posts of an earlier test, so its first read is a fresh one.
    app = initializeApp({ projectId: "njpbs-site-dev" }, "public-decision-cache");
    firestore = getFirestore(app);
    packetBoundary.objects.clear();
    packetBoundary.reads.length = 0;
    await clearEmulatorFirestore(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/njpbs-site-dev/databases/(default)/documents`, { method: "DELETE" });
    await seedHomeDecisionFixture(firestore);
  });
  afterAll(async () => { await packetBoundary?.close(); });
  const handlers = (options = {}) => ({
    fresh: content.createCmsGetPublicPageHandler({ firestore, log: { error() {} } }),
    cached: content.createCmsGetPublicPageHandler({ firestore, log: { error() {} },
      decisionCache: cache.createPublicDecisionCache(options) }),
  });
  const bump = (write, options) => firestore.runTransaction(async transaction => {
    write?.(transaction);
    context.bumpPublicContextRevision(transaction, firestore, options);
  });

  it.each([["context Home", "/", false, 152], ["context Page", "/contact/", false, 39], ["owned Home", "/", true, 160]])(
    "serves the same %s reply from %s with only the validator reads", async (_name, path, owned, freshReadBudget) => {
      if (owned) await seedOwnedHomeDecisionFixture(firestore);
      const { fresh, cached } = handlers();
      const before = await measured(fresh, page(path));
      const warm = await measured(fresh, page(path)); // reuses this revision's shared reads (public-revision-cache.js)
      const miss = await measured(cached, page(path));
      const hit = await measured(cached, page(path));
      expect(before.statusCode).toBe(200);
      expect(before.reads).toBeLessThanOrEqual(freshReadBudget);
      expect(miss.text).toBe(before.text);
      expect(hit.text).toBe(before.text);
      expect(hit.headers["cache-control"]).toBe("private, no-store");
      const until = Number(miss.headers["x-njpbs-public-decision-valid-until"]);
      expect(until).toBeGreaterThan(Date.now());
      expect(until).toBeLessThanOrEqual(Date.now() + 60_000);
      // A stored Home has just been checked again, so it gets a new lease of the same length.
      const next = Number(hit.headers["x-njpbs-public-decision-valid-until"]);
      expect(next).toBeGreaterThanOrEqual(until);
      expect(next).toBeLessThanOrEqual(Date.now() + 60_000);
      expect(before.headers["x-njpbs-public-decision-valid-until"]).toBeUndefined();
      expect(warm.text).toBe(before.text);
      expect(warm.reads).toBeLessThan(before.reads);
      // Home also looks for the shared reply first.
      expect(miss.reads).toBe(warm.reads + cache.VALIDATOR_PATHS.length + (path === "/" ? 1 : 0));
      expect(hit.reads).toBe(cache.VALIDATOR_PATHS.length);
    });

  it.each(["/live/", "/schedule/"])("serves %s from the ordinary decision lease without private CODE reads", async path => {
    packetFixture = await schedulePacketFixture({ firestore, rendererSha, generation: 5, boundary: packetBoundary });
    const options = { firestore, log: { error() {} }, currentCodeRequest: packetFixture.request };
    const cached = content.createCmsGetPublicPageHandler({ ...options, decisionCache: cache.createPublicDecisionCache() });
    const baseline = await measured(content.createCmsGetPublicPageHandler(options), page(path));
    const miss = await measured(cached, page(path));
    const references = packetFixture.referenceReads();
    const hit = await measured(cached, page(path));
    const until = Number(miss.headers["x-njpbs-public-decision-valid-until"]);
    expect([baseline.statusCode, miss.text, hit.text]).toEqual([200, baseline.text, baseline.text]);
    expect(until > Date.now() && until <= Date.now() + 60_000).toBe(true);
    expect(hit.headers["x-njpbs-public-decision-valid-until"]).toBe(String(until));
    expect([hit.reads, packetFixture.referenceReads()]).toEqual([cache.VALIDATOR_PATHS.length, references]);
  });

  it.each(["/live/", "/schedule/"])("shows a %s schedule refresh and a capability change on the next request", async path => {
    packetFixture = await schedulePacketFixture({ firestore, rendererSha, generation: 5, boundary: packetBoundary });
    let now = Date.now();
    const cached = content.createCmsGetPublicPageHandler({ firestore, log: { error() {} },
      currentCodeRequest: packetFixture.request, decisionCache: cache.createPublicDecisionCache({ clock: () => now }) });
    expect((await measured(cached, page(path))).body.kind).toBe("context-page");
    // A private CODE reference change has no control-document write. Like
    // every other Page, it reaches the decision when the 60 s lease ends.
    packetFixture.reference.publication.artifactDigest = "f".repeat(64);
    const code = async () => (await measured(cached, page(path))).body.renderContext.schedule.receipt.code.artifactDigest;
    expect(await code()).not.toBe("f".repeat(64));
    now += 60_000;
    expect(await code()).toBe("f".repeat(64));
    await bump();
    const { body: refreshed } = await measured(cached, page(path));
    expect([refreshed.contextReceipt.contextRevision, refreshed.renderContext.schedule.receipt.contextRevision]).toEqual([5, 5]);
    await firestore.doc(ownership.PAGE_CAPABILITY_PATH).update({ servingEnabled: false });
    const { body: disabled } = await measured(cached, page(path));
    expect([disabled.kind, disabled.renderContext]).toEqual(["pass", undefined]);
  });

  it("shows an owned Live withdrawal before any stored projection or private IO", async () => {
    packetFixture = await schedulePacketFixture({ firestore, rendererSha, generation: 5, boundary: packetBoundary });
    const document = { id: "live", template: "programLanding", section: "watch", version: 1,
      title: "Published Live title", blocks: [], status: "published", publiclyVisible: true,
      publishAt: "2026-10-12T11:00:00.000Z" };
    document.published = snapshots.createPublishedSnapshot({ collection: "cmsPages", document,
      publishedAt: document.publishAt, publishedBy: "fixture-editor" });
    const ownerPath = `${ownership.PAGE_OWNER_COLLECTION}/live`;
    await bump(transaction => {
      transaction.set(firestore.doc("cmsPages/live"), document);
      transaction.set(firestore.doc(ownerPath), { schemaVersion: 1, pageId: "live", rendererSha,
        servingEnabled: true, generation: 5, operationId: "L".repeat(20), sourceVersion: 1,
        visible: true, path: "/live/", ownedPaths: ["/live/"], snapshotDigest: ownership.digest(document.published),
        runtime: { owner: "cloudflare", release: rendererSha } });
      transaction.set(ownership.pageRouteRef(firestore, "/live/"), { schemaVersion: 1, pageId: "live", path: "/live/" });
      transaction.set(firestore.doc("system/noBuildPostAdmission"), { schemaVersion: 2, revision: 1, enabled: true,
        families: { pages: { mode: "all" } }, backgroundBucket: "njpbs-dev-public-artifacts" });
    });
    const cached = content.createCmsGetPublicPageHandler({ firestore, log: { error() {} },
      currentCodeRequest: packetFixture.request, decisionCache: cache.createPublicDecisionCache() });
    expect((await measured(cached, page("/live/"))).body.kind).toBe("page");
    const hit = await measured(cached, page("/live/"));
    expect(hit.body.published.page.title).toBe("Published Live title");
    expect(hit.reads).toBeLessThanOrEqual(21);
    const codeRequests = packetFixture.codeRequests();
    await bump(transaction => {
      transaction.update(firestore.doc("cmsPages/live"), { publiclyVisible: false });
      transaction.update(firestore.doc(ownerPath), { visible: false });
    }, { withdrawal: true });
    const gone = await measured(cached, page("/live/"));
    expect(gone.body.kind).toBe("gone");
    expect(gone.text).not.toContain("Published Live title");
    expect(packetFixture.codeRequests()).toBe(codeRequests);
  });

  it("refuses Live input when private CODE qualification fails after the lease", async () => {
    packetFixture = await schedulePacketFixture({ firestore, rendererSha, generation: 5, boundary: packetBoundary });
    let now = Date.now();
    const cached = content.createCmsGetPublicPageHandler({ firestore, log: { error() {} },
      currentCodeRequest: packetFixture.request, decisionCache: cache.createPublicDecisionCache({ clock: () => now }) });
    expect((await measured(cached, page("/live/"))).body.kind).toBe("context-page");
    packetFixture.refuseCode();
    now += 60_000;
    const { body, text, headers } = await measured(cached, page("/live/"));
    expect([body.kind, text.includes("projectionJson"), headers["x-njpbs-public-decision-valid-until"]]).toEqual(["schedule-unavailable", false, undefined]);
  });

  it("shows a publication and a withdrawal on the next request", async () => {
    const { cached } = handlers();
    expect((await measured(cached, page("/contact/"))).body.renderContext.page.title).toBe("Fixture contact");
    await bump(transaction => transaction.update(firestore.doc("cmsPages/contact"), { version: 9,
      "published.sourceVersion": 8, "published.metadata.title": "New published title" }));
    const published = await measured(cached, page("/contact/"));
    expect(published.body.renderContext.page.title).toBe("New published title");
    expect(published.body.contextReceipt.contextRevision).toBe(5);
    await bump(transaction => transaction.update(firestore.doc("cmsPages/contact"), { publiclyVisible: false }), { withdrawal: true });
    const withdrawn = await measured(cached, page("/contact/"));
    expect(withdrawn.body.renderContext.page).toBeNull();
    expect(JSON.stringify(withdrawn.body)).not.toContain("New published title");

    await measured(cached, page("/"));
    await bump(transaction => transaction.update(firestore.doc("cmsPosts/fixture-post-00"), { publiclyVisible: false }), { withdrawal: true });
    const home = await measured(cached, page("/"));
    expect(home.body.renderContext.posts).toHaveLength(19);
    expect(JSON.stringify(home.body)).not.toContain("Fixture Post 0\"");
  });

  it("applies release and operator controls without a context revision", async () => {
    await seedOwnedHomeDecisionFixture(firestore);
    const { cached } = handlers();
    expect((await measured(cached, page())).body.kind).toBe("page");
    await firestore.doc(ownership.PAGE_CAPABILITY_PATH).update({ servingEnabled: false });
    await firestore.doc("system/publicDeployment/noBuildPageOwners/home").update({ servingEnabled: false });
    expect((await measured(cached, page())).statusCode).toBe(503);
    await firestore.doc(ownership.PAGE_CAPABILITY_PATH).update({ servingEnabled: true });
    await firestore.doc("system/publicDeployment/noBuildPageOwners/home").update({ servingEnabled: true });
    expect((await measured(cached, page())).body.kind).toBe("page");
    // The runtime admission record is the operator pause.
    await firestore.doc("system/noBuildPostAdmission").update({ revision: 8, enabled: false });
    const paused = await measured(cached, page());
    expect(paused.reads).toBeGreaterThan(cache.VALIDATOR_PATHS.length);
  });

  it("rebuilds after the time bound and never caches a release in progress", async () => {
    let now = 0;
    const { fresh, cached } = handlers({ clock: () => now });
    await measured(fresh, page("/contact/")); // later reads in this revision reuse its shared reads
    const full = (await measured(fresh, page("/contact/"))).reads;
    await measured(cached, page("/contact/"));
    now = cache.DEFAULT_TTL_MS - 1;
    expect((await measured(cached, page("/contact/"))).reads).toBe(cache.VALIDATOR_PATHS.length);
    now = cache.DEFAULT_TTL_MS;
    expect((await measured(cached, page("/contact/"))).reads).toBe(full + cache.VALIDATOR_PATHS.length);
    await firestore.doc("system/publicDeployment").update({ state: "candidate" });
    await measured(cached, page("/contact/"));
    expect((await measured(cached, page("/contact/"))).reads).toBeGreaterThan(cache.VALIDATOR_PATHS.length);
  });

  const TEN_MINUTES = 10 * 60_000;
  // A fixed noon keeps these tests away from midnight in New York, which ends every reuse time.
  const noon = Date.parse("2026-12-23T17:00:00.000Z");
  const stopClock = () => vi.useFakeTimers({ toFake: ["Date"], now: noon });
  const digestOf = reply => reply.headers["x-njpbs-public-decision-digest"];
  const reuseUntil = reply => Number(reply.headers["x-njpbs-public-decision-reuse-until"]);
  const isCurrent = async (handler, digest) => {
    const { body, reads: used } = await measured(handler, { mode: "public-decision-current-v1", digest });
    return [body.current, used];
  };
  const checks = cache.VALIDATOR_PATHS.length;

  it.each([["context Home", "/", false], ["context Page", "/contact/", false], ["owned Home", "/", true]])(
    "names the digest and the reuse time of a %s", async (_name, path, owned) => {
      if (owned) await seedOwnedHomeDecisionFixture(firestore);
      stopClock();
      const { fresh, cached } = handlers();
      const miss = await measured(cached, page(path));
      const hit = await measured(cached, page(path));
      expect(digestOf(miss)).toMatch(/^[a-f0-9]{64}$/);
      expect(reuseUntil(miss)).toBe(noon + TEN_MINUTES);
      expect([digestOf(hit), reuseUntil(hit)]).toEqual([digestOf(miss), reuseUntil(miss)]);
      expect(digestOf(await measured(fresh, page(path)))).toBeUndefined();
      expect(await isCurrent(cached, digestOf(miss))).toEqual([true, checks]);
    });

  it("ends the digest at an edit, a withdrawal, a pause and a release, and refuses an unknown request", async () => {
    const { cached } = handlers();
    const digest = async () => digestOf(await measured(cached, page("/contact/")));
    let known = await digest();
    for (const change of [
      () => bump(transaction => transaction.update(firestore.doc("cmsPages/contact"), { version: 9 })),
      () => bump(transaction => transaction.update(firestore.doc("cmsPosts/fixture-post-00"), { publiclyVisible: false }), { withdrawal: true }),
      () => firestore.doc("system/noBuildPostAdmission").set({ schemaVersion: 2, revision: 8, enabled: false }),
    ]) {
      expect((await isCurrent(cached, known))[0]).toBe(true);
      await change();
      expect((await isCurrent(cached, known))[0]).toBe(false);
      known = await digest();
    }
    // A draft save changes no public document.
    await firestore.doc("cmsPages/contact").update({ title: "Another working title" });
    expect((await isCurrent(cached, known))[0]).toBe(true);
    await firestore.doc("system/publicDeployment").update({ state: "candidate" });
    expect((await isCurrent(cached, known))[0]).toBe(false);
    expect(await digest()).toBeUndefined();
    for (const body of [{ digest: "x" }, { digest: known, path: "/" }, {}]) {
      expect((await measured(cached, { mode: "public-decision-current-v1", ...body })).statusCode).toBe(400);
    }
  });

  it("lets a stored Page serve once more after an edit elsewhere, but not after a withdrawal, a setting, a pause or its own publication", async () => {
    const ownerRef = firestore.doc(`${ownership.PAGE_OWNER_COLLECTION}/contact`);
    await bump(transaction => {
      const document = { id: "contact", template: "genericPage", section: "about", version: 1, title: "Contact", blocks: [],
        status: "published", publiclyVisible: true, publishAt: "2026-10-12T11:00:00.000Z" };
      document.published = snapshots.createPublishedSnapshot({ collection: "cmsPages", document,
        publishedAt: document.publishAt, publishedBy: "fixture-editor" });
      transaction.set(firestore.doc("cmsPages/contact"), document);
      transaction.set(ownerRef, { schemaVersion: 1, pageId: "contact", rendererSha, servingEnabled: true, generation: 5,
        operationId: "C".repeat(20), sourceVersion: 1, visible: true, path: "/contact/", ownedPaths: ["/contact/"],
        snapshotDigest: ownership.digest(document.published), runtime: { owner: "cloudflare", release: rendererSha } });
      transaction.set(ownership.pageRouteRef(firestore, "/contact/"), { schemaVersion: 1, pageId: "contact", path: "/contact/" });
      transaction.set(firestore.doc("system/noBuildPostAdmission"), { schemaVersion: 2, revision: 1, enabled: true,
        families: { pages: { mode: "all" } }, backgroundBucket: "njpbs-dev-public-artifacts" });
    });
    const { cached } = handlers();
    const removalOf = reply => reply.headers["x-njpbs-public-decision-removal-digest"];
    const store = async () => {
      const reply = await measured(cached, page("/contact/"));
      expect(reply.body.kind).toBe("page");
      return { digest: digestOf(reply), removal: { digest: removalOf(reply), pageId: "contact" } };
    };
    const ask = async stored => (await measured(cached, { mode: "public-decision-current-v1", ...stored })).body;
    let stored = await store();
    expect(removalOf(await measured(cached, page("/contact/")))).toBe(stored.removal.digest);
    expect(await ask(stored)).toEqual({ kind: "decision-current", current: true });
    const edits = [
      [true, () => bump(transaction => transaction.update(firestore.doc("cmsPosts/fixture-post-01"), { version: 9 }))],
      [false, () => bump(transaction => transaction.update(firestore.doc("cmsPosts/fixture-post-00"), { publiclyVisible: false }), { withdrawal: true })],
      // The alert banner of the site is a setting (functions/settings.js publishes it with this option).
      [false, () => bump(undefined, { settingsPublication: true })],
      [false, () => bump(transaction => transaction.update(ownerRef, { operationId: "D".repeat(20) }))],
      [false, () => firestore.doc("system/noBuildPostAdmission").update({ revision: 2 })],
      [false, () => firestore.doc(ownership.PAGE_CAPABILITY_PATH).update({ servingEnabled: false })],
    ];
    for (const [renewable, edit] of edits) {
      await edit();
      expect(await ask(stored)).toEqual({ kind: "decision-current", current: false, renewable });
      if (edit !== edits.at(-1)[1]) stored = await store();
    }
    await firestore.doc("system/publicDeployment").update({ state: "candidate" });
    expect((await ask(stored)).renewable).toBe(false);
    for (const removal of [null, {}, { digest: "x", pageId: "contact" }, { digest: stored.digest, pageId: "a/b" }])
      expect((await measured(cached, { mode: "public-decision-current-v1", digest: stored.digest, removal })).statusCode).toBe(400);
  });

  it("keeps Home strict: its reply names no removal digest", async () => {
    await seedOwnedHomeDecisionFixture(firestore);
    const { cached } = handlers();
    const home = await measured(cached, page("/"));
    expect([home.body.kind, home.headers["x-njpbs-public-decision-removal-digest"]]).toEqual(["page", undefined]);
  });

  it("ends the reuse time of Home at a scheduled Post, a pin end and a banner start", async () => {
    stopClock();
    const { cached } = handlers();
    const soon = minutes => new Date(noon + minutes * 60_000).toISOString();
    const scheduled = soon(6);
    await bump(transaction => transaction.update(firestore.doc("cmsPosts/fixture-post-01"), { publishAt: scheduled }));
    const waiting = await measured(cached, page("/"));
    expect(waiting.text).not.toContain("fixture-post-01");
    expect(reuseUntil(waiting)).toBe(Date.parse(scheduled));
    // Another Page does not show Home's Posts, so their times do not limit it.
    expect(reuseUntil(await measured(cached, page("/contact/")))).toBe(noon + TEN_MINUTES);
    const pinned = soon(4);
    await bump(transaction => transaction.update(firestore.doc("cmsPages/home"), {
      "published.metadata.homeHero": { mode: "tag", source: "cms_posts", value: "home",
        pins: [{ source: "cms_posts", sourceId: "fixture-post-02", endsAt: pinned }] } }));
    const pins = await measured(cached, page("/"));
    expect(pins.statusCode, JSON.stringify(pins.body).slice(0, 300)).toBe(200);
    expect(reuseUntil(pins)).toBe(Date.parse(pinned));
    const banner = soon(2);
    await bump(transaction => transaction.set(firestore.doc("cmsSettings/public-homepage-banner"), { version: 3,
      published: { schemaVersion: 2, sourceVersion: 2, publishedAt: "2026-10-26T17:00:00.000Z",
        values: { enabled: true, njDecides: true, message: "", liveLabel: "Live", startsAt: banner } } }));
    for (const path of ["/", "/contact/"])
      expect(reuseUntil(await measured(cached, page(path)))).toBe(Date.parse(banner));
  });

  it("shows a Post on time when it is scheduled for 90 seconds later", async () => {
    stopClock();
    const { cached } = handlers();
    const scheduled = noon + 90_000;
    await bump(transaction => transaction.update(firestore.doc("cmsPosts/fixture-post-01"), { publishAt: new Date(scheduled).toISOString() }));
    const before = await measured(cached, page("/"));
    expect([before.text.includes("fixture-post-01"), reuseUntil(before)]).toEqual([false, scheduled]);
    // A visitor after the first lease starts another one, which ends when the Post starts.
    vi.setSystemTime(noon + 61_000);
    const between = await measured(cached, page("/"));
    expect([between.text.includes("fixture-post-01"), Number(between.headers["x-njpbs-public-decision-valid-until"])])
      .toEqual([false, scheduled]);
    vi.setSystemTime(scheduled);
    const after = await measured(cached, page("/"));
    expect([after.text.includes("fixture-post-01"), reuseUntil(after)]).toEqual([true, scheduled + TEN_MINUTES]);
    // No write happened, so only the reuse time separates the two pages.
    expect(digestOf(after)).toBe(digestOf(before));
  });

  it("builds Home once for all instances, until a change or a time on the page", async () => {
    stopClock();
    const instance = () => handlers().cached;
    const shared = firestore.doc("system/publicDeployment/sharedDecisions/home");
    const start = noon + 90 * 60_000;
    await bump(transaction => transaction.update(firestore.doc("cmsPosts/fixture-post-01"), { publishAt: new Date(start).toISOString() }));
    const built = await measured(instance(), page("/"));
    expect(built.reads).toBeGreaterThan(checks + 1);
    const taken = await measured(instance(), page("/"));
    expect([taken.reads, taken.text]).toEqual([checks + 1, built.text]);
    expect([digestOf(taken), reuseUntil(taken)]).toEqual([digestOf(built), noon + TEN_MINUTES]);
    // An hour without a change costs one read in a new instance, and the leases stay short.
    vi.setSystemTime(noon + 60 * 60_000);
    const later = await measured(instance(), page("/"));
    expect([later.reads, Number(later.headers["x-njpbs-public-decision-valid-until"])]).toEqual([checks + 1, noon + 61 * 60_000]);
    vi.setSystemTime(start - 1_000);
    expect(reuseUntil(await measured(instance(), page("/")))).toBe(start);
    vi.setSystemTime(start);
    const scheduled = await measured(instance(), page("/"));
    expect([later.text.includes("fixture-post-01"), scheduled.text.includes("fixture-post-01")]).toEqual([false, true]);
    // A withdrawal shows on the next request of every instance.
    const warm = instance();
    await measured(warm, page("/"));
    await bump(transaction => transaction.update(firestore.doc("cmsPosts/fixture-post-00"), { publiclyVisible: false }), { withdrawal: true });
    for (const handler of [warm, instance()])
      expect((await measured(handler, page("/"))).text).not.toContain("fixture-post-00");
    expect((await shared.get()).exists).toBe(true);
  });

  it.each([
    ["is missing", ref => ref.delete()],
    ["has another identity", ref => ref.update({ identity: "old" })],
    ["has no reply", ref => ref.update({ gzip: "text" })],
  ])("builds Home again when the shared reply %s", async (_name, damage) => {
    const built = await measured(handlers().cached, page("/"));
    await damage(firestore.doc("system/publicDeployment/sharedDecisions/home"));
    const again = await measured(handlers().cached, page("/"));
    expect(again.reads).toBeGreaterThan(checks + 1);
    expect(again.text).toBe(built.text);
    expect((await measured(handlers().cached, page("/"))).reads).toBe(checks + 1);
  });

  it("answers when the shared reply cannot be read or written", async () => {
    const original = DocumentReference.prototype;
    const broken = ["get", "set"].map((method) => {
      const real = original[method];
      return vi.spyOn(original, method).mockImplementation(function (...args) {
        if (this.path.includes("/sharedDecisions/")) return Promise.reject(Object.assign(new Error("down"), { code: 14 }));
        return real.apply(this, args);
      });
    });
    try {
      expect((await measured(handlers().cached, page("/"))).statusCode).toBe(200);
    } finally {
      broken.forEach((spy) => spy.mockRestore());
    }
  });

  it("does not share Home while a release is in progress", async () => {
    await firestore.doc("system/publicDeployment").update({ state: "candidate" });
    await measured(handlers().cached, page("/"));
    expect((await firestore.doc("system/publicDeployment/sharedDecisions/home").get()).exists).toBe(false);
  });

  it("gives no reuse time to Home when the newsletters cannot be read", async () => {
    const batch = firestore.batch();
    for (let index = 0; index <= 1000; index++) {
      batch.set(firestore.doc(`cmsPosts/newsletter-${index}`), { type: "newsletter", status: "archived", version: 1 });
    }
    await batch.commit();
    await bump();
    const { cached } = handlers();
    const home = await measured(cached, page("/"));
    expect(home.body.renderContext.homeNewsletters).toEqual({ status: "error" });
    expect([digestOf(home), home.headers["x-njpbs-public-decision-reuse-until"]]).toEqual([undefined, undefined]);
    expect((await firestore.doc("system/publicDeployment/sharedDecisions/home").get()).exists).toBe(false);
  });

  it("gives no reuse time to Staff", async () => {
    const { cached } = handlers();
    const staff = await measured(cached, page("/staff/"));
    expect(staff.body.kind).toBe("context-page");
    expect(digestOf(staff)).toBeUndefined();
  });

  it.each(["/live/", "/schedule/"])("names the digest and the reuse time of %s until the lineup changes", async path => {
    packetFixture = await schedulePacketFixture({ firestore, rendererSha, generation: 5, boundary: packetBoundary });
    const cached = content.createCmsGetPublicPageHandler({ firestore, log: { error() {} },
      currentCodeRequest: packetFixture.request, decisionCache: cache.createPublicDecisionCache() });
    const first = await measured(cached, page(path));
    expect(reuseUntil(first)).toBeLessThanOrEqual(Date.now() + TEN_MINUTES);
    expect(reuseUntil(first)).toBeGreaterThan(Date.now());
    expect(await isCurrent(cached, digestOf(first))).toEqual([true, checks]);
    expect(reuseUntil(await measured(cached, page(path)))).toBe(reuseUntil(first));
    // The 7 AM and 7 PM lineup refresh writes the public context.
    await bump();
    expect((await isCurrent(cached, digestOf(first)))[0]).toBe(false);
  });

  it("sends gzip only when the caller accepts it", async () => {
    const { fresh, cached } = handlers();
    const plain = await measured(fresh, page("/"));
    const zipped = await measured(cached, page("/"), { "accept-encoding": "gzip, deflate, br" });
    expect(zipped.headers["content-encoding"]).toBe("gzip");
    expect(zipped.text).toBe(plain.text);
    const hit = await measured(cached, page("/"));
    expect(hit.headers["content-encoding"]).toBeUndefined();
    expect(hit.text).toBe(plain.text);
    expect(cache.acceptsGzip({ headers: { "accept-encoding": "gzip;q=0, br" } })).toBe(false);
  });
});

describe("public Post decisions", () => {
  const sha = "a".repeat(40);
  const actor = { uid: "editor-fixture", email: "editor@example.test",
    principal: { id: "editor-fixture", grants: [{ role: "editor", sections: ["news"] }] } };
  const quiet = { info() {}, warn() {}, error() {} };
  const post = path => ({ mode: "no-build-post-v1", path, rendererSha: sha, method: "GET" });
  async function invoke(handler, body) {
    const result = { code: 200, set() { return this; }, status(code) { this.code = code; return this; },
      json(value) { this.body = value; return this; } };
    await handler({ method: "POST", body, headers: {}, ip: "127.0.0.1" }, result);
    return result;
  }
  const saveHandler = () => save.createCmsSaveHandler({ firestore: db, requirePrincipalFn: async () => actor,
    now: () => "2026-10-11T12:00:00.000Z", enablePublishSnapshot: true, log: quiet,
    assertPublishReadyFn: async () => { throw new Error("Full-build dispatch is outside this publication"); } });
  beforeEach(async () => {
    vi.stubEnv("CMS_PUBLISH_TRANSPORT", "serializer");
    await clearEmulatorFirestore(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${db.projectId}/databases/(default)/documents`, { method: "DELETE" });
    await db.doc("system/noBuildPostAdmission").set({ schemaVersion: 2, revision: 1, enabled: true,
      families: { posts: { mode: "all" } }, backgroundBucket: "fixture-bucket" });
    await db.doc("system/publicDeployment").set({ ...deployment.initialPublicDeploymentPointer(), activeGeneration: 1,
      activeDeploymentId: "11111111-1111-4111-8111-111111111111", activeCommitSha: sha,
      lastReservedGeneration: 1, newestEligibleGeneration: 1, newestEligibleBuildBatchId: "baseline", mediaLifecycleReady: true });
    await db.doc(registry.CAPABILITY_PATH).set({ schemaVersion: 2, rendererSha: sha, servingEnabled: true, generation: 1 });
    await db.doc("system/publicDeployment/contexts/public").set({ schemaVersion: 1, revision: 1 });
    await db.doc("system/cmsPublicationRuntime").set({ schemaVersion: 1, phase: "ready", commitSha: sha, serializerId: "node-compute-publisher",
      cloud: { phase: "ready", commitSha: sha, serializerId: "cloudflare-publisher" } });
    await db.doc("sections/news").set({ label: "News" });
    await db.doc("cmsPosts/first").set({ id: "first", type: "post", title: "First title", status: "approved", section: "news",
      slug: "first-story", previousSlugs: [], version: 1, createdBy: actor.uid, tags: [], categories: [], credits: [], blocks: [] });
  });
  afterEach(() => vi.unstubAllEnvs());

  it("caches a Post detail and shows the next publication and withdrawal at once", async () => {
    expect((await invoke(saveHandler(), { collection: "cmsPosts", id: "first", baseVersion: 1, publish: true, document: {} })).code).toBe(200);
    const fresh = content.createCmsGetPublicPageHandler({ firestore: db, log: quiet });
    const cached = content.createCmsGetPublicPageHandler({ firestore: db, log: quiet, decisionCache: cache.createPublicDecisionCache() });
    const before = await measured(fresh, post("/posts/first-story/"));
    await measured(cached, post("/posts/first-story/"));
    const hit = await measured(cached, post("/posts/first-story/"));
    expect(before.body.kind).toBe("post");
    expect(hit.text).toBe(before.text);
    expect(hit.reads).toBe(cache.VALIDATOR_PATHS.length);

    const edit = await invoke(saveHandler(), { collection: "cmsPosts", id: "first", baseVersion: 2,
      document: { title: "Second published title" } });
    expect(edit.code, JSON.stringify(edit.body)).toBe(200);
    // A draft save is not public and leaves the cached reply in place.
    expect((await measured(cached, post("/posts/first-story/"))).reads).toBe(cache.VALIDATOR_PATHS.length);
    expect((await invoke(saveHandler(), { collection: "cmsPosts", id: "first", baseVersion: 3, publish: true, document: {} })).code).toBe(200);
    const republished = await measured(cached, post("/posts/first-story/"));
    expect(republished.body.receipt.sourceVersion).toBeGreaterThan(before.body.receipt.sourceVersion);
    expect(JSON.stringify(republished.body)).toContain("Second published title");

    const removal = await invoke(lifecycle.createCmsTransitionContentHandler({ firestore: db,
      requirePrincipalFn: async () => actor, log: quiet }), { collection: "cmsPosts", id: "first", baseVersion: 4, action: "unpublish" });
    expect(removal.code, JSON.stringify(removal.body)).toBe(200);
    const gone = await measured(cached, post("/posts/first-story/"));
    expect(gone.body.kind).toBe("gone");
    expect(JSON.stringify(gone.body)).not.toContain("Second published title");
  });

  it("applies the operator pause on the next request", async () => {
    expect((await invoke(saveHandler(), { collection: "cmsPosts", id: "first", baseVersion: 1, publish: true, document: {} })).code).toBe(200);
    const cached = content.createCmsGetPublicPageHandler({ firestore: db, log: quiet, decisionCache: cache.createPublicDecisionCache() });
    expect((await measured(cached, post("/posts/first-story/"))).body.kind).toBe("post");
    await db.doc("system/noBuildPostAdmission").update({ revision: 2, enabled: false });
    expect((await measured(cached, post("/posts/first-story/"))).reads).toBeGreaterThan(cache.VALIDATOR_PATHS.length);
  });

  it("keeps an admitted Post catalog until a change, and a withdrawal ends it at once", async () => {
    expect((await invoke(saveHandler(), { collection: "cmsPosts", id: "first", baseVersion: 1, publish: true, document: {} })).code).toBe(200);
    let now = 0;
    const cached = content.createCmsGetPublicPageHandler({ firestore: db, log: quiet,
      decisionCache: cache.createPublicDecisionCache({ clock: () => now }) });
    const catalog = post("/_publication.json");
    const detail = post("/posts/first-story/");
    expect((await measured(cached, catalog)).body.kind).toBe("receipts");
    expect((await measured(cached, detail)).body.kind).toBe("post");
    now = 60_000;
    expect((await measured(cached, catalog)).reads).toBe(cache.VALIDATOR_PATHS.length);
    expect((await measured(cached, detail)).reads).toBeGreaterThan(cache.VALIDATOR_PATHS.length);
    now = 24 * 60 * 60_000;
    expect((await measured(cached, catalog)).reads).toBe(cache.VALIDATOR_PATHS.length);
    const removal = await invoke(lifecycle.createCmsTransitionContentHandler({ firestore: db,
      requirePrincipalFn: async () => actor, log: quiet }), { collection: "cmsPosts", id: "first", baseVersion: 2, action: "unpublish" });
    expect(removal.code, JSON.stringify(removal.body)).toBe(200);
    const changed = await measured(cached, catalog);
    expect(changed.reads).toBeGreaterThan(cache.VALIDATOR_PATHS.length);
    expect(changed.body).not.toMatchObject({ receipt: { visible: true } });
  });

  it("builds the story list once for all instances and shows the next publication and withdrawal at once", async () => {
    const instance = () => content.createCmsGetPublicPageHandler({ firestore: db, log: quiet, decisionCache: cache.createPublicDecisionCache() });
    const change = async (body) => expect((await invoke(saveHandler(), { collection: "cmsPosts", id: "first", ...body })).code).toBe(200);
    await change({ baseVersion: 1, publish: true, document: {} });
    const catalog = post("/_publication.json");
    const version = (reply) => (reply.body.receipt ?? reply.body.catalog.posts[0]).sourceVersion;
    const built = await measured(instance(), catalog);
    const taken = await measured(instance(), post("/_content-status.json"));
    expect([taken.reads, taken.text]).toEqual([cache.VALIDATOR_PATHS.length + 1, built.text]);
    await change({ baseVersion: 2, document: { title: "Second published title" } });
    await change({ baseVersion: 3, publish: true, document: {} });
    const published = await measured(instance(), catalog);
    expect(version(published)).toBeGreaterThan(version(built));
    const removal = await invoke(lifecycle.createCmsTransitionContentHandler({ firestore: db,
      requirePrincipalFn: async () => actor, log: quiet }), { collection: "cmsPosts", id: "first", baseVersion: 4, action: "unpublish" });
    expect(removal.code, JSON.stringify(removal.body)).toBe(200);
    expect((await measured(instance(), catalog)).body).not.toMatchObject({ receipt: { visible: true } });
  });

  it("reads shared media and its deployment fence once per detail or catalog transaction", async () => {
    const projection = { mimeType: "image/webp", width: 1600, height: 900,
      url: "https://media.njpbs.org/cms-media/news/shared/photo.webp", altText: "Shared image" };
    await db.doc("media_assets/shared-image").set({ lifecycle: "active", source: "upload", ...projection });
    await db.doc("media_assets_public/shared-image").set(projection);
    const first = db.doc("cmsPosts/first");
    await first.update({ heroImage: "shared-image", heroImageAlt: "Shared image" });
    await db.doc("cmsPosts/second").set({ ...(await first.get()).data(), id: "second", slug: "second-story" });
    for (const id of ["first", "second"]) {
      const saved = await invoke(saveHandler(), { collection: "cmsPosts", id, baseVersion: 1, publish: true, document: {} });
      expect(saved.code, JSON.stringify(saved.body)).toBe(200);
    }
    const handler = content.createCmsGetPublicPageHandler({ firestore: db, log: quiet });
    for (const [path, kind] of [["/posts/first-story/", "post"], ["/_publication.json", "receipts"]]) {
      vi.mocked(Transaction.prototype.getAll).mockClear();
      vi.mocked(Transaction.prototype.get).mockClear();
      const result = await measured(handler, post(path));
      expect(result.body.kind).toBe(kind);
      const paths = vi.mocked(Transaction.prototype.getAll).mock.calls.flat()
        .filter(ref => ref instanceof DocumentReference).map(ref => ref.path);
      const singleReads = vi.mocked(Transaction.prototype.get).mock.calls.flat()
        .filter(ref => ref instanceof DocumentReference).map(ref => ref.path);
      expect(paths.filter(path => path === "media_assets/shared-image")).toHaveLength(1);
      expect(paths.filter(path => path === "media_assets_public/shared-image")).toHaveLength(1);
      expect(singleReads.filter(path => path === "system/publicDeployment")).toHaveLength(1);
      expect(singleReads.filter(path => path === "cmsPages/home")).toHaveLength(1);
      if (kind === "receipts") expect(result.body.catalog.posts).toHaveLength(2);
      else {
        expect(result.body.published.assets).toEqual([{ id: "shared-image", url: projection.url,
          mimeType: projection.mimeType, width: projection.width, height: projection.height }]);
      }
    }
  });
});
