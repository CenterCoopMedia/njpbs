import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { isolatedFirestore } from "../helpers/emulator-firestore.js";
const db = isolatedFirestore("home-refresh-health.test.js");
import alerts from "../../functions/lib/post-background-alerts.js";

// The task times come from Firestore itself, so these cases start at the real time.
const minute = 60_000;
const release = "a".repeat(40);
const homeOperation = "HOMEpageoperation001";
const ownerRef = db.doc("system/publicDeployment/noBuildPageOwners/home");
const markerRef = db.doc("cmsBackgroundOutputs/home");
const statusRef = db.doc("system/publishingStatus");
const taskRef = id => db.doc(`cmsPublishQueue/${id}/homePageRefresh/home`);
const first = "POSTrefreshoperat001";
const second = "POSTrefreshoperat002";
const exhausted = { status: "failed", attempts: 4, claim: null, nextAttemptAt: null };
let time, messages, start;

async function publishStory(id = first, revision = 1, extra = {}) {
  await taskRef(id).set({ schemaVersion: 1, owner: "page-no-build-v1", pageId: "home", revision, status: "pending", ...extra });
  await ownerRef.update({ homeRefresh: { schemaVersion: 1, revision, sourceOperationId: id, status: "pending", taskPath: taskRef(id).path } });
  return (await taskRef(id).get()).createTime.toMillis();
}
const verify = () => ownerRef.update({ "homeRefresh.status": "verified" });
async function check(at) {
  time = at;
  await alerts.checkPostBackgroundAlerts({ firestore: db, now: () => time, log: { info() {}, error() {} },
    send: async message => { messages.push(message); } });
}
const failedHome = async () => (await statusRef.get()).data()?.failed?.home;

beforeAll(() => {
  if (!/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? "")) throw new Error("Use a local demo Firestore emulator");
});
beforeEach(async () => {
  messages = [];
  await Promise.all(["cmsPublishQueue", "cmsBackgroundOutputs", "system"].map(name => db.recursiveDelete(db.collection(name))));
  await ownerRef.set({ pageId: "home", ownedPaths: ["/", "/_home-sources.json"], operationId: homeOperation });
  await markerRef.set({ schemaVersion: 1, owner: "page-no-build-v1", pageId: "home", ownerPath: ownerRef.path });
  start = await publishStory();
});
afterAll(() => db.terminate());

