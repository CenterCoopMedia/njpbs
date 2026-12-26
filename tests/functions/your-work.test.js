import { beforeEach, describe, expect, it, vi } from "vitest";
import { isolatedFirestore, clearEmulatorFirestore } from "../helpers/emulator-firestore.js";
import yourWork from "../../functions/lib/your-work.js";
import listContent from "../../functions/list-content.js";
import sourceContract from "../../functions/lib/source-media-contract.js";

const { readYourWork, ROWS_PER_GROUP } = yourWork;
const firestore = isolatedFirestore("your-work");
const now = "2026-12-23T18:00:00.000Z";
const ago = (hours) => new Date(Date.parse(now) - hours * 3_600_000).toISOString();
const video = { id: "video-library", prefix: "shared/", access: "active_staff", writable: true };
const archive = { id: "archive-working", prefix: "archive/", access: "archive", writable: true };

const account = (role = "editor", uid = "staff-1", approvedActive = true) => ({
  uid,
  emailVerified: true,
  approvedActive,
  principal: { id: uid, grants: [{ role }] },
});
const quiet = () => ({ warn: vi.fn(), error: vi.fn() });
const read = (overrides = {}) =>
  readYourWork({
    firestore,
    user: account(),
    registryFn: () => new Map([[video.id, video], [archive.id, archive]]),
    now,
    log: quiet(),
    ...overrides,
  });

const asset = (id, extra = {}) => ({
  sourceId: video.id,
  lifecycle: "active",
  kind: "video",
  name: `Video ${id}`,
  originalName: `${id}.mov`,
  nameSort: sourceContract.normalizeSourceMediaNameSort(`Video ${id}`),
  updatedAtSort: ago(5),
  mimeType: "video/quicktime",
  sizeBytes: 100,
  version: 1,
  preview: "browser",
  rightsStatus: "pending",
  objectKey: `shared/objects/${id}.mov`,
  objectVersionId: "v1",
  tags: [],
  markers: [],
  createdBy: "staff-1",
  createdAt: ago(5),
  updatedAt: ago(5),
  ...extra,
});
const job = (assetId, phase, extra = {}) => ({
  assetId,
  sourceId: video.id,
  sourceObjectKey: `shared/objects/${assetId}.mov`,
  sourceObjectVersionId: "v1",
  sourceSizeBytes: 100,
  requestedBy: "staff-1",
  phase,
  active: ["pending", "starting", "running"].includes(phase),
  createdAt: ago(4),
  ...extra,
});
const upload = (extra = {}) => ({
  actorUid: "staff-1",
  sourceId: video.id,
  originalName: "harbor.mov",
  metadata: { name: "Harbor interview" },
  status: "active",
  createdAt: ago(3),
  expiresAt: ago(-20),
  ...extra,
});
const image = (id, extra = {}) => ({
  lifecycle: "active",
  version: 1,
  name: `Image ${id}`,
  originalName: `${id}.jpg`,
  category: "general",
  kind: "image",
  mimeType: "image/jpeg",
  sizeBytes: 100,
  width: 10,
  height: 10,
  url: `https://media.example.org/${id}.jpg`,
  createdBy: "staff-1",
  createdAt: ago(2),
  ...extra,
});
const story = (extra = {}) => ({
  type: "post",
  title: "A story",
  status: "draft",
  version: 2,
  contentVersion: 1,
  createdBy: "staff-1",
  updatedBy: "staff-1",
  updatedAt: ago(1),
  createdAt: ago(9),
  ...extra,
});
const published = (extra = {}) =>
  story({
    status: "published",
    publiclyVisible: true,
    publicSourceVersion: 3,
    published: {
      sourceVersion: 3,
      contentVersion: 1,
      publishedAt: ago(2),
      metadata: { type: "post", slug: "a-story" },
    },
    ...extra,
  });
const put = (collection, rows) =>
  Promise.all(Object.entries(rows).map(([id, row]) => firestore.collection(collection).doc(id).set(row)));
