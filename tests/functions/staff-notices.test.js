import { beforeEach, describe, expect, it, vi } from "vitest";
import { isolatedFirestore, clearEmulatorFirestore } from "../helpers/emulator-firestore.js";
import choice from "../../functions/lib/staff-email-choice.js";
import mail from "../../functions/staff-access-email.js";
import mediaAlerts from "../../functions/media-alerts.js";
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
    named: new Set(["staff-1"]),
    sendEmail,
    adminOrigin: "https://admin.example.org",
    readYourWorkFn: async ({ user }) => (user.uid === "staff-1" ? work : { files: [], drafts: [], published: [] }),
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
  await firestore
    .doc("users/staff-2")
    .set({ email: "staff-2@example.org", displayName: "Taylor Staff", role: "editor" });
});

describe("the one lock", () => {
  it("sends nothing while no account is named", async () => {
    vi.stubEnv("CMS_STAFF_EMAIL_ACCOUNTS", "");
    work.published = [story()];
    expect(await run(NOON, { named: undefined })).toEqual({});
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("reads the named accounts from the setting, and shows only them the choice", async () => {
    vi.stubEnv("CMS_STAFF_EMAIL_ACCOUNTS", "staff-1, gone-1");
    work.published = [story()];
    expect(await run(NOON, { named: undefined })).toMatchObject({
      "staff-1": { state: "sent" },
      "gone-1": { state: "no_account" },
    });
    expect((await firestore.doc("users/staff-1").get()).get("staffEmailChoice")).toBe(true);
    expect((await firestore.doc("users/staff-2").get()).get("staffEmailChoice")).toBeUndefined();
    vi.stubEnv("CMS_STAFF_EMAIL_ACCOUNTS", "");
    await run(NOON, { named: undefined });
    expect((await firestore.doc("users/staff-1").get()).get("staffEmailChoice")).toBeUndefined();
  });

  it("sends nothing to an account that is not active", async () => {
    await firestore.doc("users/staff-1").update({ active: false });
    work.published = [story()];
    expect(await run()).toEqual({ "staff-1": { state: "no_account" } });
    expect(sendEmail).not.toHaveBeenCalled();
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
    ["Everything", "everything", [...needsMe, ...news], []],
  ])("%s", async (_name, level, included, left) => {
    all();
    if (level) await setLevel(level);
    await run();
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

  it("does not use a state that went stale", async () => {
    await down(before(NOON, 60), before(NOON, 13));
    work.published = [story({ state: "live", fault: undefined, at: before(NOON, 30) })];
    expect(await run()).toEqual({ "staff-1": { state: "nothing" } });
  });
});

describe("one problem, one email", () => {
  it("stays quiet when a retry fails again, and speaks again after the story was live", async () => {
    work.published = [story({ fault: undefined, at: before(NOON, 40) })];
    await run();
    work.published = [story()];
    await run();
    work.published = [story({ at: before(NOON, 1) })];
    await run();
    expect(subjects()).toEqual(["Your story is not live yet: Harbor story"]);
    work.published = [story({ state: "live", fault: undefined })];
    await run();
    work.published = [story()];
    await run();
    expect(subjects().at(-1)).toBe("Your story did not go live: Harbor story");
    expect(sendEmail).toHaveBeenCalledTimes(2);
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
    const both = {
      named: new Set(["staff-1", "staff-2"]),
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
    work.published = [story({ at: before(midnight, 60) })];
    expect(await run(midnight)).toEqual({});
    expect(await run(last)).toEqual({});
    expect(sendEmail).not.toHaveBeenCalled();
    expect(await run(seven)).toMatchObject({ "staff-1": { state: "sent" } });
    work.published = [story({ id: "story-3", at: before(evening, 40) })];
    expect(await run(evening)).toMatchObject({ "staff-1": { state: "sent" } });
  });

  it("sends one email at 7:00 AM, without what was solved in the night", async () => {
    const night = "2026-12-23T08:00:00.000Z";
    const seven = "2026-12-23T12:00:00.000Z";
    work.published = [
      story({ at: before(night, 10) }),
      story({ id: "story-2", title: "Solved story", at: before(night, 10) }),
    ];
    work.files = [
      video("transcript_failed", { at: before(night, 30) }),
      video("transcript_failed", { id: "video-2", title: "Solved video", at: before(night, 30) }),
    ];
    await run(night);
    work.published[1] = { ...work.published[1], state: "live", fault: undefined };
    work.files[1] = { ...work.files[1], state: "transcript_ready" };
    await run(seven);
    expect(subjects()).toEqual(["2 things need you"]);
    const { text, html } = sendEmail.mock.calls[0][0];
    expect(text).toContain("https://admin.example.org/content/post/story-1/edit");
    expect(text).toContain("https://admin.example.org/media/videos/library?asset=video-1");
    expect(text + html).not.toContain("Solved");
  });
});

describe("colleague alerts of a named account", () => {
  const event = () =>
    mediaAlerts.emailMediaAlert(
      { uid: "staff-1", alertId: "alert-1", kind: "mention" },
      { firestore, sendEmail, now: () => at(NOON) },
    );
  const waiting = async () => (await firestore.collection("staffNotices").get()).docs.map((row) => row.data());

  it("waits for the next run instead of going alone", async () => {
    vi.stubEnv("CMS_STAFF_EMAIL_ACCOUNTS", "staff-1");
    expect(await event()).toEqual({ state: "not_wanted" });
    await setLevel("everything");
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
});