describe("the alarm while a Page owns the homepage", () => {
  it("tells the operator and staff when every try failed, and ends only when a refresh is proven", async () => {
    await taskRef(first).update(exhausted);
    await check(start + 8 * minute);
    expect(messages).toEqual([expect.stringMatching(/^NJ PBS home: No automatic try could confirm/)]);
    expect(await failedHome()).toEqual({ since: start, failedAt: start + 8 * minute, checkedAt: start + 8 * minute });
    // A newer story gets new tries. Those prove nothing yet, and one outage sends one message.
    await publishStory(second, 2, { waitingSince: start });
    await check(start + 9 * minute);
    expect((await failedHome()).since).toBe(start);
    await taskRef(second).update(exhausted);
    await check(start + 17 * minute);
    expect(messages).toHaveLength(1);
    await verify();
    await check(start + 18 * minute);
    expect(await failedHome()).toBeUndefined();
    expect((await db.doc("system/cmsBackgroundAlerts").get()).data().outputs).toEqual([]);
    expect(messages).toHaveLength(1);
  });

  it.each([
    ["a new refresh", null],
    ["the last try", { attempts: 4, claim: "running" }],
    ["a refresh that waits for its next try", { attempts: 3, claim: null }],
  ])("stays quiet about %s", async (_name, fields) => {
    if (fields) await taskRef(first).update({ ...fields, nextAttemptAt: start + 5 * minute });
    await check(start + 4 * minute);
    expect(messages).toEqual([]);
    expect(await failedHome()).toBeUndefined();
  });

  it("speaks when nothing touches a refresh for 15 minutes, also after a retry by hand", async () => {
    await taskRef(first).update({ attempts: 0, nextAttemptAt: 0, claim: null });
    const touched = (await taskRef(first).get()).updateTime.toMillis();
    await check(touched + 15 * minute - 1);
    expect(messages).toEqual([]);
    await check(touched + 15 * minute);
    expect(messages).toEqual([expect.stringContaining("waits for the homepage for more than 15 minutes")]);
    expect((await failedHome()).since).toBe(start);
  });

  it("speaks when new stories keep replacing a refresh that fails", async () => {
    const later = start + 20 * minute;
    await publishStory(second, 2, { waitingSince: start, attempts: 1, claim: "running", nextAttemptAt: later + minute });
    await check(later);
    expect(messages).toEqual([]);
    await taskRef(second).update({ triedBefore: true });
    await check(later);
    expect(messages).toHaveLength(1);
    expect((await failedHome()).since).toBe(start);
  });

  it("sees a recovery that a new story replaced before the next look", async () => {
    await taskRef(first).update(exhausted);
    await check(start + 8 * minute);
    const provenAt = start + 8 * minute + 1;
    await publishStory(second, 2, { provenAt });
    await check(start + 9 * minute);
    expect(await failedHome()).toBeUndefined();
    await taskRef(second).update(exhausted);
    await check(start + 16 * minute);
    expect((await failedHome()).since).toBeGreaterThanOrEqual(provenAt);
    expect(messages).toHaveLength(2);
  });

  it("holds a late refresh while publishing is paused, but not a failed one", async () => {
    await db.doc("system/cmsPublicationRuntime").set({ schemaVersion: 1, phase: "paused", commitSha: release, serializerId: "node-compute-publisher",
      cloud: { phase: "paused", commitSha: release, serializerId: "cloudflare-publisher" } });
    await check(start + 30 * minute);
    expect(messages).toEqual([]);
    expect(await failedHome()).toBeUndefined();
    await taskRef(first).update(exhausted);
    await check(start + 31 * minute);
    expect(messages).toHaveLength(1);
  });

  it("does not call a replaced refresh repaired before the new homepage is proven", async () => {
    await taskRef(first).update(exhausted);
    await check(start + 8 * minute);
    await ownerRef.update({ "homeRefresh.status": "superseded" });
    const queue = db.doc(`cmsPublishQueue/${homeOperation}`);
    await queue.set({ status: "pending" });
    await check(start + 9 * minute);
    expect(await failedHome()).toBeDefined();
    await queue.update({ status: "success" });
    await check(start + 10 * minute);
    expect(await failedHome()).toBeUndefined();
    expect(messages).toHaveLength(1);
  });

  it("speaks when the homepage version that replaced a waiting refresh cannot be proven", async () => {
    await taskRef(first).update({ status: "superseded", claim: null, nextAttemptAt: null });
    await ownerRef.update({ "homeRefresh.status": "superseded" });
    const queue = db.doc(`cmsPublishQueue/${homeOperation}`);
    await queue.set({ status: "pending", attempts: 1, claim: "running", nextAttemptAt: start + 20 * minute });
    await check(start + 19 * minute);
    expect(messages).toEqual([]);
    await queue.update(exhausted);
    await check(start + 20 * minute);
    expect(messages).toEqual([expect.stringContaining("No automatic try could confirm")]);
    expect((await failedHome()).since).toBe(start);
  });

  it("reports an unreadable refresh once to the operator and never to staff", async () => {
    await taskRef(first).update({ revision: 7 });
    await check(start + minute);
    await check(start + 10 * minute);
    expect(messages).toEqual([expect.stringContaining("state is unreadable")]);
    expect(await failedHome()).toBeUndefined();
    expect((await markerRef.get()).data().pendingSince).toBe(start + minute);
    await verify();
    await check(start + 11 * minute);
    expect((await markerRef.get()).data().pendingSince).toBeNull();
  });
});