const stuck = (hours) =>
  published({
    publishBuildPending: true,
    publishBuildQueueId: "q-fail",
    publicSourceVersion: null,
    published: { ...published().published, publishedAt: ago(hours) },
  });
const states = (rows) => Object.fromEntries(rows.map((row) => [row.id, row.state]));

beforeEach(() =>
  clearEmulatorFirestore(
    `http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/demo-njpbs/databases/(default)/documents`,
    { method: "DELETE" },
    firestore,
  ),
);

describe("files in Your work", () => {
  it("says stopped only for an upload with the browser's report", async () => {
    await put("mediaSourceUploads", {
      stopped: upload({ stoppedAt: ago(1) }),
      open: upload(),
      theirs: upload({ actorUid: "staff-2", stoppedAt: ago(1) }),
      done: upload({ status: "completed" }),
      expired: upload({ expiresAt: ago(1) }),
    });
    const { files } = await read();
    expect(files).toEqual([
      expect.objectContaining({ id: "stopped", state: "upload_stopped", at: ago(1), fault: true, title: "Harbor interview" }),
      expect.objectContaining({ id: "open", state: "upload_unfinished", at: ago(3) }),
    ]);
    expect(files[1].fault).toBeUndefined();
  });

  it("keeps an upload that waits for its last step, and does not call it stopped", async () => {
    await put("mediaSourceUploads", { waiting: upload({ status: "completing", stoppedAt: ago(1) }) });
    const { files } = await read();
    expect(files).toEqual([expect.objectContaining({ id: "waiting", state: "upload_unfinished", at: ago(3) })]);
  });

  it("reads the transcript of the current file, not of the file it replaced", async () => {
    await put("mediaSourceAssets", {
      running: asset("running", { objectVersionId: "v2" }),
      fresh: asset("fresh", { objectVersionId: "v2" }),
    });
    await put("mediaSourceTranscriptJobs", {
      a: job("running", "ready"),
      b: job("running", "running", { sourceObjectVersionId: "v2", createdAt: ago(1) }),
      c: job("fresh", "ready"),
    });
    expect(states((await read()).files)).toEqual({ running: "transcript_started", fresh: "uploaded" });
  });

  it("shows the transcript state of the person's videos and of videos they asked about", async () => {
    await put("mediaSourceAssets", {
      ready: asset("ready"),
      none: asset("none"),
      asked: asset("asked", { createdBy: "staff-2" }),
      theirs: asset("theirs", { createdBy: "staff-2" }),
      outside: asset("outside", { objectKey: "elsewhere/outside.mov" }),
    });
    await put("mediaSourceTranscriptJobs", {
      // A colleague's finished job on this person's video still answers the question.
      a: job("ready", "ready", { requestedBy: "staff-2" }),
      b: job("ready", "failed", { createdAt: ago(1) }),
      c: job("asked", "running"),
      d: job("theirs", "ready", { requestedBy: "staff-2" }),
    });
    const { files } = await read();
    expect(states(files)).toEqual({ ready: "transcript_ready", none: "uploaded", asked: "transcript_started" });
    expect(files.find((row) => row.id === "none").canRequestTranscript).toBe(true);
    expect(files.find((row) => row.id === "ready").canRequestTranscript).toBeUndefined();
  });

  it("says nothing about automatic drafts, which nobody asked for", async () => {
    await put("mediaSourceAssets", { drafted: asset("drafted"), failed: asset("failed") });
    await put("mediaSourceTranscriptJobs", {
      a: job("drafted", "ready", { requestedBy: null, automatic: true }),
      b: job("failed", "failed", { requestedBy: null, automatic: true }),
      // Newer drafts of other videos do not hide this person's own request.
      ...Object.fromEntries(
        Array.from({ length: 50 }, (_, n) => [`n${n}`, job(`other${n}`, "ready", { requestedBy: null, automatic: true, createdAt: ago(0) })]),
      ),
      c: job("asked", "ready", { createdAt: ago(9) }),
    });
    await put("mediaSourceAssets", { asked: asset("asked", { createdBy: "staff-2" }) });
    const { files } = await read();
    expect(states(files)).toEqual({ drafted: "uploaded", failed: "uploaded", asked: "transcript_ready" });
    expect(files.find((row) => row.id === "drafted").canRequestTranscript).toBeUndefined();
    expect(files.find((row) => row.id === "failed").canRequestTranscript).toBe(true);
  });

  it("puts a new fault first and lets an old one give way to newer work", async () => {
    await put("mediaSourceAssets", {
      ...Object.fromEntries([1, 2, 3, 4].map((n) => [`new${n}`, asset(`new${n}`, { createdAt: ago(n) })])),
      failed: asset("failed", { createdAt: ago(100) }),
      old: asset("old", { createdAt: ago(2000) }),
    });
    await put("mediaSourceTranscriptJobs", {
      a: job("failed", "failed", { createdAt: ago(90) }),
      b: job("old", "failed", { createdAt: ago(1999) }),
    });
    const { files } = await read();
    expect(files).toHaveLength(ROWS_PER_GROUP);
    expect(files[0]).toMatchObject({ id: "failed", state: "transcript_failed", fault: true });
    expect(files.map((row) => row.id)).not.toContain("old");
  });

  it("shows every new fault before newer files, because Home has no list of the others", async () => {
    await put("mediaSourceUploads", {
      s1: upload({ stoppedAt: ago(5) }),
      s2: upload({ stoppedAt: ago(6) }),
      s3: upload({ stoppedAt: ago(7) }),
    });
    await put("mediaSourceAssets", { n1: asset("n1", { createdAt: ago(1) }), n2: asset("n2", { createdAt: ago(2) }) });
    expect((await read()).files.map((row) => row.id)).toEqual(["s1", "s2", "s3", "n1"]);
  });

  it("reads past files that are deleted or are not images", async () => {
    const gone = Array.from({ length: 30 }, (_, index) => [
      `gone-${index}`,
      image(`gone-${index}`, { lifecycle: "tombstoned", createdAt: ago(1 + index / 100) }),
    ]);
    await put("media_assets", { ...Object.fromEntries(gone), older: image("older", { createdAt: ago(30) }) });
    expect(states((await read()).files)).toEqual({ older: "uploaded" });
  });

  it("lists the person's images, and leaves images out while their index is not ready", async () => {
    await put("media_assets", {
      mine: image("mine"),
      theirs: image("theirs", { createdBy: "staff-2" }),
      gone: image("gone", { lifecycle: "tombstoned" }),
    });
    await put("mediaSourceAssets", { clip: asset("clip") });
    expect(states((await read()).files)).toEqual({ mine: "uploaded", clip: "uploaded" });

    const notReady = Object.create(firestore, {
      collection: {
        value: (name) => {
          const real = firestore.collection(name);
          if (name !== "media_assets") return real;
          const query = {
            where: () => query,
            orderBy: () => query,
            limit: () => query,
            get: async () => {
              throw Object.assign(new Error("The query requires an index"), { code: 9 });
            },
          };
          return query;
        },
      },
    });
    const log = quiet();
    const result = await read({ firestore: notReady, log });
    expect(states(result.files)).toEqual({ clip: "uploaded" });
    expect(log.error).not.toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalledOnce();
  });

  it("reads no private video for a person without an active account", async () => {
    await put("mediaSourceAssets", { clip: asset("clip") });
    await put("mediaSourceUploads", { open: upload() });
    expect((await read({ user: account("editor", "staff-1", false) })).files).toEqual([]);
  });

  it("hides archive videos until the archive is open", async () => {
    await put("mediaSourceAssets", {
      old: asset("old", { sourceId: archive.id, objectKey: "archive/old.mov" }),
    });
    expect((await read()).files).toEqual([]);
  });
});

