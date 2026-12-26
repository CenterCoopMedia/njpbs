import { createHash, randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { isolatedFirestore, clearEmulatorFirestore } from "../helpers/emulator-firestore.js";
import choice from "../../functions/lib/staff-email-choice.js";
import mail from "../../functions/staff-access-email.js";
import mediaAlerts from "../../functions/media-alerts.js";
import signals from "../../functions/lib/staff-notice-signals.js";
import staffNotices from "../../functions/staff-notices.js";

const { sendStaffNotices, holdAlertNotice, renderStaffNoticeEmail } = staffNotices;
const firestore = isolatedFirestore("staff-notices");
const NOON = "2026-12-23T17:00:00.000Z"; // 12:00 PM ET
const at = (value) => new Date(value);
const before = (iso, minutes) => new Date(Date.parse(iso) - minutes * 60_000).toISOString();

let work;
let sendEmail;
const run = (now = NOON, overrides = {}) =>
  sendStaffNotices({
    firestore,
    now: () => at(now),
    sendEmail,
    adminOrigin: "https://admin.example.org",
    // Something of this person is new in each run. The describe "who gets email" tests how a run finds that.
    readSignalsFn: async () => new Map([["staff-1", { [randomUUID()]: "story_failed" }]]),
    readYourWorkFn: async () => work,
    ...overrides,
  });
const story = (extra = {}) => ({
  id: "story-1",
  kind: "post",
  title: "Harbor story",
  state: "not_live",
  fault: true,
  at: before(NOON, 20),
  ...extra,
});
const video = (state, extra = {}) => ({
  id: "video-1",
  kind: "video",
  sourceId: "library",
  title: "Harbor interview",
  state,
  at: before(NOON, 60),
  ...extra,
});
const setLevel = (level) => firestore.doc("users/staff-1").update({ "preferences.staffEmail.level": level });
const subjects = () => sendEmail.mock.calls.map(([message]) => message.subject);

beforeEach(async () => {
  await clearEmulatorFirestore(
    `http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/demo-njpbs/databases/(default)/documents`,
    { method: "DELETE" },
    firestore,
  );
  vi.unstubAllEnvs();
  work = { files: [], drafts: [], published: [] };
  sendEmail = vi.fn(async () => ({ provider: "test", delivered: true }));
  await firestore
    .doc("users/staff-1")
    .set({ email: "staff-1@example.org", displayName: "Riley Staff", role: "editor" });
  await firestore.doc("staffNotices/job").set({ startedAt: at("2026-07-01T00:00:00.000Z"), morning: null, seen: {}, again: [] });
});

describe("who gets email", () => {
  const all = (now, overrides) => run(now, { readSignalsFn: undefined, readYourWorkFn: undefined, registryFn: () => new Map(), ...overrides });
  const post = (id, fields) =>
    firestore.doc(`cmsPosts/${id}`).set({
      type: "post", status: "published", title: `Story ${id}`, section: "news", version: 2, contentVersion: 1,
      publiclyVisible: true, createdBy: "staff-1", updatedBy: "staff-1", createdAt: before(NOON, 600),
      updatedAt: before(NOON, 20), publishBuildPending: false, publicSourceVersion: 1,
      published: { sourceVersion: 2, contentVersion: 1, publishedAt: before(NOON, 20), metadata: { slug: id } },
      publishBuildSettlement: { status: "failed", sourceVersion: 2, operation: "publish" },
      ...fields,
    });
  const job = () => firestore.doc("staffNotices/job");
  const states = (result) => Object.fromEntries(Object.entries(result).map(([uid, { state }]) => [uid, state]));
  beforeEach(async () => {
    await firestore.doc("system/staffAccessActivation").set({ schema: 1, state: "active", cleanScan: true });
    await firestore.doc("users/staff-1").update({ accessTier: "editor" });
    await firestore.doc("users/staff-2").set({ email: "staff-2@example.org", displayName: "Taylor Staff", accessTier: "editor" });
  });

  it("sends nothing from before the first run, and one email for a failure after it", async () => {
    await job().delete();
    await post("old", {});
    await post("schedule", { status: "draft", published: null, publiclyVisible: false,
      scheduledPublishFailure: { failedAt: before(NOON, 1), plannedFor: before(NOON, 1), reason: "A file is missing." } });
    expect(states(await all())).toEqual({ "staff-1": "nothing", "staff-2": "nothing" });
    expect((await job().get()).get("startedAt").toDate()).toEqual(at(NOON));
    // Nothing new: nobody is read again.
    expect(await all(before(NOON, -10))).toEqual({});
    // The same story is published again after the start, and fails again.
    await post("old", { published: { sourceVersion: 3, contentVersion: 1, publishedAt: before(NOON, -15), metadata: { slug: "old" } },
      publishBuildSettlement: { status: "failed", sourceVersion: 3, operation: "publish" } });
    expect(await all(before(NOON, -20))).toEqual({ "staff-1": { state: "sent", notices: 1 } });
    expect(subjects()).toEqual(["Your update did not go live: Story old"]);
    expect(await all(before(NOON, -30))).toEqual({});
    expect((await job().get()).get("startedAt").toDate()).toEqual(at(NOON));
  });

  it("sends nothing when the start time cannot be read", async () => {
    await post("new", {});
    const failing = new Proxy(firestore, {
      get: (target, name) => name === "collection"
        ? (path) => path === "staffNotices"
          ? { doc: () => ({ get: async () => { throw new Error("unavailable"); } }) } : target.collection(path)
        : typeof target[name] === "function" ? target[name].bind(target) : target[name],
    });
    await expect(all(NOON, { firestore: failing })).rejects.toThrow("unavailable");
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("reads only the people with something new, and all staff once each morning", async () => {
    const readYourWorkFn = vi.fn(async () => ({ files: [], drafts: [], published: [] }));
    const read = async (now) => {
      readYourWorkFn.mockClear();
      await all(now, { readYourWorkFn });
      return readYourWorkFn.mock.calls.map(([{ user }]) => user.uid).sort();
    };
    expect(await read(NOON)).toEqual(["staff-1", "staff-2"]);
    expect(await read(before(NOON, -10))).toEqual([]);
    await post("late", { publishBuildPending: true, publishBuildSettlement: null, published: { sourceVersion: 2, contentVersion: 1,
      publishedAt: before(NOON, -15), metadata: { slug: "late" } } });
    expect(await read(before(NOON, -20))).toEqual([]);
    // Thirty minutes later the story is late. One read is enough while nothing changes.
    expect(await read(before(NOON, -50))).toEqual(["staff-1"]);
    expect(await read(before(NOON, -60))).toEqual([]);
    // The end of a problem is read too, so that the next one is new.
    await post("late", { publicSourceVersion: 2, publishBuildSettlement: null });
    expect(await read(before(NOON, -70))).toEqual(["staff-1"]);
    await holdAlertNotice({ firestore, uid: "staff-2", alertId: "one", now: at(NOON) });
    expect(await read(before(NOON, -80))).toEqual(["staff-2"]);
    // The next day: nobody at night, everybody at 7:00 AM and nobody after it.
    expect(await read("2026-12-24T11:50:00.000Z")).toEqual([]);
    expect(await read("2026-12-24T12:00:00.000Z")).toEqual(["staff-1", "staff-2"]);
    expect(await read("2026-12-24T12:10:00.000Z")).toEqual([]);
  });

  it("finds a failed schedule, a stopped upload and a failed transcript of the person who made them", async () => {
    await all(NOON);
    const later = before(NOON, -30);
    await post("planned", { status: "draft", published: null, publiclyVisible: false, updatedBy: "system:scheduler", createdBy: "staff-2",
      scheduledPublishFailure: { failedAt: before(later, 5), plannedFor: before(later, 5), reason: "A file is missing." } });
    await firestore.doc("mediaSourceUploads/up-1").set({ status: "active", actorUid: "staff-1", sourceId: "library", originalName: "a.mp4",
      createdAt: before(later, 25), stoppedAt: before(later, 12), expiresAt: before(later, -600) });
    await firestore.doc("mediaSourceTranscriptJobs/job-1").set({ requestedBy: "staff-3", assetId: "video-1", sourceId: "library",
      phase: "failed", active: false, createdAt: before(later, 12) });
    const readSignalsFn = vi.fn(signals.readSignals);
    await all(later, { readSignalsFn });
    const found = await readSignalsFn.mock.results[0].value;
    expect(Object.fromEntries([...found].map(([uid, kinds]) => [uid, Object.values(kinds)]))).toEqual({
      "staff-1": ["upload_failed"], "staff-2": ["schedule_failed"], "staff-3": ["transcript_failed"] });
    expect(subjects()).toEqual(["Your scheduled story did not go live: Story planned"]);
  });

  it("reads a person again after a refused email and after a failed read", async () => {
    await all(NOON);
    await post("new", { published: { sourceVersion: 2, contentVersion: 1, publishedAt: before(NOON, -5), metadata: { slug: "new" } } });
    sendEmail.mockRejectedValueOnce(new mail.EmailDeliveryError("busy", { kind: "retryable", status: 503 }));
    expect(states(await all(before(NOON, -10)))).toEqual({ "staff-1": "retry" });
    expect(states(await all(before(NOON, -20), { readYourWorkFn: async () => { throw new Error("unavailable"); } }))).toEqual({ "staff-1": "error" });
    expect(states(await all(before(NOON, -30)))).toEqual({ "staff-1": "sent" });
    expect(await all(before(NOON, -40))).toEqual({});
  });

  it("reads a person again after a part of the work could not be read, and still sends the rest", async () => {
    await all(NOON);
    await post("new", { published: { sourceVersion: 2, contentVersion: 1, publishedAt: before(NOON, -5), metadata: { slug: "new" } } });
    const later = (minutes) => before(NOON, -minutes);
    const partial = (own) => ({ readYourWorkFn: async () => own });
    expect(await all(later(10), partial({ files: [], drafts: null, published: null }))).toEqual({ "staff-1": { state: "nothing", unread: true } });
    expect(await all(later(20), partial({ files: null, drafts: [], published: [story({ at: later(5) })] })))
      .toEqual({ "staff-1": { state: "sent", notices: 1, unread: true } });
    expect(states(await all(later(30)))).toEqual({ "staff-1": "sent" });
    expect(await all(later(40))).toEqual({});
  });

  it("keeps a refused email open when another run ends after it, for an hour at most", async () => {
    await all(NOON);
    await post("new", { published: { sourceVersion: 2, contentVersion: 1, publishedAt: before(NOON, -5), metadata: { slug: "new" } } });
    await post("other", { updatedBy: "staff-2", published: { sourceVersion: 2, contentVersion: 1, publishedAt: before(NOON, -5), metadata: { slug: "other" } } });
    const now = before(NOON, -10);
    const nothing = { files: [], drafts: [], published: [] };
    const failure = { ...nothing, published: [story({ at: before(NOON, -5) })] };
    let refuse;
    let second;
    sendEmail.mockImplementationOnce(async () => {
      // The second run finds that this email is on its way, and it ends after the refusal below.
      await new Promise((resolve) => {
        second = all(now, { readYourWorkFn: async ({ user }) => {
          if (user.uid === "staff-1") return failure;
          resolve();
          await new Promise((done) => { refuse = done; });
          return nothing;
        } });
      });
      throw new mail.EmailDeliveryError("busy", { kind: "retryable", status: 503 });
    });
    const first = await all(now, { readYourWorkFn: async ({ user }) => (user.uid === "staff-1" ? failure : nothing) });
    refuse();
    expect(states(first)).toEqual({ "staff-1": "retry", "staff-2": "nothing" });
    expect(states(await second)).toEqual({ "staff-1": "nothing", "staff-2": "nothing" });
    // The work changed without an email, so the record stays open.
    const idle = { readYourWorkFn: async () => nothing };
    expect(states(await all(before(NOON, -20), idle))).toEqual({ "staff-1": "nothing" });
    expect(await all(before(NOON, -70), idle)).toEqual({});
    expect(states(await all(before(NOON, -30), { readYourWorkFn: async () => failure }))).toEqual({ "staff-1": "sent" });
    expect(await all(before(NOON, -40))).toEqual({});
  });

  it("keeps a failed read of another run that ended first", async () => {
    await all(NOON);
    const now = before(NOON, -10);
    const nothing = { files: [], drafts: [], published: [] };
    const readSignalsFn = async () => new Map(["staff-1", "staff-2"].map((uid) => [uid, { "story-1 story_failed 1": "story_failed" }]));
    const readYourWorkFn = async ({ user }) => {
      // This run read the first person. The other run cannot, and it ends before this one.
      if (user.uid === "staff-2")
        await all(now, { readSignalsFn, readYourWorkFn: async (other) => {
          if (other.user.uid === "staff-1") throw new Error("unavailable");
          return nothing;
        } });
      return nothing;
    };
    await all(now, { readSignalsFn, readYourWorkFn });
    expect((await job().get()).get("again")).toEqual(["staff-1"]);
    const next = { readSignalsFn, readYourWorkFn: async () => nothing };
    expect(states(await all(before(NOON, -20), next))).toEqual({ "staff-1": "nothing" });
    expect(await all(before(NOON, -30), next)).toEqual({});
  });

  it("tells about a video that finished during the 7:00 AM run on the next morning, once", async () => {
    await setLevel("everything");
    const sevenAm = "2026-12-23T12:00:00.000Z";
    const nothing = async () => ({ files: [], drafts: [], published: [] });
    const finished = async () => ({ files: [video("uploaded", { at: before(sevenAm, 1) })], drafts: [], published: [] });
    await all(sevenAm, { readYourWorkFn: nothing });
    expect(await all(before(sevenAm, -10), { readYourWorkFn: finished })).toEqual({});
    await firestore.doc("users/staff-2").update({ active: false });
    expect(await all(before(sevenAm, -1440), { readYourWorkFn: finished })).toEqual({ "staff-1": { state: "sent", notices: 1 } });
    expect(await all(before(sevenAm, -1450), { readYourWorkFn: finished })).toEqual({});
    expect(subjects()).toEqual(["Your video is uploaded: Harbor interview"]);
  });

  it("sees the end of a transcript at any age, and a failed one after a ready one of the file before", async () => {
    const jobRow = (id, fields) => firestore.doc(`mediaSourceTranscriptJobs/${id}`).set({ requestedBy: "staff-2", assetId: "video-1",
      sourceId: "library", phase: "running", active: true, createdAt: before(NOON, 600), ...fields });
    const nothing = async () => ({ files: [], drafts: [], published: [] });
    const later = (minutes) => before(NOON, -minutes);
    const transcript = (state, minutes) => ({ readYourWorkFn: async () =>
      ({ files: [video(state, { at: before(NOON, minutes) })], drafts: [], published: [] }) });
    await firestore.doc("users/staff-2").update({ "preferences.staffEmail.level": "everything" });
    await jobRow("long", {});
    await all(NOON, { readYourWorkFn: nothing });
    // A job that is open is no news. It ends more than ten hours after the request.
    expect(await all(later(10), { readYourWorkFn: nothing })).toEqual({});
    await jobRow("long", { phase: "ready", active: false });
    expect(states(await all(later(20), transcript("transcript_ready", 600)))).toEqual({ "staff-2": "sent" });
    // "Only what needs me": the file was replaced, and the transcript of the new one fails.
    await firestore.doc("users/staff-2").update({ "preferences.staffEmail.level": "needs_me" });
    await jobRow("before", { phase: "ready", active: false, createdAt: later(20) });
    expect(states(await all(later(30), transcript("transcript_ready", -20)))).toEqual({ "staff-2": "nothing" });
    await jobRow("after", { phase: "failed", active: false, createdAt: later(35) });
    expect(states(await all(later(40), transcript("transcript_failed", -35)))).toEqual({ "staff-2": "sent" });
    expect(await all(later(50), { readYourWorkFn: nothing })).toEqual({});
    // A second try is ready, so the failure is over. Another new file fails, and that is a new problem.
    await jobRow("retry", { phase: "ready", active: false, createdAt: later(55) });
    expect(states(await all(later(60), transcript("transcript_ready", -55)))).toEqual({ "staff-2": "nothing" });
    await jobRow("next", { phase: "failed", active: false, createdAt: later(65) });
    expect(states(await all(later(70), transcript("transcript_failed", -65)))).toEqual({ "staff-2": "sent" });
    const failed = "Your transcript did not finish: Harbor interview";
    expect(subjects()).toEqual(["Your transcript is ready: Harbor interview", failed, failed]);
  });

  it("sends the rest when one kind of news cannot be read, and finds that news in a later run", async () => {
    await all(NOON);
    const failing = (name) => new Proxy(firestore, {
      get: (target, field) => field === "collection"
        ? (path) => {
          if (path === name) throw new Error("unavailable");
          return target.collection(path);
        }
        : typeof target[field] === "function" ? target[field].bind(target) : target[field],
    });
    const nothing = { files: [], drafts: [], published: [] };
    const failed = { files: [video("transcript_failed", { at: before(NOON, -2) })], drafts: [], published: [] };
    await firestore.doc("mediaSourceTranscriptJobs/job-1").set({ requestedBy: "staff-2", assetId: "video-1", sourceId: "library",
      phase: "failed", active: false, createdAt: before(NOON, -2) });
    await post("new", { published: { sourceVersion: 2, contentVersion: 1, publishedAt: before(NOON, -2), metadata: { slug: "new" } } });
    const ownWork = { readYourWorkFn: async ({ user }) => (user.uid === "staff-2" ? failed : { ...nothing, published: [story({ at: before(NOON, -2) })] }) };
    // Transcripts cannot be read: the story goes out, and the transcript in the next run.
    expect(states(await all(before(NOON, -10), { firestore: failing("mediaSourceTranscriptJobs"), ...ownWork }))).toEqual({ "staff-1": "sent" });
    expect(states(await all(before(NOON, -20), ownWork))).toEqual({ "staff-2": "sent" });
    // What the run before knew stays while a source cannot be read, so it is neither new nor over.
    expect(await all(before(NOON, -30), { firestore: failing("mediaSourceTranscriptJobs"), ...ownWork })).toEqual({});
    expect(await all(before(NOON, -40), ownWork)).toEqual({});
  });

  it("reads a person again when the page passed its check and a later version failed between two runs", async () => {
    const version = (sourceVersion, live, status) =>
      post("page", { publicSourceVersion: live, publicPostProof: { sourceVersion: live, status },
        publishBuildSettlement: { status: "failed", sourceVersion, operation: "publish" },
        published: { sourceVersion, contentVersion: 1, publishedAt: before(NOON, -5), metadata: { slug: "page" } } });
    await all(NOON);
    await version(5, 5, "failed");
    expect(states(await all(before(NOON, -10)))).toEqual({ "staff-1": "sent" });
    expect(await all(before(NOON, -20))).toEqual({});
    await version(6, 5, "passed");
    expect(states(await all(before(NOON, -30)))).toEqual({ "staff-1": "sent" });
    expect(await all(before(NOON, -40))).toEqual({});
  });

  it("sends nothing to an account that is not active, or that scripts and agents use", async () => {
    await firestore.doc("users/staff-1").update({ active: false });
    await firestore.doc("cmsAutomationAccounts/staff-2").set({ createdAt: NOON });
    const readYourWorkFn = async () => ({ files: [], drafts: [], published: [story()] });
    expect(await run(NOON, { readYourWorkFn })).toEqual({ "staff-1": { state: "no_account" }, "staff-2": { state: "no_account" } });
    expect(sendEmail).not.toHaveBeenCalled();
    for (const uid of ["staff-1", "staff-2"])
      expect(await mediaAlerts.emailMediaAlert({ uid, alertId: "one", kind: "mention" }, { firestore })).toEqual({ state: "not_wanted" });
  });
});

describe("what each choice sends", () => {
  const all = () => {
    work = {
      published: [story()],
      drafts: [{ id: "story-2", kind: "post", title: "Planned", state: "draft", scheduleFailedAt: before(NOON, 5) }],
      files: [
        video("transcript_failed"),
        video("transcript_ready", { id: "video-2", title: "Ready one" }),
        video("uploaded", { id: "video-3", title: "Uploaded one" }),
        {
          id: "up-1",
          kind: "upload",
          sourceId: "library",
          title: "Stopped one",
          state: "upload_stopped",
          at: before(NOON, 15),
        },
      ],
    };
  };
  const urgent = ["Your story did not go live", "Your scheduled story did not go live"];
  const needsMe = [...urgent, "Your transcript did not finish", "Your upload stopped"];
  const news = ["Your transcript is ready", "Your video is uploaded"];

  it.each([
    ["the default", null, needsMe, news],
    ["Only what needs me", "needs_me", needsMe, news],
    ["Only urgent", "urgent", urgent, [...needsMe.slice(2), ...news]],
    ["None", "none", [], []],
    ["Everything", "everything", [...needsMe, ...news], []],
  ])("%s", async (_name, level, included, left) => {
    all();
    if (level) await setLevel(level);
    await run();
    if (level === "none") return expect(sendEmail).not.toHaveBeenCalled();
    expect(sendEmail).toHaveBeenCalledTimes(1);
    const [message] = sendEmail.mock.calls[0];
    expect(message.to).toBe("staff-1@example.org");
    for (const heading of included) expect(message.text).toContain(heading);
    for (const heading of left) expect(message.text).not.toContain(heading);
  });

  it("keeps everything for a person who turned on alert email before", () => {
    expect(choice.staffEmailLevel({ preferences: { mediaAlerts: { email: true } } })).toBe("everything");
    expect(
      choice.staffEmailLevel({ preferences: { mediaAlerts: { email: true }, staffEmail: { level: "urgent" } } }),
    ).toBe("urgent");
    expect(choice.staffEmailLevel({ preferences: { staffEmail: { level: "other" } } })).toBe("needs_me");
  });

  it("waits ten minutes for an upload and thirty for a story that is still on its way", async () => {
    const upload = { id: "up-1", kind: "upload", sourceId: "library", title: "Stopped", state: "upload_stopped" };
    work.files = [{ ...upload, at: before(NOON, 9) }];
    work.published = [story({ fault: undefined, at: before(NOON, 29) })];
    expect(await run()).toEqual({ "staff-1": { state: "nothing" } });
    work.files = [{ ...upload, at: before(NOON, 10) }];
    work.published = [story({ fault: undefined, at: before(NOON, 30) })];
    expect(await run()).toEqual({ "staff-1": { state: "sent", notices: 2 } });
  });

  it("leaves out problems that are older than two days", async () => {
    work.published = [story({ at: before(NOON, 48 * 60) })];
    expect(await run()).toEqual({ "staff-1": { state: "nothing" } });
  });
});

describe("publishing is down", () => {
  const down = (since, checkedAt = before(NOON, 2)) =>
    firestore.doc("system/publishingStatus").set({
      failed: { home: { since: Date.parse(since), failedAt: Date.parse(since), checkedAt: Date.parse(checkedAt) } },
    });

  it("goes to a person only when it stops a story of theirs", async () => {
    await down(before(NOON, 60));
    expect(await run()).toEqual({ "staff-1": { state: "nothing" } });
    work.published = [story({ state: "live", fault: undefined, at: before(NOON, 90) })];
    expect(await run()).toEqual({ "staff-1": { state: "nothing" } });
    work.published = [story({ state: "live", fault: undefined, at: before(NOON, 30) })];
    expect(await run()).toMatchObject({ "staff-1": { state: "sent" } });
    expect(subjects()).toEqual(["Publishing is behind: Harbor story"]);
    // The same outage sends one email, also when the person publishes more.
    work.published.push(story({ id: "story-9", state: "live", fault: undefined, at: before(NOON, 5) }));
    expect(await run()).toEqual({ "staff-1": { state: "nothing" } });
  });

  it("tells about the next outage, also when no run saw the end of the first", async () => {
    await down(before(NOON, 60));
    work.published = [story({ state: "live", fault: undefined, at: before(NOON, 30) })];
    await run();
    const hour = before(NOON, -60);
    await down(before(NOON, -40), before(hour, 2));
    work.published = [story({ state: "live", fault: undefined, at: before(NOON, -35) })];
    expect(await run(hour)).toEqual({ "staff-1": { state: "nothing" } });
    work.published = [story({ state: "live", fault: undefined, at: before(NOON, -50) })];
    expect(await run(hour)).toMatchObject({ "staff-1": { state: "sent" } });
    expect(sendEmail).toHaveBeenCalledTimes(2);
  });

  it("does not use a state that went stale", async () => {
    await down(before(NOON, 60), before(NOON, 13));
    work.published = [story({ state: "live", fault: undefined, at: before(NOON, 30) })];
    expect(await run()).toEqual({ "staff-1": { state: "nothing" } });
  });
});

describe("one problem, one email", () => {
  const later = (minutes) => before(NOON, -minutes);

  it("stays quiet when a retry fails again, and speaks again after the story was live", async () => {
    work.published = [story({ fault: undefined, at: before(NOON, 40), liveVersion: 3 })];
    await run();
    work.published = [story({ liveVersion: 3 })];
    await run(later(10));
    work.published = [story({ at: before(NOON, 1), liveVersion: 3 })];
    await run(later(20));
    expect(subjects()).toEqual(["Your story is not live yet: Harbor story"]);
    work.published = [story({ state: "live", fault: undefined })];
    await run(later(30));
    work.published = [story()];
    await run(later(40));
    expect(subjects().at(-1)).toBe("Your story did not go live: Harbor story");
    expect(sendEmail).toHaveBeenCalledTimes(2);
  });

  it("sees a story that was live between two runs by its version", async () => {
    work.published = [story({ liveVersion: 0 })];
    await run();
    work.published = [story({ liveVersion: 5, update: true })];
    await run(later(10));
    await run(later(20));
    expect(subjects()).toEqual([
      "Your story did not go live: Harbor story",
      "Your update did not go live: Harbor story",
    ]);
  });

  it("counts a page that failed its check as the same problem, until a later version was live", async () => {
    work.published = [story({ liveVersion: 4, pageFailed: true })];
    await run();
    work.published = [story({ liveVersion: 5, pageFailed: true })];
    await run(later(10));
    expect(sendEmail).toHaveBeenCalledTimes(1);
    work.published = [story({ liveVersion: 5 })];
    await run(later(20));
    expect(sendEmail).toHaveBeenCalledTimes(2);
  });

  it("sees that the page passed its check later, between two runs", async () => {
    work.published = [story({ liveVersion: 5, pageFailed: true })];
    await run();
    // Version 5 never passed, and version 6 fails too.
    work.published = [story({ liveVersion: 5, pageFailed: true, update: true })];
    await run(later(10));
    expect(sendEmail).toHaveBeenCalledTimes(1);
    // Version 5 passed, and version 6 fails.
    work.published = [story({ liveVersion: 5, update: true })];
    await run(later(20));
    await run(later(30));
    expect(sendEmail).toHaveBeenCalledTimes(2);
  });

  it("does not open a notice again that a later run sent", async () => {
    work.published = [story({ liveVersion: 3 })];
    sendEmail.mockImplementationOnce(async () => {
      // While the provider thinks, the story goes live, fails again, and another run tells the person.
      work.published = [story({ liveVersion: 4 })];
      await run(later(10));
      throw new mail.EmailDeliveryError("busy", { kind: "retryable", status: 503 });
    });
    await run();
    await run(later(20));
    expect(sendEmail).toHaveBeenCalledTimes(2);
  });

  it("does not let a slow run forget what a later run sent", async () => {
    let minute = 0;
    const now = () => at(later((minute += 1)));
    const slow = {
      now,
      readYourWorkFn: async () => {
        // The other run starts after this one read a live story, and it finds a new failure.
        work.published = [story()];
        await run(NOON, { now });
        return { files: [], drafts: [], published: [story({ state: "live", fault: undefined })] };
      },
    };
    await run(NOON, slow);
    await run(NOON, { now });
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it("sends one email when two runs meet", async () => {
    work.published = [story()];
    await Promise.all([run(), run()]);
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it("tries again after a temporary refusal, five times at most", async () => {
    work.published = [story()];
    sendEmail.mockRejectedValue(new mail.EmailDeliveryError("busy", { kind: "retryable", status: 503 }));
    for (let attempt = 0; attempt < 7; attempt += 1) await run();
    expect(sendEmail).toHaveBeenCalledTimes(5);
  });

  it("does not send again when the result is unknown", async () => {
    work.published = [story()];
    sendEmail.mockRejectedValue(new mail.EmailDeliveryError("lost", { kind: "ambiguous" }));
    await run();
    await run();
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it("goes on with the next person when one cannot be read", async () => {
    await firestore.doc("users/staff-2").set({ email: "staff-2@example.org", displayName: "Taylor Staff", role: "editor" });
    const both = {
      readYourWorkFn: async ({ user }) => {
        if (user.uid === "staff-1") throw new Error("unavailable");
        return { files: [], drafts: [], published: [story()] };
      },
    };
    expect(await run(NOON, both)).toEqual({ "staff-1": { state: "error" }, "staff-2": { state: "sent", notices: 1 } });
  });
});

describe("quiet hours", () => {
  it.each([
    [
      "winter",
      "2026-12-23T05:00:00.000Z",
      "2026-12-23T11:59:00.000Z",
      "2026-12-23T12:00:00.000Z",
      "2026-12-23T04:59:00.000Z",
    ],
    [
      "summer",
      "2026-07-15T04:00:00.000Z",
      "2026-07-15T10:59:00.000Z",
      "2026-07-15T11:00:00.000Z",
      "2026-07-15T03:59:00.000Z",
    ],
  ])("holds email from midnight to 7:00 AM ET in %s", async (_season, midnight, last, seven, evening) => {
    work.files = [video("transcript_failed", { at: before(midnight, 60) })];
    expect(await run(midnight)).toEqual({ "staff-1": { state: "nothing" } });
    expect(await run(last)).toEqual({ "staff-1": { state: "nothing" } });
    expect(sendEmail).not.toHaveBeenCalled();
    expect(await run(seven)).toMatchObject({ "staff-1": { state: "sent" } });
    work.files = [video("transcript_failed", { id: "video-3", at: before(evening, 40) })];
    expect(await run(evening)).toMatchObject({ "staff-1": { state: "sent" } });
  });

  const night = "2026-12-23T08:00:00.000Z";
  const seven = "2026-12-23T12:00:00.000Z";

  it("holds urgent email until 7:00 AM too, and leaves out a story that went live in the night", async () => {
    await setLevel("urgent");
    work.published = [story({ at: before(night, 10) })];
    work.drafts = [
      { id: "story-2", kind: "post", title: "Planned", state: "draft", scheduleFailedAt: before(night, 5) },
    ];
    expect(await run(night)).toEqual({ "staff-1": { state: "nothing" } });
    work.published = [story({ state: "live", fault: undefined, at: before(night, 10) })];
    expect(await run(seven)).toEqual({ "staff-1": { state: "sent", notices: 1 } });
    expect(subjects()).toEqual(["Your scheduled story did not go live: Planned"]);
  });

  it("sends an email that was refused before midnight at 7:00 AM", async () => {
    const evening = "2026-12-23T04:50:00.000Z";
    work.published = [story({ at: before(evening, 10) })];
    sendEmail.mockRejectedValueOnce(Object.assign(new Error("busy"), { kind: "retryable" }));
    expect(await run(evening)).toEqual({ "staff-1": { state: "retry" } });
    // Nothing of this person is new in the morning, and the refusal is hours old.
    expect(await run(seven, { readSignalsFn: async () => new Map() })).toEqual({ "staff-1": { state: "sent", notices: 1 } });
  });

  it("tells at 7:00 AM about a failure that came after the one before was solved in the night", async () => {
    const evening = "2026-12-23T03:00:00.000Z";
    work.published = [story({ at: before(evening, 10), liveVersion: 4 })];
    await run(evening);
    work.published = [story({ state: "live", fault: undefined, at: before(evening, 10), liveVersion: 5 })];
    await run(night);
    // The page of version 6 fails its check, so its version alone does not show a new problem.
    work.published = [story({ at: before(night, -60), liveVersion: 6, pageFailed: true, update: true })];
    await run(before(night, -70));
    expect(sendEmail).toHaveBeenCalledTimes(1);
    await run(seven);
    expect(subjects()).toEqual(["Your story did not go live: Harbor story", "Your update did not go live: Harbor story"]);
  });

  it("sends one email at 7:00 AM, without what was solved in the night", async () => {
    const late = { at: before(night, 30) };
    const upload = { id: "up-1", kind: "upload", sourceId: "library", title: "Stopped one", state: "upload_stopped" };
    work.published = [story({ at: before(night, 10) })];
    work.files = [
      video("transcript_failed", late),
      video("transcript_failed", { ...late, id: "video-2", title: "Solved video" }),
      { ...upload, ...late },
    ];
    await run(night);
    expect(sendEmail).not.toHaveBeenCalled();
    work.files[1] = { ...work.files[1], state: "transcript_ready" };
    await run(seven);
    expect(subjects()).toEqual(["3 things need you"]);
    const { text, html } = sendEmail.mock.calls[0][0];
    expect(text).toContain("https://admin.example.org/media/videos/library?asset=video-1");
    expect(text).toContain("Stopped one");
    expect(text + html).not.toContain("Solved");
    expect(text).toContain("Harbor story");
  });
});

describe("the reason", () => {
  it("comes from the scheduler and from the page check, and is left out when it is technical", async () => {
    work.drafts = [
      {
        id: "story-2",
        kind: "post",
        title: "Planned",
        state: "draft",
        scheduleFailedAt: before(NOON, 5),
        scheduleFailedReason: "A media file is missing or is not ready to publish.",
      },
    ];
    work.published = [story(), story({ id: "story-3", title: "Technical" })];
    await firestore.doc("cmsPosts/story-1").set({
      published: {
        blocks: [
          {
            id: "b1",
            type: "html",
            visible: true,
            data: { html: '<script src="https://bad.example.org/x.js"></script>' },
          },
        ],
      },
    });
    await firestore
      .doc("cmsPosts/story-3")
      .set({ publicPostProof: { error: "HTTP 503 from edge" }, published: { blocks: [] } });
    await run();
    const { text } = sendEmail.mock.calls[0][0];
    expect(text).toContain("A media file is missing or is not ready to publish. It is a draft again.");
    expect(text).toMatch(/Custom HTML plank 1: .+ Then publish it again\./);
    expect(text).toContain("Technical\nOpen the story to see why, and publish it again.");
    expect(text).not.toContain("503");
  });
});

describe("the next step", () => {
  const failed = (extra) => ({ id: "contact", kind: "page", title: "Contact", state: "draft", scheduleFailedAt: before(NOON, 5), ...extra });

  it("names a page as a page and opens its editor", async () => {
    work.drafts = [failed()];
    await run();
    const [{ subject, text }] = sendEmail.mock.calls[0];
    expect(subject).toBe("Your scheduled page did not go live: Contact");
    expect(text).toContain("Your page");
    expect(text).toContain("Then publish it or choose a new time.");
    expect(text).toContain("https://admin.example.org/content/pages/contact/edit");
  });

  it("includes both a page and a story with the same ID and failed time", async () => {
    work.drafts = [failed(), failed({ kind: "post", title: "A contact story" })];
    await run();
    const [{ text }] = sendEmail.mock.calls[0];
    expect(text).toContain("Your scheduled page did not go live");
    expect(text).toContain("Your scheduled story did not go live");
  });

  it("does not tell a person without publish access to publish", async () => {
    work.drafts = [failed({ needsPublisher: true }), failed({ id: "faq", needsPublisher: true, scheduleFailedReason: "A media file is missing." })];
    work.published = [story({ needsPublisher: true })];
    await run();
    const { text } = sendEmail.mock.calls[0][0];
    expect(text).toContain("Open it to see why. Then ask a person with publish access to publish it or choose a new time.");
    expect(text).toContain("A media file is missing. It is a draft again. Open it, then ask a person with publish access to publish it or choose a new time.");
    expect(text).toContain("Open the story to see why, and ask a person with publish access to publish it again.");
  });
});

describe("colleague alerts", () => {
  const event = (kind = "mention") =>
    mediaAlerts.emailMediaAlert(
      { uid: "staff-1", alertId: "alert-1", kind },
      { firestore, sendEmail, now: () => at(NOON) },
    );
  const waiting = async () =>
    (await firestore.collection("staffNotices").where("uid", "==", "staff-1").get()).docs.map((row) => row.data());

  it("waits for the next run instead of going alone", async () => {
    await setLevel("urgent");
    expect(await event()).toEqual({ state: "not_wanted" });
    // A mention waits for the person, and a reply does not.
    await setLevel("needs_me");
    expect(await event("reply")).toEqual({ state: "not_wanted" });
    expect(await event()).toEqual({ state: "waiting" });
    expect(await event()).toEqual({ state: "waiting" });
    expect(await waiting()).toMatchObject([{ uid: "staff-1", alertId: "alert-1", state: "waiting" }]);
    expect(sendEmail).not.toHaveBeenCalled();
    expect((await firestore.collection("staffAccessEmailOutbox").get()).empty).toBe(true);
  });

  it("drops an alert that the person cleared", async () => {
    await setLevel("everything");
    await holdAlertNotice({ firestore, uid: "staff-1", alertId: "alert-1", now: at(NOON) });
    expect(await run()).toEqual({ "staff-1": { state: "nothing" } });
    expect(await waiting()).toEqual([]);
  });
});

describe("on development", () => {
  it("sends only to the accounts whose address is on the list", async () => {
    vi.stubEnv("CMS_DEPLOYMENT_ENVIRONMENT", "development");
    vi.stubEnv("CMS_STAFF_EMAIL_ONLY_TO_SHA256", createHash("sha256").update("staff-1@example.org").digest("hex"));
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ success: true, result: { delivered: [] } })));
    await firestore.doc("users/staff-2").set({ email: "staff-2@example.org", displayName: "Taylor Staff", role: "editor" });
    const results = await run(NOON, {
      sendEmail: undefined, fetchFn, accountId: "account-id",
      apiToken: "synthetic-token", from: "sender@example.org", replyTo: "reply@example.org",
      readYourWorkFn: async () => ({ files: [], drafts: [], published: [story()] }),
    });
    expect(results["staff-1"]).toMatchObject({ state: "sent" });
    expect(results["staff-2"].state).not.toBe("sent");
    expect(fetchFn.mock.calls.map(([, request]) => JSON.parse(request.body).to)).toEqual(["staff-1@example.org"]);
  });
});

describe("records that wait", () => {
  it("do not hold back the alerts of others", async () => {
    const batch = firestore.batch();
    for (let index = 0; index < 120; index += 1) {
      const expireAt = at(NOON);
      batch.set(firestore.doc(`staffNotices/a-${index}`), { uid: "gone-1", alertId: "x", state: "waiting", expireAt });
      batch.set(firestore.doc(`staffNotices/b-${index}`), { uid: "staff-1", state: "retry", expireAt });
    }
    await batch.commit();
    await holdAlertNotice({ firestore, uid: "staff-1", alertId: "z-last", now: at(NOON) });
    await run();
    // The run reached the alert: it was cleared, so its record is gone.
    expect((await firestore.doc("staffNotices/staff-1--alert-z-last").get()).exists).toBe(false);
  });
});

describe("the email", () => {
  it("escapes titles and keeps each link on the admin", () => {
    const notice = {
      heading: "Your story did not go live",
      title: '<b>"Harbor"</b>',
      note: "Open it.",
      path: "/content/post/a/edit",
      needsMe: true,
    };
    const { html, subject } = renderStaffNoticeEmail({
      displayName: "Riley",
      notices: [notice, notice],
      adminOrigin: "https://admin.example.org/",
    });
    expect(subject).toBe("2 things need you");
    expect(html).toContain("&lt;b&gt;&quot;Harbor&quot;&lt;/b&gt;");
    expect(html).toContain('href="https://admin.example.org/content/post/a/edit"');
  });

  it.each([
    ["schedule_failed", undefined, "Your story"],
    ["upload_failed", undefined, "The file"],
    ["mention", "File", "The file"],
    ["collection_shared", "Collection", "The collection"],
  ])("names the card of a %s email after what it shows, and links the settings by their words", (kind, titleLabel, card) => {
    const { html, text } = renderStaffNoticeEmail({
      displayName: "Riley",
      notices: [{ kind, titleLabel, heading: "Something happened", title: "Harbor", path: "/harbor" }],
      adminOrigin: "https://admin.example.org",
    });
    expect(text).toContain(`\n${card}\n${titleLabel ?? "Title"}: Harbor\n`);
    // Only the email header says "Your work".
    expect(html.match(/>Your work</g)).toHaveLength(1);
    expect(html).toMatch(/<a href="https:\/\/admin\.example\.org\/account\/settings"[^>]*>Choose what comes by email<\/a>/);
    expect(text).toContain("Choose what comes by email: https://admin.example.org/account/settings");
    // The address stays as plain text under the button.
    expect(html).toContain("copy this address into your browser:<br>https://admin.example.org/harbor</p>");
  });
});