describe("stories in Your work", () => {
  it("claims live only for the confirmed public version", async () => {
    await put("cmsPosts", {
      live: published(),
      older: published({ publicSourceVersion: null }),
      waiting: published({ publishBuildPending: true, publishBuildQueueId: "q-wait", publicSourceVersion: 2 }),
      failed: published({ publishBuildPending: true, publishBuildQueueId: "q-fail", publicSourceVersion: null }),
    });
    await put("cmsPublishQueue", { "q-wait": { status: "publishing" }, "q-fail": { status: "failed" } });
    const { published: rows } = await read();
    expect(states(rows)).toEqual({ live: "live", older: "published", waiting: "not_live", failed: "not_live" });
    expect(rows[0]).toMatchObject({ id: "failed", fault: true });
    const row = (id) => rows.find((item) => item.id === id);
    expect(row("live").path).toBe("/posts/a-story/");
    expect(row("waiting")).toMatchObject({ update: true });
    expect(row("waiting").fault).toBeUndefined();
    expect(row("older").path).toBeUndefined();
  });

  it("gives stories that are not live two rows at most, and names the others", async () => {
    await put("cmsPosts", { a: stuck(500), b: stuck(501), c: stuck(502), d: stuck(503), new1: published(), new2: published() });
    await put("cmsPublishQueue", { "q-fail": { status: "failed" } });
    const work = await read();
    expect(work.published.map((row) => row.id)).toEqual(["a", "b", "new1", "new2"]);
    expect(work.moreNotLive.map((row) => [row.id, row.state])).toEqual([["c", "not_live"], ["d", "not_live"]]);
  });

  it("sends no list of others when every story has a row", async () => {
    await put("cmsPosts", { a: stuck(500), b: stuck(501), c: stuck(502), new1: published() });
    await put("cmsPublishQueue", { "q-fail": { status: "failed" } });
    const work = await read();
    expect(work.published.map((row) => row.id)).toEqual(["a", "b", "new1", "c"]);
    expect(work).not.toHaveProperty("moreNotLive");
  });

  it("keeps the page check of the live version while a newer version fails", async () => {
    const next = (status) =>
      published({
        publicSourceVersion: 2,
        publishBuildPending: false,
        publishBuildSettlement: { status: "failed", sourceVersion: 3, operation: "publish" },
        publicPostProof: { operationId: "a".repeat(20), sourceVersion: 2, status, retryPending: false, error: null },
      });
    await put("cmsPosts", { passed: next("verified"), refused: next("failed") });
    const rows = Object.fromEntries((await read()).published.map((row) => [row.id, row]));
    expect(rows.passed).toMatchObject({ state: "not_live", liveVersion: 2 });
    expect(rows.passed).not.toHaveProperty("pageFailed");
    expect(rows.refused).toMatchObject({ state: "not_live", liveVersion: 2, pageFailed: true });
  });

  it("does not claim live when the check of the public page failed", async () => {
    const proven = (status, retryPending) => published({
      publishBuildPending: false,
      publishBuildSettlement: { status: "success", sourceVersion: 3, operation: "publish" },
      publicPostProof: { operationId: "a".repeat(20), sourceVersion: 3, status, retryPending, error: null },
    });
    await put("cmsPosts", {
      verified: proven("verified", false),
      retrying: proven("failed", true),
      gaveUp: proven("failed", false),
      unconfirmed: published({
        publicSourceVersion: 2,
        publishBuildPending: false,
        publishBuildQueueId: null,
        publishBuildSettlement: { status: "public_unconfirmed", sourceVersion: 3, operation: "publish" },
      }),
    });
    const { published: rows } = await read();
    const row = (id) => rows.find((item) => item.id === id);
    expect(row("verified").state).toBe("live");
    expect(row("retrying")).toMatchObject({ state: "not_live" });
    expect(row("retrying").fault).toBeUndefined();
    expect(row("retrying").path).toBeUndefined();
    expect(row("gaveUp")).toMatchObject({ state: "not_live", fault: true });
    expect(row("unconfirmed")).toMatchObject({ state: "not_live", update: true, fault: true });
  });

  it("does not call a story failed when its publish request cannot be found", async () => {
    await put("cmsPosts", { lost: published({ publishBuildPending: true, publishBuildQueueId: "gone" }) });
    const [row] = (await read()).published;
    expect(row.state).toBe("not_live");
    expect(row.fault).toBeUndefined();
  });

  it("keeps a scheduled story after the scheduler publishes it, for its owner only", async () => {
    await put("cmsPosts", {
      mine: published({ updatedBy: "system:scheduler" }),
      theirs: published({ updatedBy: "system:scheduler", createdBy: "staff-2" }),
    });
    expect((await read()).published.map((row) => row.id)).toEqual(["mine"]);
  });

  it("lists drafts by last edit and gives a scheduled story its time", async () => {
    await put("cmsPosts", {
      draft: story({ updatedAt: ago(1) }),
      scheduled: story({ status: "scheduled", publishAt: ago(-48), updatedAt: ago(2) }),
      approved: story({ status: "approved", updatedAt: ago(3) }),
      archived: story({ status: "archived" }),
      deleted: story({ deleted: true }),
      theirs: story({ updatedBy: "staff-2" }),
    });
    const { drafts } = await read();
    expect(drafts.map((row) => [row.id, row.state, row.at])).toEqual([
      ["draft", "draft", ago(1)],
      ["scheduled", "scheduled", ago(-48)],
      ["approved", "approved", ago(3)],
    ]);
  });

  it("says when the scheduler could not publish a story, to its owner", async () => {
    const failed = { updatedBy: "system:scheduler", scheduledPublishFailure: { failedAt: ago(1), plannedFor: ago(2), reason: "No section" } };
    await put("cmsPosts", { mine: story(failed), other: story({ ...failed, createdBy: "staff-2" }), plain: story({ updatedAt: ago(3) }) });
    const { drafts } = await read();
    expect(drafts.map((row) => [row.id, row.scheduleFailedAt, row.schedulePlannedFor, row.scheduleFailedReason])).toEqual([
      ["mine", ago(1), ago(2), "No section"],
      ["plain", undefined, undefined, undefined],
    ]);
  });

  it("lists a page that failed its schedule, and says when the person cannot publish it", async () => {
    const failed = (extra) => ({ title: "Contact NJ PBS", status: "draft", version: 2, createdBy: "staff-1", updatedBy: "system:scheduler",
      updatedAt: ago(1), scheduledPublishFailure: { failedAt: ago(1), plannedFor: ago(2), reason: "No section" }, ...extra });
    await put("cmsPages", {
      contact: failed({ updatedBy: "staff-2" }), faq: failed({ scheduledBy: "staff-2" }), about: failed({ deleted: true }), Unknown: failed(),
      watch: failed({ scheduledPublishFailure: null }),
    });
    const user = account("contributor");
    const { drafts } = await read({ user });
    expect(drafts).toEqual([{ id: "contact", kind: "page", title: "Contact NJ PBS", state: "draft", at: ago(1), scheduleFailedAt: ago(1),
      schedulePlannedFor: ago(2), scheduleFailedReason: "No section", needsPublisher: true }]);
    user.principal.grants = [{ tier: "publisher" }];
    expect((await read({ user })).drafts[0]).not.toHaveProperty("needsPublisher");
  });

  it("keeps a failed schedule with the person who made it when another person edits the draft", async () => {
    await put("cmsPosts", {
      ...Object.fromEntries(Array.from({ length: 26 }, (_, index) => [`other-${index}`, {
        type: "post", title: "Another scheduled story", status: "draft", version: 3, section: "news", createdBy: "staff-3",
        updatedBy: "system:scheduler", scheduledBy: "staff-3", updatedAt: ago(1),
        scheduledPublishFailure: { failedAt: ago(1) },
      }])),
      budget: { type: "post", title: "Budget hearing", status: "draft", version: 3, section: "news", createdBy: "staff-3",
        updatedBy: "staff-2", scheduledBy: "staff-1", updatedAt: ago(1),
        scheduledPublishFailure: { failedAt: ago(2), plannedFor: ago(2), reason: "No image" } },
    });
    expect((await read()).drafts).toMatchObject([{ id: "budget", scheduleFailedAt: ago(2) }]);
    const { drafts } = await read({ user: account("editor", "staff-2") });
    expect(drafts).toMatchObject([{ id: "budget", state: "draft" }]);
    expect(drafts[0]).not.toHaveProperty("scheduleFailedAt");
  });

  it("reads past stories that the person archived or deleted", async () => {
    const gone = Object.fromEntries(
      Array.from({ length: 70 }, (_, index) => [
        `gone-${index}`,
        story({ updatedAt: ago(1 + index / 100), ...(index % 2 ? { status: "archived" } : { deleted: true }) }),
      ]),
    );
    await put("cmsPosts", {
      ...gone,
      draft: story({ updatedAt: ago(50) }),
      live: published({ updatedAt: ago(51) }),
    });
    const { drafts, published: rows } = await read();
    expect(drafts.map((row) => row.id)).toEqual(["draft"]);
    expect(rows.map((row) => row.id)).toEqual(["live"]);
  });

  it("reads one page when it is full of stories that can show", async () => {
    await put("cmsPosts", Object.fromEntries(Array.from({ length: 40 }, (_, index) => [`s${index}`, story({ updatedAt: ago(index) })])));
    expect((await read({ limit: Infinity })).drafts).toHaveLength(30);
  });

  it("gives the staff email every row, and Home a few", async () => {
    const rows = Object.fromEntries(Array.from({ length: ROWS_PER_GROUP + 3 }, (_, index) => [`s${index}`, story()]));
    await put("cmsPosts", rows);
    expect((await read()).drafts).toHaveLength(ROWS_PER_GROUP);
    expect((await read({ limit: Infinity })).drafts).toHaveLength(ROWS_PER_GROUP + 3);
  });

  it("applies the read check to each story", async () => {
    await put("cmsPosts", {
      news: story({ section: "news" }),
      sports: story({ section: "sports", createdBy: "staff-2" }),
    });
    const user = account();
    user.principal.grants = [{ role: "editor", sections: ["news"] }];
    expect((await read({ user })).drafts.map((row) => row.id)).toEqual(["news"]);
  });

  it("keeps an editor's own draft that has no section yet", async () => {
    await put("cmsPosts", {
      own: story({ unassignedDraft: true }),
      theirs: story({ unassignedDraft: true, createdBy: "staff-2" }),
    });
    const user = account();
    user.principal.grants = [{ role: "editor", sections: ["news"] }];
    expect((await read({ user })).drafts.map((row) => row.id)).toEqual(["own"]);
  });
});

describe("Your work as one answer", () => {
  it("is empty for a person with nothing", async () => {
    expect(await read()).toEqual({ files: [], drafts: [], published: [] });
  });

  it("keeps one group when the other cannot be read", async () => {
    await put("cmsPosts", { draft: story() });
    const log = quiet();
    const result = await read({
      log,
      registryFn: () => {
        throw new Error("settings");
      },
    });
    expect(result.files).toBeNull();
    expect(result.drafts).toHaveLength(1);
    expect(log.error).toHaveBeenCalledOnce();
  });

  it("answers the your-work view for the signed-in person only", async () => {
    await put("cmsPosts", { mine: story(), theirs: story({ updatedBy: "staff-2" }) });
    const handler = listContent.createCmsListContentHandler({
      firestore,
      requirePrincipalFn: async () => account(),
      readYourWorkFn: (input) => read(input),
      log: quiet(),
    });
    const res = { headersSent: false, status(code) { this.code = code; return this; }, json(body) { this.body = body; } };
    // A user id in the request is not a way to read somebody else's work.
    await handler({ method: "POST", body: { view: "your-work", uid: "staff-2" }, headers: {} }, res);
    expect(res.code).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.drafts.map((row) => row.id)).toEqual(["mine"]);
  });
});
