import { isolatedFirestore, clearEmulatorFirestore } from "../helpers/emulator-firestore.js";
import { createHash, randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import admin from "../helpers/firebase-admin.js";
import feedback from "../../functions/media-feedback.js";
import contract from "../../functions/lib/media-feedback.js";
import mediaAlerts from "../../functions/media-alerts.js";
import alertStore from "../../functions/lib/media-alerts.js";
import staffEmail from "../../functions/staff-access-email.js";
import staffNotices from "../../functions/staff-notices.js";
import rendition from "../../functions/lib/source-media-rendition.js";
import sourceMedia from "../../functions/lib/source-media-contract.js";
import mediaSources from "../../functions/lib/media-sources.js";
import { mediaCommentsCsv } from "../../admin/src/lib/media-comment-csv";

// The opaque file tokens a reviewer's client would hold for these originals.
const STORED_FILE = sourceMedia.sourceMediaFileVersion("private-version");
const ORIGINAL_FILE = sourceMedia.sourceMediaFileVersion("original-v1");

const {
  createCmsGetMediaReviewHandler,
  createCmsListMediaCommentsHandler,
  createCmsMutateMediaCommentHandler,
  createCmsSaveMediaReviewHandler,
} = feedback;

const ASSET_REF = { backend: "r2", id: "asset-1" };
const VOICEOVER_TAKE_ID = "soft-spoken-watching-station-01";
const VOICEOVER_ASSET_ID = `voiceover-${VOICEOVER_TAKE_ID}`;
const VOICEOVER_REF = { backend: "r2", id: VOICEOVER_ASSET_ID };
const SOURCE_REF = { backend: "s3", sourceId: "video-library", id: "video-1" };

function actor(
  uid = "staff-1",
  grants = [{ role: "editor" }],
  approvedActive = true,
) {
  return {
    uid,
    email: `${uid}@example.org`,
    emailVerified: true,
    approvedActive,
    principal: { id: uid, grants },
  };
}

function response() {
  const res = { statusCode: 0, body: null, headersSent: false, headers: new Map() };
  res.set = (name, value) => {
    res.headers.set(name.toLowerCase(), value);
    return res;
  };
  res.status = (statusCode) => {
    res.statusCode = statusCode;
    return res;
  };
  res.json = (body) => {
    res.body = body;
    res.headersSent = true;
    return res;
  };
  return res;
}

function request(body, appCheck = true) {
  return {
    method: "POST",
    body,
    headers: {
      "content-type": "application/json",
      ...(appCheck ? { "x-firebase-appcheck": "app-check-token" } : {}),
    },
    rawBody: Buffer.from(JSON.stringify(body)),
  };
}

function storedAsset(overrides = {}) {
  return {
    name: "Feedback image",
    originalName: "feedback.png",
    category: "news",
    categories: ["news"],
    tags: [],
    description: null,
    altText: "Feedback image",
    license: "Station owned",
    credit: null,
    mimeType: "image/png",
    kind: "image",
    sizeBytes: 128,
    width: 10,
    height: 10,
    url: "https://media.njpbs.org/cms-media/news/feedback.png",
    source: "upload",
    lifecycle: "active",
    version: 3,
    createdAt: "2026-10-01T12:00:00.000Z",
    createdBy: "staff-1",
    updatedAt: "2026-10-02T12:00:00.000Z",
    updatedBy: "staff-1",
    ...overrides,
  };
}

function storedVoiceover(overrides = {}) {
  return storedAsset({
    name: "Watching station, soft spoken, take 1",
    originalName: `${VOICEOVER_TAKE_ID}.wav`,
    description: "Private station voiceover",
    altText: null,
    mimeType: "audio/wav",
    kind: "audio",
    sizeBytes: 48_256,
    width: null,
    height: null,
    url: `https://admin.njpbs.org/media/voiceovers?asset=${VOICEOVER_ASSET_ID}`,
    source: "voiceover",
    voiceoverTakeId: VOICEOVER_TAKE_ID,
    voiceover: {
      manifestVersion: 1,
      id: VOICEOVER_TAKE_ID,
      family_id: "watching-station",
      family: "Watching station",
      take: 1,
      style: "soft-spoken",
      performer_id: "jules-avery",
      performer_name: "Jules Avery",
      text: "You're watching NJ PBS.",
      display_text: "You're watching NJ PBS.",
      complete: true,
      flags: ["producer-review"],
      duration_seconds: 2.058,
    },
    storageKey: `takes/v1/${VOICEOVER_TAKE_ID}.wav`,
    contentHash: "a".repeat(64),
    ...overrides,
  });
}

function storedSourceAsset(overrides = {}) {
  return {
    sourceId: "video-library",
    lifecycle: "active",
    name: "Feedback video",
    originalName: "feedback.mp4",
    description: null,
    nameSort: "feedback video",
    updatedAtSort: "2026-10-02T12:00:00.000Z",
    mimeType: "video/mp4",
    kind: "video",
    sizeBytes: 1024,
    preview: "browser",
    rightsStatus: "complete",
    license: "Station owned",
    credit: null,
    tags: [],
    version: 2,
    createdBy: "staff-1",
    createdAt: "2026-10-01T12:00:00.000Z",
    updatedAt: "2026-10-02T12:00:00.000Z",
    objectKey: "feedback.mp4",
    objectVersionId: "private-version",
    ...overrides,
  };
}

describe("media feedback contract", () => {
  it("parses exact review and comment requests", () => {
    expect(contract.parseSaveMediaReviewRequest({
      schemaVersion: 1,
      ref: ASSET_REF,
      baseVersion: 0,
      moreLikeThis: true,
      notes: "First\rSecond",
    })).toEqual({
      schemaVersion: 1,
      ref: ASSET_REF,
      baseVersion: 0,
      moreLikeThis: true,
      notes: "First\nSecond",
    });
    expect(contract.parseMutateMediaCommentRequest({
      schemaVersion: 1,
      ref: ASSET_REF,
      action: "create",
      requestId: "request_12345678",
      text: "A comment",
    })).toMatchObject({ action: "create", text: "A comment" });
  });

  it("rejects identity spoofing, extra fields and invalid action shapes", () => {
    expect(() => contract.parseGetMediaReviewRequest({
      schemaVersion: 1,
      ref: ASSET_REF,
      ownerUid: "other",
    })).toThrow(/unknown/i);
    expect(() => contract.parseMutateMediaCommentRequest({
      schemaVersion: 1,
      ref: ASSET_REF,
      action: "create",
      requestId: "request_12345678",
      text: "A comment",
      authorUid: "other",
    })).toThrow(/unknown/i);
    expect(() => contract.parseMutateMediaCommentRequest({
      schemaVersion: 1,
      ref: ASSET_REF,
      action: "delete",
      requestId: "request_12345678",
      commentId: "a".repeat(64),
      baseVersion: 1,
      text: "Hidden payload",
    })).toThrow(/cannot include text/i);
    expect(() => contract.normalizeText("x".repeat(2_001), "Comment"))
      .toThrow(/2,000/);
  });
});

describe("comment thread contract", () => {
  const PARENT = "b".repeat(64);
  const mutate = (body) => contract.parseMutateMediaCommentRequest({
    schemaVersion: 1,
    ref: SOURCE_REF,
    requestId: "request_12345678",
    ...body,
  });

  it("accepts a reply with mentions and refuses a reply with its own time", () => {
    expect(mutate({ action: "create", text: "Agreed", parentId: PARENT, mentions: ["staff-2"] }))
      .toMatchObject({ parentId: PARENT, mentions: ["staff-2"], time: null });
    expect(mutate({ action: "create", text: "Top level" }))
      .toMatchObject({ parentId: null, mentions: [] });
    expect(() => mutate({
      action: "create", text: "Reply", parentId: PARENT,
      time: { startMs: 10, fileVersion: ORIGINAL_FILE },
    })).toThrow(/reply cannot have its own time/i);
    expect(() => mutate({ action: "create", text: "Reply", parentId: "not-a-comment" }))
      .toThrow(/reply target is invalid/i);
    expect(() => mutate({
      action: "edit", commentId: PARENT, baseVersion: 1, text: "Move", parentId: PARENT,
    })).toThrow(/another thread/i);
  });

  it("bounds mentions and refuses repeated or malformed IDs", () => {
    const eleven = Array.from({ length: 11 }, (_, index) => `staff-${index}`);
    expect(() => mutate({ action: "create", text: "Many", mentions: eleven })).toThrow(/up to 10/i);
    expect(mutate({ action: "create", text: "Ten", mentions: eleven.slice(0, 10) }).mentions)
      .toHaveLength(10);
    expect(() => mutate({ action: "create", text: "Twice", mentions: ["staff-1", "staff-1"] }))
      .toThrow(/more than once/i);
    expect(() => mutate({ action: "create", text: "Bad", mentions: ["users/staff-1"] }))
      .toThrow(/mentions must be/i);
    expect(() => mutate({ action: "create", text: "Bad", mentions: "staff-1" }))
      .toThrow(/mentions must be/i);
    // An edit without mentions keeps the stored list; an edit with mentions replaces it.
    expect(mutate({ action: "edit", commentId: PARENT, baseVersion: 1, text: "Edit" }).mentions)
      .toBeNull();
    expect(mutate({ action: "edit", commentId: PARENT, baseVersion: 1, text: "Edit", mentions: [] }).mentions)
      .toEqual([]);
  });

  it("parses resolve and reopen as a version-checked change with no text", () => {
    for (const action of ["resolve", "reopen"]) {
      expect(mutate({ action, commentId: PARENT, baseVersion: 3 })).toEqual({
        schemaVersion: 1,
        ref: SOURCE_REF,
        action,
        requestId: "request_12345678",
        commentId: PARENT,
        baseVersion: 3,
      });
      expect(() => mutate({ action, commentId: PARENT })).toThrow(/reload/i);
      expect(() => mutate({ action, commentId: PARENT, baseVersion: 1, text: "Done" }))
        .toThrow(/cannot change its text/i);
      expect(() => mutate({ action, commentId: PARENT, baseVersion: 1, mentions: ["staff-1"] }))
        .toThrow(/cannot change its text/i);
    }
    expect(() => mutate({ action: "approve", commentId: PARENT, baseVersion: 1 }))
      .toThrow(/action is invalid/i);
  });

  it("parses a staff list request only without a cursor or limit", () => {
    expect(contract.parseListMediaCommentsRequest({ schemaVersion: 1, ref: SOURCE_REF, staff: true }))
      .toEqual({ schemaVersion: 1, ref: SOURCE_REF, staff: true });
    expect(() => contract.parseListMediaCommentsRequest({
      schemaVersion: 1, ref: SOURCE_REF, staff: true, limit: 5,
    })).toThrow(/only the item reference/i);
    expect(() => contract.parseListMediaCommentsRequest({ schemaVersion: 1, ref: SOURCE_REF, staff: false }))
      .toThrow(/only the item reference/i);
  });

  const storedBase = {
    schemaVersion: 1,
    ref: ASSET_REF,
    canonicalRef: "r2:asset-1",
    authorUid: "staff-2",
    authorName: "Taylor Staff",
    text: "Stored",
    version: 2,
    createFingerprint: "c".repeat(64),
    createdAt: "2026-10-05T12:00:00.000Z",
    updatedAt: "2026-10-05T12:00:00.000Z",
  };
  const stored = (fields) => contract.storedMediaComment("d".repeat(64), ASSET_REF, { ...storedBase, ...fields });

  it("reads comments saved before threads as open top-level comments", () => {
    expect(stored({})).toMatchObject({
      parentId: null, mentions: [], resolvedAt: null, resolvedBy: null, replyCount: 0,
    });
    expect(() => stored({ resolvedAt: "2026-10-05T13:00:00.000Z" })).toThrow(/thread fields/i);
    expect(() => stored({ parentId: PARENT, resolvedAt: "2026-10-05T13:00:00.000Z", resolvedBy: "staff-1" }))
      .toThrow(/thread fields/i);
    expect(() => stored({ parentId: PARENT, replyCount: 1 })).toThrow(/thread fields/i);
    expect(() => stored({ mentions: ["staff-1", "staff-1"] })).toThrow(/thread fields/i);
  });

  it("projects names at read time, hides the reply count, and limits who can resolve", () => {
    const comment = stored({
      mentions: ["staff-1", "gone-1"],
      resolvedAt: "2026-10-05T13:00:00.000Z",
      resolvedBy: "staff-1",
      replyCount: 2,
    });
    const names = new Map([["staff-1", "Sam Staff"]]);
    const asReader = contract.commentProjection("d".repeat(64), comment, "staff-1", null, { names });
    expect(asReader).toMatchObject({
      parentId: null,
      mentions: [{ uid: "staff-1", name: "Sam Staff" }, { uid: "gone-1", name: "Former staff member" }],
      mentionsYou: true,
      resolvedAt: "2026-10-05T13:00:00.000Z",
      resolvedBy: { uid: "staff-1", name: "Sam Staff" },
      canEdit: false,
      canResolve: false,
    });
    expect(asReader).not.toHaveProperty("replyCount");
    expect(asReader.hasReplies).toBe(true);
    expect(contract.commentProjection("d".repeat(64), stored({}), "staff-1", null).hasReplies).toBe(false);
    expect(contract.commentProjection("d".repeat(64), comment, "staff-2", null, { names }).canResolve).toBe(true);
    expect(contract.commentProjection("d".repeat(64), comment, "staff-3", null, { names, moderates: true }).canResolve)
      .toBe(true);
    const reply = stored({ parentId: PARENT });
    expect(contract.commentProjection("d".repeat(64), reply, "staff-2", null, { moderates: true }).canResolve)
      .toBe(false);
  });

  it("keeps the create fingerprint of a plain comment and binds a reply to its parent", () => {
    const plain = createHash("sha256")
      .update(JSON.stringify({ ref: "r2:asset-1", text: "Same" }), "utf8")
      .digest("hex");
    expect(contract.commentCreateFingerprint(ASSET_REF, "Same")).toBe(plain);
    expect(contract.commentCreateFingerprint(ASSET_REF, "Same", { time: null, passage: null, parentId: null, mentions: [] })).toBe(plain);
    expect(contract.commentCreateFingerprint(ASSET_REF, "Same", { parentId: PARENT })).not.toBe(plain);
    expect(contract.commentCreateFingerprint(ASSET_REF, "Same", { mentions: ["staff-1"] })).not.toBe(plain);
  });
});

// A ready web copy for video-1 with the given source frame rate.
function readyRendition(asset, rate, durationSeconds = 120, sourceRate = rate) {
  const prefix = rendition.sourceMediaRenditionOutputPrefix({ id: "video-1", ...asset }, "preview-v1");
  return {
    schemaVersion: 1,
    state: "ready",
    sourceObjectKey: asset.objectKey,
    sourceObjectVersionId: asset.objectVersionId,
    sourceSizeBytes: asset.sizeBytes,
    attemptId: "preview-v1",
    updatedAt: "2026-10-05T16:00:00Z",
    web: {
      objectKey: `${prefix}preview.mp4`,
      objectVersionId: "web-v1",
      sizeBytes: 500,
      mimeType: "video/mp4",
      durationSeconds,
      ...(sourceRate ? { sourceFrameRateNumerator: sourceRate[0], sourceFrameRateDenominator: sourceRate[1] } : {}),
      ...(rate ? { frameRateNumerator: rate[0], frameRateDenominator: rate[1] } : {}),
    },
    poster: {
      objectKey: `${prefix}preview-poster.0000000.jpg`,
      objectVersionId: "poster-v1",
      sizeBytes: 100,
      mimeType: "image/jpeg",
    },
  };
}

describe("timed comment contract", () => {
  const create = (time) => contract.parseMutateMediaCommentRequest({
    schemaVersion: 1,
    ref: SOURCE_REF,
    action: "create",
    requestId: "request_12345678",
    text: "At a frame",
    ...(time === undefined ? {} : { time }),
  });

  it("accepts a frame, a frame range, a millisecond point, or no time", () => {
    const file = { fileVersion: ORIGINAL_FILE };
    expect(create({ startFrame: 1800, ...file }).time)
      .toEqual({ startFrame: 1800, endFrame: null, ...file });
    expect(create({ startFrame: 1800, endFrame: 1829, ...file }).time)
      .toEqual({ startFrame: 1800, endFrame: 1829, ...file });
    expect(create({ startMs: 60_060, ...file }).time).toEqual({ startMs: 60_060, endMs: null, ...file });
    expect(create().time).toBeNull();
  });

  it("rejects mixed units, empty or reversed ranges, and time on an edit", () => {
    const file = { fileVersion: ORIGINAL_FILE };
    expect(() => create({ startFrame: 1, startMs: 1, ...file })).toThrow(/unknown/i);
    expect(() => create({ startFrame: 10, endFrame: 10, ...file })).toThrow(/time is invalid/i);
    expect(() => create({ startFrame: 10, endFrame: 9, ...file })).toThrow(/time is invalid/i);
    expect(() => create({ startFrame: -1, ...file })).toThrow(/time is invalid/i);
    expect(() => create({ startFrame: 1.5, ...file })).toThrow(/time is invalid/i);
    expect(() => create({ startMs: "60", ...file })).toThrow(/time is invalid/i);
    // The file token is required and has a fixed form.
    expect(() => create({ startFrame: 10 })).toThrow(/time is invalid/i);
    expect(() => create({ startFrame: 10, fileVersion: "original-v1" })).toThrow(/time is invalid/i);
    expect(() => contract.parseMutateMediaCommentRequest({
      schemaVersion: 1,
      ref: SOURCE_REF,
      action: "edit",
      requestId: "request_12345678",
      commentId: "a".repeat(64),
      baseVersion: 1,
      text: "Moved",
      time: { startFrame: 1 },
    })).toThrow(/cannot change/i);
  });

  it("derives millisecond times from the asset rate, not the request", () => {
    const at = (rate, time, sourceRate = rate) => contract.timedCommentFields({
      objectVersionId: "original-v1",
      rendition: { state: "ready", web: { durationSeconds: 3600,
        frameRateNumerator: rate[0], frameRateDenominator: rate[1],
        ...(sourceRate ? { sourceFrameRateNumerator: sourceRate[0], sourceFrameRateDenominator: sourceRate[1] } : {}) } },
    }, { fileVersion: ORIGINAL_FILE, ...time });
    // Frame n starts at n * den / num seconds; a range ends where its last frame ends.
    expect(at([30000, 1001], { startFrame: 1800, endFrame: 1829 })).toEqual({
      sourceVersion: "original-v1", startFrame: 1800, endFrame: 1829,
      rateNum: 30000, rateDen: 1001, startMs: 60_060, endMs: 61_061,
    });
    expect(at([24000, 1001], { startFrame: 24, endFrame: null }).startMs).toBe(1_001);
    expect(at([60000, 1001], { startFrame: 3600, endFrame: null }).startMs).toBe(60_060);
    expect(() => at([30000, 1001], { startMs: 1, endMs: null })).toThrow(/frame rate/i);
    expect(() => contract.timedCommentFields(null, { startMs: 1, endMs: null }))
      .toThrow(/only on videos/i);
  });

  it("keeps a time inside the measured video", () => {
    const at = (web, time) => contract.timedCommentFields(
      { objectVersionId: "original-v1", rendition: { state: "ready", web } },
      { fileVersion: ORIGINAL_FILE, ...time },
    );
    // One second at 25 fps has frames 0 to 24.
    const second = { durationSeconds: 1, frameRateNumerator: 25, frameRateDenominator: 1,
      sourceFrameRateNumerator: 25, sourceFrameRateDenominator: 1 };
    expect(at(second, { startFrame: 0, endFrame: 24 }).endMs).toBe(1_000);
    expect(() => at(second, { startFrame: 0, endFrame: 25 })).toThrow(/past the end/i);
    expect(() => at(second, { startFrame: 25, endFrame: null })).toThrow(/past the end/i);
    const unmeasured = { durationSeconds: 1 };
    expect(at(unmeasured, { startMs: 0, endMs: 1_000 }).endMs).toBe(1_000);
    expect(() => at(unmeasured, { startMs: 0, endMs: 1_001 })).toThrow(/past the end/i);
    // Without a measured duration the server cannot check a time, so it refuses it.
    expect(() => at({}, { startMs: 86_400_000, endMs: null })).toThrow(/web copy/i);
  });

  it("rejects a time picked on a file that was replaced since", () => {
    const asset = { objectVersionId: "replacement-v2", rendition: { state: "ready", web: { durationSeconds: 60,
      frameRateNumerator: 30000, frameRateDenominator: 1001,
      sourceFrameRateNumerator: 30000, sourceFrameRateDenominator: 1001 } } };
    let error;
    try {
      contract.timedCommentFields(asset, { startFrame: 30, endFrame: null, fileVersion: ORIGINAL_FILE });
    } catch (caught) {
      error = caught;
    }
    expect(error?.message).toMatch(/replaced/i);
    expect(error?.status ?? error?.statusCode).toBe(409);
    expect(error?.code).toBe(contract.COMMENT_TIME_CHANGED_CODE);
  });

  it("uses milliseconds when the web copy rate differs from a variable-rate original", () => {
    const at = (rate, sourceRate, time) => contract.timedCommentFields({
      objectVersionId: "original-v1",
      rendition: { state: "ready", web: { durationSeconds: 3600,
        ...(rate ? { frameRateNumerator: rate[0], frameRateDenominator: rate[1] } : {}),
        sourceFrameRateNumerator: sourceRate[0], sourceFrameRateDenominator: sourceRate[1] } },
    }, { fileVersion: ORIGINAL_FILE, ...time });
    // A phone file reports 29.97 fps but averages about 25.8; the web copy came out at 25 fps.
    expect(() => at([25, 1], [30000, 1001], { startFrame: 30, endFrame: null }))
      .toThrow(/frame rate/i);
    expect(at([25, 1], [30000, 1001], { startMs: 1_200, endMs: null }))
      .toMatchObject({ startFrame: null, rateNum: null, startMs: 1_200 });
    // A web copy made before its rate was measured also uses milliseconds.
    expect(at(null, [30000, 1001], { startMs: 1_200, endMs: null }).rateNum).toBeNull();
    // Equal fractions in other terms still count as the same rate.
    expect(at([60000, 2002], [30000, 1001], { startFrame: 1800, endFrame: null }).startMs).toBe(60_060);
  });
});

describe("media feedback API", () => {
  let db;
  let nowIndex;
  const log = { error: vi.fn(), warn: vi.fn(), info: vi.fn() };
  const registry = new Map([["video-library", {
    id: "video-library",
    prefix: "",
  }]]);

  beforeAll(() => {
    if (!process.env.FIRESTORE_EMULATOR_HOST) {
      throw new Error("Use the Firestore emulator for media feedback tests");
    }
    if (!admin.apps.length) admin.initializeApp({ projectId: "demo-njpbs" });
    db = isolatedFirestore("media-feedback.test.js");
  });

  beforeEach(async () => {
    await clearEmulatorFirestore(
      `http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/demo-njpbs/databases/(default)/documents`,
      { method: "DELETE" }, db);
    await Promise.all([
      db.doc("media_assets/asset-1").set(storedAsset()),
      db.doc(`media_assets/${VOICEOVER_ASSET_ID}`).set(storedVoiceover()),
      db.doc("mediaSourceAssets/video-1").set(storedSourceAsset()),
      db.doc("users/staff-1").set({
        active: true,
        displayName: "Sam Staff",
        grants: [{ role: "editor" }],
      }),
      db.doc("users/staff-2").set({
        active: true,
        displayName: "Taylor Staff",
        grants: [{ role: "editor" }],
      }),
      db.doc("users/admin-1").set({
        active: true,
        displayName: "Alex Admin",
        role: "super_admin",
      }),
    ]);
    nowIndex = 0;
    log.error.mockClear();
  });

  function runtime(currentActor, overrides = {}) {
    return {
      firestore: db,
      requirePrincipalFn: vi.fn(async () => currentActor),
      isActiveFn: vi.fn(async () => currentActor.approvedActive),
      verifyAppCheckFn: vi.fn(async () => true),
      registryFn: () => registry,
      authorizeFn: vi.fn(async () => true),
      nowFn: () => admin.firestore.Timestamp.fromDate(
        new Date(Date.UTC(2026, 9, 5, 12, 0, nowIndex++)),
      ),
      log,
      ...overrides,
    };
  }

  async function invoke(factory, body, currentActor = actor(), overrides = {}) {
    const res = response();
    await factory(runtime(currentActor, overrides))(request(body), res);
    return res;
  }

  const getReview = (ref = ASSET_REF, currentActor, overrides) => invoke(
    createCmsGetMediaReviewHandler,
    { schemaVersion: 1, ref },
    currentActor,
    overrides,
  );
  const saveReview = (body, currentActor, overrides) => invoke(
    createCmsSaveMediaReviewHandler,
    { schemaVersion: 1, ref: ASSET_REF, ...body },
    currentActor,
    overrides,
  );
  const listComments = (body = {}, currentActor, overrides) => invoke(
    createCmsListMediaCommentsHandler,
    { schemaVersion: 1, ref: ASSET_REF, ...body },
    currentActor,
    overrides,
  );
  const mutateComment = (body, currentActor, overrides) => invoke(
    createCmsMutateMediaCommentHandler,
    { schemaVersion: 1, ref: ASSET_REF, requestId: randomUUID(), ...body },
    currentActor,
    overrides,
  );

  describe("library file approvals", () => {
    const list = (ref = ASSET_REF, currentActor) => invoke(createCmsGetMediaReviewHandler,
      { schemaVersion: 1, ref, approvalHistory: {} }, currentActor);

    it("offers history and refuses approval when an earlier image has no recorded file identity", async () => {
      const result = await list();
      expect(result.statusCode, JSON.stringify(result.body)).toBe(200);
      expect(result.body).toMatchObject({ versions: { original: null, viewingCopy: null }, current: [], history: [] });
      const save = await saveReview({ approval: { rendition: "original", purpose: "editorial", version: "a".repeat(64) } });
      expect(save.statusCode).toBe(409);
      expect(save.body.code).toBe("media_approval_version_changed");
    });

    it("keeps image approvals separate by rendition and purpose and retains history after replacement", async () => {
      const reference = db.doc("media_assets/asset-1");
      const masterHash = "b".repeat(64);
      await reference.update({
        contentHash: "a".repeat(64),
        master: { contentHash: masterHash, key: `masters/bb/${masterHash}.jpg`,
          mimeType: "image/jpeg", retained: true, sizeBytes: 1024, width: 100, height: 100 },
      });
      const { versions } = (await list()).body;
      const editorial = { rendition: "viewingCopy", purpose: "editorial", version: versions.viewingCopy };
      const first = await saveReview({ approval: editorial });
      expect(first.statusCode, JSON.stringify(first.body)).toBe(200);
      expect(first.body.approval).toMatchObject({ ...editorial, originalName: "feedback.png", approvedByName: "Sam Staff" });
      expect((await saveReview({ approval: { ...editorial, rendition: "original" } })).statusCode).toBe(409);
      const original = { rendition: "original", purpose: "technical", version: versions.original };
      expect((await saveReview({ approval: original }, actor("staff-2"))).statusCode).toBe(200);
      const technical = { ...editorial, purpose: "technical" };
      expect((await saveReview({ approval: technical }, actor("staff-2"))).statusCode).toBe(200);

      await reference.update({ version: 4, description: "Metadata only" });
      expect((await list()).body.current).toEqual(expect.arrayContaining([
        first.body.approval, expect.objectContaining(original), expect.objectContaining(technical),
      ]));
      await reference.update({ version: 5, contentHash: "c".repeat(64), originalName: "replacement.png", master: null });
      const fresh = (await list()).body;
      expect(fresh.versions.original).not.toBe(versions.original);
      expect(fresh.versions.viewingCopy).toBeNull();
      expect(fresh.current).toEqual([]);
      expect(fresh.history).toMatchObject([technical, original, first.body.approval]);
      expect((await saveReview({ approval: editorial })).statusCode).toBe(409);
    });

    it.each([
      ["audio", "audio/wav", "interview.wav"],
      ["document", "application/pdf", "notice.pdf"],
    ])("checks access before reading or recording approval for a %s original", async (kind, mimeType, originalName) => {
      await db.doc("media_assets/asset-1").set(storedAsset({
        kind, mimeType, originalName, width: null, height: null, contentHash: "d".repeat(64),
      }));
      const result = await list();
      expect(result.statusCode, JSON.stringify(result.body)).toBe(200);
      expect(result.body.versions).toEqual({ original: expect.stringMatching(/^[0-9a-f]{64}$/), viewingCopy: null });
      const request = { approval: { rendition: "original", purpose: "editorial", version: result.body.versions.original } };
      const denied = actor("unassigned", []);
      expect((await list(ASSET_REF, denied)).statusCode).toBe(404);
      expect((await saveReview(request, denied)).statusCode).toBe(404);
      expect((await saveReview(request)).body.approval).toMatchObject({ ...request.approval, originalName });
    });
  });

  describe("video version approvals", () => {
    const list = (currentActor, overrides, cursor) => invoke(createCmsGetMediaReviewHandler, {
      schemaVersion: 1, ref: SOURCE_REF, approvalHistory: cursor ? { cursor } : {},
    }, currentActor, overrides);
    const approve = (approval, currentActor, overrides) => saveReview({ ref: SOURCE_REF, approval }, currentActor, overrides);

    it("records an older original once per purpose and keeps its attribution after replacement", async () => {
      const initial = await list();
      expect(initial.statusCode, JSON.stringify(initial.body)).toBe(200);
      const version = initial.body.versions.original;
      expect(initial.body).toMatchObject({ versions: { viewingCopy: null }, current: [], history: [] });
      const editorial = { rendition: "original", version, purpose: "editorial" };
      const first = await approve(editorial);
      expect(first.statusCode, JSON.stringify(first.body)).toBe(200);
      expect(first.body.approval).toMatchObject({ ...editorial, approvedByName: "Sam Staff",
        approvedAt: "2026-10-05T12:00:00.000Z", originalName: "feedback.mp4" });
      expect((await approve(editorial, actor("staff-2"))).body).toEqual(first.body);
      expect((await list()).body.current).toEqual([first.body.approval]);
      expect((await approve({ ...editorial, purpose: "technical" }, actor("staff-2"))).body.approval)
        .toMatchObject({ purpose: "technical", approvedByName: "Taylor Staff" });

      await db.doc("mediaSourceAssets/video-1").update({ version: 3, description: "Metadata edit" });
      expect((await list()).body.current).toHaveLength(2);
      await db.doc("mediaSourceAssets/video-1").update({ objectVersionId: "replacement-version", originalName: "replacement.mp4" });
      await db.doc("users/staff-1").update({ displayName: "Changed name" });
      const after = await list();
      expect(after.body.versions.original).not.toBe(version);
      expect(after.body.current).toEqual([]);
      expect(after.body.history).toMatchObject([{ purpose: "technical" }, first.body.approval]);
      const stale = await approve(editorial);
      expect(stale.statusCode).toBe(409);
      expect(stale.body.code).toBe("media_approval_version_changed");
      expect((await list()).body.history).toEqual(after.body.history);
    });

    it("rejects a replaced viewing copy independently of the original and requires access", async () => {
      const asset = storedSourceAsset();
      const copy = readyRendition(asset, [25, 1]);
      const reference = db.doc("mediaSourceAssets/video-1");
      await reference.update({ rendition: copy });
      const versions = (await list()).body.versions;
      expect(versions.viewingCopy).toMatch(/^[0-9a-f]{64}$/);
      const approval = { rendition: "viewingCopy", version: versions.viewingCopy, purpose: "editorial" };
      expect((await approve({ ...approval, rendition: "original" })).statusCode).toBe(409);
      expect((await approve({ ...approval, purpose: "other" })).statusCode).toBe(400);
      expect((await approve(approval, actor("staff-2", [], false))).statusCode).toBe(403);
      expect((await approve(approval, actor(), { verifyAppCheckFn: async () => {
        throw Object.assign(new Error("Missing App Check"), { status: 403 });
      } })).statusCode).toBe(403);
      const denied = { authorizeFn: async () => { throw new mediaSources.MediaSourceAccessError(403, "Denied"); } };
      expect((await list(actor(), denied)).statusCode).toBe(404);
      expect((await approve(approval, actor(), denied)).statusCode).toBe(404);
      expect((await approve(approval)).statusCode).toBe(200);

      await reference.update({ "rendition.web.objectVersionId": "second-web-version" });
      const fresh = await list();
      expect(fresh.body.versions.original).toBe(versions.original);
      expect(fresh.body.versions.viewingCopy).not.toBe(versions.viewingCopy);
      expect(fresh.body.current).toEqual([]);
      expect(fresh.body.history).toMatchObject([approval]);
      expect((await approve(approval)).statusCode).toBe(409);
    });
  });

  describe("comment CSV export", () => {
    const id = (n) => n.toString(16).padStart(64, "0");
    const exportComments = (filter = "all", currentActor, overrides) =>
      listComments({ export: filter }, currentActor, overrides);
    async function seedComments(count) {
      const collection = contract.mediaComments(db, ASSET_REF);
      for (let offset = 0; offset < count; offset += 400) {
        const batch = db.batch();
        for (let index = offset; index < Math.min(count, offset + 400); index++) {
          batch.set(collection.doc(id(index + 1)), {
            schemaVersion: 1, ref: ASSET_REF, canonicalRef: "r2:asset-1",
            authorUid: index === count - 1 ? "staff-1" : "staff-2",
            authorName: "Taylor Staff", text: `Comment ${index + 1}`, version: 1,
            createFingerprint: "c".repeat(64),
            createdAt: admin.firestore.Timestamp.fromMillis(1_800_000_000_000 + index),
            updatedAt: admin.firestore.Timestamp.fromMillis(1_800_000_000_000 + index),
            parentId: index > 1 ? id(1) : null,
            mentions: index === count - 1 ? ["staff-1"] : [],
            ...(index === 1 ? { resolvedAt: admin.firestore.Timestamp.now(), resolvedBy: "staff-2" } : {}),
          });
        }
        await batch.commit();
      }
    }

    it("exports complete filtered threads beyond the loaded page and audits metadata only", async () => {
      await seedComments(35);
      await saveReview({ baseVersion: 0, moreLikeThis: false, notes: "Private export exclusion" });
      for (const [filter, expected] of [
        ["open", [1, ...Array.from({ length: 33 }, (_, i) => i + 3)]],
        ["resolved", [2]],
        ["mine", [1, ...Array.from({ length: 33 }, (_, i) => i + 3)]],
        ["mentions", [1, ...Array.from({ length: 33 }, (_, i) => i + 3)]],
        ["all", Array.from({ length: 35 }, (_, i) => i + 1)],
      ]) {
        const result = await exportComments(filter);
        expect(result.statusCode, JSON.stringify(result.body)).toBe(200);
        expect(result.body.comments.map(comment => comment.id)).toEqual(expected.map(id));
        expect(result.body.exported).toBe(true);
        expect(result.headers.get("cache-control")).toBe("private, no-store");
        expect(JSON.stringify(result.body)).not.toMatch(/Private export exclusion|createFingerprint|canonicalRef/);
      }
      const entries = (await db.collection("admin_logs").get()).docs.map(doc => doc.data());
      expect(entries).toHaveLength(5);
      expect(entries.every(entry => entry.action === "media_comment_export" && entry.actorUid === "staff-1")).toBe(true);
      expect(entries.map(entry => entry.after.count).sort((a, b) => a - b)).toEqual([1, 34, 34, 34, 35]);
      expect(JSON.stringify(entries)).not.toContain("Comment 1");
    });

    it("fails closed for lost access, missing items, App Check and audit failures", async () => {
      await seedComments(1);
      expect((await exportComments("all", actor("staff-1", [], false))).statusCode).toBe(403);
      expect((await exportComments("all", actor("staff-1", []))).statusCode).toBe(404);
      expect((await exportComments("all", actor(), {
        verifyAppCheckFn: async () => { throw Object.assign(new Error("App Check required"), { status: 401 }); },
      })).statusCode).toBe(401);
      const failed = await exportComments("all", actor(), {
        auditFn: () => { throw new Error("audit unavailable"); },
      });
      expect(failed.statusCode).toBe(500);
      expect(failed.body).not.toHaveProperty("comments");
      await db.doc("media_assets/asset-1").delete();
      expect((await exportComments()).statusCode).toBe(404);
      expect((await db.collection("admin_logs").get()).empty).toBe(true);
    });

    it("bounds the complete asset scan and never exports a partial thread", async () => {
      await seedComments(1001);
      const overflow = await exportComments("resolved");
      expect(overflow.statusCode).toBe(413);
      expect(overflow.body).not.toHaveProperty("comments");
      expect((await db.collection("admin_logs").get()).empty).toBe(true);
      await contract.mediaComments(db, ASSET_REF).doc(id(1001)).delete();
      const complete = await exportComments();
      expect(complete.statusCode).toBe(200);
      expect(complete.body.comments).toHaveLength(1000);
    });

    it("rejects unknown filters and mixed paging/staff/export requests", async () => {
      for (const fields of [
        { export: true }, { export: "__proto__" }, { export: "all", limit: 1 },
        { export: "all", cursor: "cursor" }, { export: "all", staff: true },
      ]) {
        expect((await listComments(fields)).statusCode).toBe(400);
      }
    });

    it("serializes a stored 29.97 fps range and marks it earlier after file replacement", async () => {
      const asset = storedSourceAsset();
      await db.doc("mediaSourceAssets/video-1").set({ ...asset, rendition: readyRendition(asset, [30000, 1001]) });
      const created = await mutateComment({ ref: SOURCE_REF, action: "create", text: 'José, check "audio"\n第二行',
        time: { startFrame: 1800, endFrame: 1830, fileVersion: STORED_FILE } });
      expect(created.statusCode, JSON.stringify(created.body)).toBe(200);
      const current = await listComments({ ref: SOURCE_REF, export: "all" });
      expect(current.statusCode).toBe(200);
      const csv = mediaCommentsCsv(current.body.comments);
      expect(csv).toContain('"00:01:00;02","60.06","00:01:01;02","61.061"');
      expect(csv).toContain('"José, check ""audio""\n第二行"');
      expect(csv).toContain('"Current"');
      await db.doc("mediaSourceAssets/video-1").update({ objectVersionId: "replacement-version" });
      const earlier = await listComments({ ref: SOURCE_REF, export: "all" });
      expect(earlier.statusCode).toBe(200);
      expect(mediaCommentsCsv(earlier.body.comments)).toContain('"Earlier"');
      expect(JSON.stringify(earlier.body)).not.toMatch(/private-version|replacement-version|sourceVersion/);
      await db.doc("mediaSourceAssets/video-1").update({ lifecycle: "binned" });
      expect((await listComments({ ref: SOURCE_REF, export: "all" })).statusCode).toBe(404);
    });
  });

  it("keeps normal reviews private and enforces optimistic versions", async () => {
    const saved = await saveReview({
      baseVersion: 0,
      moreLikeThis: true,
      notes: "Private note",
    });
    expect(saved.statusCode, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.review).toEqual({
      moreLikeThis: true,
      notes: "Private note",
      version: 1,
      updatedAt: "2026-10-05T12:00:00.000Z",
    });
    expect((await getReview()).body.review).toEqual(saved.body.review);
    expect((await getReview(ASSET_REF, actor("staff-2"))).body.review).toBeNull();

    const stale = await saveReview({
      baseVersion: 0,
      moreLikeThis: false,
      notes: "Stale note",
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.body.code).toBe("media_review_conflict");
    expect((await db.collection("admin_logs").get()).empty).toBe(true);
  });

  it("uses the existing voiceover review record and preserves its favorite", async () => {
    const legacyRef = db.doc(
      `voiceoverReviews/staff-1/takes/${VOICEOVER_TAKE_ID}`,
    );
    await legacyRef.set({
      schemaVersion: 1,
      manifestVersion: 1,
      takeId: VOICEOVER_TAKE_ID,
      favorite: true,
      moreLikeThis: false,
      notes: "Legacy note",
      version: 4,
      createdAt: "2026-09-10T17:00:00.000Z",
      updatedAt: "2026-09-10T17:30:00.000Z",
    });
    expect((await getReview(VOICEOVER_REF)).body.review).toEqual({
      moreLikeThis: false,
      notes: "Legacy note",
      version: 4,
      updatedAt: "2026-09-10T17:30:00.000Z",
    });

    const saved = await invoke(createCmsSaveMediaReviewHandler, {
      schemaVersion: 1,
      ref: VOICEOVER_REF,
      baseVersion: 4,
      moreLikeThis: true,
      notes: "Common API note",
    });
    expect(saved.statusCode, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.review.version).toBe(5);
    expect((await legacyRef.get()).data()).toMatchObject({
      favorite: true,
      moreLikeThis: true,
      notes: "Common API note",
      version: 5,
    });
    expect((await db.collection("mediaReviews").get()).empty).toBe(true);
  });

  it("hides a voiceover from an active reader whose email is unverified", async () => {
    const grants = [{ role: "contributor", sections: ["news"], registeredMediaSections: ["news"] }];
    const reader = actor("voiceover-reviewer", grants);
    const unverified = { ...reader, emailVerified: false };
    const verifiedReview = await getReview(VOICEOVER_REF, reader);
    expect(verifiedReview.statusCode, JSON.stringify(verifiedReview.body)).toBe(200);

    const review = await invoke(createCmsSaveMediaReviewHandler, {
      schemaVersion: 1, ref: VOICEOVER_REF, baseVersion: 0, moreLikeThis: true, notes: "Unverified note",
    }, unverified);
    const comment = await mutateComment({ ref: VOICEOVER_REF, action: "create", text: "Unverified comment" }, unverified);
    for (const result of [await getReview(VOICEOVER_REF, unverified), review, comment]) {
      expect(result.statusCode).toBe(404);
      expect(result.body).toEqual({ error: "Media asset is unavailable" });
    }
  });

  it("supports an authorized S3 item and rejects a source identity mismatch", async () => {
    const saved = await invoke(createCmsSaveMediaReviewHandler, {
      schemaVersion: 1,
      ref: SOURCE_REF,
      baseVersion: 0,
      moreLikeThis: false,
      notes: "Video note",
    });
    expect(saved.statusCode, JSON.stringify(saved.body)).toBe(200);
    await db.doc("mediaSourceAssets/video-1").update({ sourceId: "other-source" });
    const denied = await getReview(SOURCE_REF);
    expect(denied.statusCode).toBe(404);
  });

  it("denies inactive actors, admits area-scoped Editors and rechecks the asset on write", async () => {
    const inactive = await getReview(ASSET_REF, actor("staff-1", [{ role: "editor" }], false));
    expect(inactive.statusCode).toBe(403);
    const scoped = await getReview(
      ASSET_REF,
      actor("staff-1", [{ role: "editor", sections: ["arts"], registeredMediaSections: ["arts"] }]),
    );
    expect(scoped.statusCode).toBe(200);

    const first = await saveReview({
      baseVersion: 0,
      moreLikeThis: false,
      notes: "Before bin",
    });
    expect(first.statusCode).toBe(200);
    await db.doc("media_assets/asset-1").update({ lifecycle: "binned" });
    const afterBin = await saveReview({
      baseVersion: 1,
      moreLikeThis: true,
      notes: "After bin",
    });
    expect(afterBin.statusCode).toBe(404);
  });

  it("requires App Check before authenticating review and comment mutations", async () => {
    const requirePrincipalFn = vi.fn();
    const verifyAppCheckFn = vi.fn(async () => {
      throw Object.assign(new Error("Missing App Check token"), { status: 401 });
    });
    for (const [factory, body] of [
      [createCmsSaveMediaReviewHandler, {
        schemaVersion: 1,
        ref: ASSET_REF,
        baseVersion: 0,
        moreLikeThis: false,
        notes: "",
      }],
      [createCmsMutateMediaCommentHandler, {
        schemaVersion: 1,
        ref: ASSET_REF,
        action: "create",
        requestId: randomUUID(),
        text: "Comment",
      }],
    ]) {
      const res = response();
      await factory({
        firestore: db,
        verifyAppCheckFn,
        requirePrincipalFn,
        log,
      })(request(body, false), res);
      expect(res.statusCode).toBe(401);
    }
    expect(requirePrincipalFn).not.toHaveBeenCalled();
  });

  it("shares comments with authorized staff but lets only the author change them", async () => {
    const created = await mutateComment({
      action: "create",
      text: "Shared observation",
    }, { ...actor(), displayName: "Caller-controlled name" });
    expect(created.statusCode, JSON.stringify(created.body)).toBe(200);
    expect(created.body.comment).toMatchObject({
      authorUid: "staff-1",
      authorName: "Sam Staff",
      text: "Shared observation",
      version: 1,
      canEdit: true,
    });
    const commentId = created.body.comment.id;
    const otherList = await listComments({}, actor("staff-2"));
    expect(otherList.body.comments).toEqual([
      expect.objectContaining({ id: commentId, canEdit: false }),
    ]);
    const adminEdit = await mutateComment({
      action: "edit",
      commentId,
      baseVersion: 1,
      text: "Admin override",
    }, actor("admin-1", [{ role: "super_admin" }]));
    expect(adminEdit.statusCode).toBe(403);

    const edited = await mutateComment({
      action: "edit",
      commentId,
      baseVersion: 1,
      text: "Author revision",
    });
    expect(edited.statusCode).toBe(200);
    expect(edited.body.comment).toMatchObject({
      text: "Author revision",
      version: 2,
      canEdit: true,
    });
    const stale = await mutateComment({
      action: "edit",
      commentId,
      baseVersion: 1,
      text: "Stale revision",
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.body.code).toBe("media_comment_conflict");
  });

  it("makes creates idempotent without resurrecting a deleted comment", async () => {
    const requestId = randomUUID();
    const create = {
      action: "create",
      requestId,
      text: "Keep one copy",
    };
    const first = await mutateComment(create);
    const replay = await mutateComment(create);
    expect(replay.body.comment).toEqual(first.body.comment);
    const changedReplay = await mutateComment({ ...create, text: "Different text" });
    expect(changedReplay.statusCode).toBe(409);

    const removed = await mutateComment({
      action: "delete",
      commentId: first.body.comment.id,
      baseVersion: 1,
    });
    expect(removed.body.comment).toBeNull();
    const replayAfterDelete = await mutateComment(create);
    expect(replayAfterDelete.statusCode).toBe(200);
    expect(replayAfterDelete.body.comment).toBeNull();
    expect((await db.collectionGroup("items").get()).docs.filter(
      (document) => document.ref.path.startsWith("mediaComments/"),
    )).toHaveLength(0);
    expect((await db.collectionGroup("requests").get()).docs.filter(
      (document) => document.ref.path.startsWith("mediaComments/"),
    )).toHaveLength(1);

    const audits = (await db.collection("admin_logs").get()).docs
      .map((document) => document.data());
    expect(audits.map((entry) => entry.action).sort()).toEqual([
      "media_comment_create",
      "media_comment_delete",
    ]);
    expect(JSON.stringify(audits)).not.toContain("Keep one copy");
  });

  it("rolls back the comment and receipt when the audit cannot be created", async () => {
    const failed = await mutateComment({
      action: "create",
      text: "Must not commit",
    }, actor(), {
      auditFn: () => { throw new Error("audit unavailable"); },
    });
    expect(failed.statusCode).toBe(500);
    expect((await db.collectionGroup("items").get()).docs.filter(
      (document) => document.ref.path.startsWith("mediaComments/"),
    )).toHaveLength(0);
    expect((await db.collectionGroup("requests").get()).docs.filter(
      (document) => document.ref.path.startsWith("mediaComments/"),
    )).toHaveLength(0);
    expect((await db.collection("admin_logs").get()).empty).toBe(true);
  });

  it("paginates comments oldest first with a cursor bound to the item", async () => {
    const created = [];
    for (const text of ["First", "Second", "Third"]) {
      created.push((await mutateComment({ action: "create", text })).body.comment);
    }
    const first = await listComments({ limit: 2 });
    expect(first.body.comments.map((comment) => comment.text)).toEqual([
      "First",
      "Second",
    ]);
    expect(first.body.nextCursor).toBeTypeOf("string");
    const second = await listComments({ limit: 2, cursor: first.body.nextCursor });
    expect(second.body.comments.map((comment) => comment.text)).toEqual(["Third"]);
    expect(second.body.nextCursor).toBeNull();
    expect(() => contract.parseListMediaCommentsRequest({
      schemaVersion: 1,
      ref: VOICEOVER_REF,
      cursor: first.body.nextCursor,
    })).toThrow(/cursor/i);
    expect(created.map((comment) => comment.id)).toHaveLength(3);
  });

  it("lets only one same-version edit win a race", async () => {
    const created = await mutateComment({ action: "create", text: "Original" });
    const commentId = created.body.comment.id;
    const [left, right] = await Promise.all([
      mutateComment({
        action: "edit",
        commentId,
        baseVersion: 1,
        text: "Left edit",
      }),
      mutateComment({
        action: "edit",
        commentId,
        baseVersion: 1,
        text: "Right edit",
      }),
    ]);
    expect([left.statusCode, right.statusCode].sort()).toEqual([200, 409]);
    const page = await listComments();
    expect(page.body.comments[0].version).toBe(2);
  });

  const mutateSource = (body) => invoke(createCmsMutateMediaCommentHandler, {
    schemaVersion: 1, ref: SOURCE_REF, requestId: randomUUID(), ...body,
  });

  describe("comments on a transcript passage", () => {
    const TRANSCRIPT = "d".repeat(64);
    const passage = (fields = {}) => ({ transcriptId: TRANSCRIPT, revision: 2, index: 4, quote: "We open at nine.", ...fields });
    const comment = (fields = {}) => ({
      action: "create", text: "Check this quote", time: { startMs: 1_000, endMs: 4_000, fileVersion: STORED_FILE },
      passage: passage(), ...fields,
    });
    const listSource = async () => (await invoke(createCmsListMediaCommentsHandler, { schemaVersion: 1, ref: SOURCE_REF })).body.comments;
    beforeEach(async () => {
      const asset = storedSourceAsset();
      await db.doc("mediaSourceAssets/video-1").set({ ...asset, rendition: readyRendition(asset, null) });
      await db.doc(`mediaSourceTranscriptJobs/${TRANSCRIPT}`).set({
        id: TRANSCRIPT, phase: "ready", assetId: "video-1", sourceId: "video-library",
        sourceObjectVersionId: asset.objectVersionId, editRevision: 2, totalSegments: 10,
      });
    });

    it("keeps the words and the transcript version after the transcript is corrected", async () => {
      const created = await mutateSource(comment());
      expect(created.statusCode, JSON.stringify(created.body)).toBe(200);
      expect(created.body.comment.passage).toEqual({
        transcriptId: TRANSCRIPT, index: 4, quote: "We open at nine.", current: true,
      });
      await db.doc(`mediaSourceTranscriptJobs/${TRANSCRIPT}`).update({ editRevision: 3 });
      const [listed] = await listSource();
      expect(listed.passage).toMatchObject({ quote: "We open at nine.", current: false });
      const stored = await contract.mediaComments(db, SOURCE_REF).doc(created.body.comment.id).get();
      expect(stored.data().passage).toEqual(passage());
      const audits = JSON.stringify((await db.collection("admin_logs").get()).docs.map((row) => row.data()));
      expect(audits).not.toContain("We open at nine.");
    });

    it("saves a comment on the version that was open when a colleague corrected it meanwhile", async () => {
      await db.doc(`mediaSourceTranscriptJobs/${TRANSCRIPT}`).update({ editRevision: 3 });
      const created = await mutateSource(comment());
      expect(created.statusCode, JSON.stringify(created.body)).toBe(200);
      expect(created.body.comment.passage.current).toBe(false);
    });

    it("replays the same request and refuses it for another passage", async () => {
      const requestId = randomUUID();
      const first = await mutateSource(comment({ requestId }));
      const again = await mutateSource(comment({ requestId }));
      expect(again.body.comment.id).toBe(first.body.comment.id);
      expect(await listSource()).toHaveLength(1);
      const other = await mutateSource(comment({ requestId, passage: passage({ index: 5 }) }));
      expect(other.statusCode).toBe(409);
    });

    it.each([
      ["another video", { assetId: "video-2" }],
      ["another source", { sourceId: "other-library" }],
      ["an earlier file", { sourceObjectVersionId: "older" }],
      ["an unfinished transcript", { phase: "running" }],
      ["a version that never existed", { editRevision: 1 }],
      ["a passage past the end", { totalSegments: 4 }],
    ])("refuses %s and saves nothing", async (_label, change) => {
      await db.doc(`mediaSourceTranscriptJobs/${TRANSCRIPT}`).update(change);
      const refused = await mutateSource(comment());
      expect(refused.statusCode).toBe(409);
      expect(refused.body.error).toContain("Reload the transcript");
      expect(await listSource()).toEqual([]);
    });

    it("refuses a transcript that does not exist, a passage with no time and a passage on a reply", async () => {
      expect((await mutateSource(comment({ passage: passage({ transcriptId: "e".repeat(64) }) }))).statusCode).toBe(409);
      expect((await mutateSource(comment({ time: undefined }))).statusCode).toBe(400);
      const parent = await mutateSource(comment());
      expect((await mutateSource(comment({ parentId: parent.body.comment.id }))).statusCode).toBe(400);
      expect((await mutateSource({ action: "create", text: "Reply", parentId: parent.body.comment.id, passage: passage() })).statusCode).toBe(400);
    });

    it.each([
      { transcriptId: "short" }, { revision: -1 }, { index: 1.5 }, { quote: " " }, { quote: "a".repeat(501) }, { extra: true },
    ])("refuses the malformed passage %j", async (fields) => {
      expect((await mutateSource(comment({ passage: passage(fields) }))).statusCode).toBe(400);
    });

    it("keeps the passage through an edit and carries it into the export", async () => {
      const created = await mutateSource(comment());
      const edited = await mutateSource({
        action: "edit", commentId: created.body.comment.id, baseVersion: 1, text: "Quote is right",
      });
      expect(edited.body.comment).toMatchObject({ text: "Quote is right", passage: { quote: "We open at nine.", current: true } });
      const exported = await invoke(createCmsListMediaCommentsHandler, { schemaVersion: 1, ref: SOURCE_REF, export: "all" });
      expect(exported.body.comments[0].passage).toMatchObject({ index: 4, current: true });
    });
  });

  it("stores a frame range on the current file version and keeps it on that version", async () => {
    const asset = storedSourceAsset();
    await db.doc("mediaSourceAssets/video-1").set({
      ...asset,
      rendition: readyRendition(asset, [30000, 1001]),
    });
    const created = await mutateSource({
      action: "create", text: "Logo is cut off", time: { startFrame: 1800, endFrame: 1829, fileVersion: STORED_FILE },
    });
    expect(created.statusCode, JSON.stringify(created.body)).toBe(200);
    expect(created.body.comment.time).toEqual({
      startFrame: 1800, endFrame: 1829, rateNum: 30000, rateDen: 1001,
      startMs: 60_060, endMs: 61_061, currentVersion: true,
    });
    const stored = await contract.mediaComments(db, SOURCE_REF).doc(created.body.comment.id).get();
    expect(stored.data()).toMatchObject({ sourceVersion: "private-version", startFrame: 1800 });
    expect(JSON.stringify(created.body)).not.toContain("private-version");

    const untimed = await mutateSource({ action: "create", text: "General note" });
    expect(untimed.body.comment).not.toHaveProperty("time");

    // A replaced original has a new S3 version; the old comment stays on its own version.
    await db.doc("mediaSourceAssets/video-1").update({
      objectVersionId: "replacement-version",
      rendition: admin.firestore.FieldValue.delete(),
    });
    const listed = await invoke(createCmsListMediaCommentsHandler, { schemaVersion: 1, ref: SOURCE_REF });
    expect(listed.statusCode, JSON.stringify(listed.body)).toBe(200);
    expect(listed.body.comments.find((comment) => comment.id === created.body.comment.id).time)
      .toMatchObject({ startFrame: 1800, currentVersion: false });

    // A reviewer who still has the old file open cannot stamp its time on the replacement.
    const stale = await mutateSource({
      action: "create", text: "Picked on the old file", time: { startMs: 1_000, fileVersion: STORED_FILE },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.body.code).toBe("media_comment_time_changed");
  });

  it("rejects a frame time the asset cannot honor and a replay with a different time", async () => {
    const noRate = await mutateSource({
      action: "create", text: "Frame on unmeasured video", time: { startFrame: 10, fileVersion: STORED_FILE },
    });
    expect(noRate.statusCode).toBe(409);
    expect(noRate.body.code).toBe("media_comment_time_changed");

    const r2 = await mutateComment({ action: "create", text: "Image time", time: { startMs: 10, fileVersion: STORED_FILE } });
    expect(r2.statusCode).toBe(400);

    const asset = storedSourceAsset();
    await db.doc("mediaSourceAssets/video-1").set({
      ...asset,
      rendition: readyRendition(asset, [24000, 1001], 10),
    });
    const late = await mutateSource({
      action: "create", text: "After the end", time: { startFrame: 240, fileVersion: STORED_FILE },
    });
    expect(late.statusCode).toBe(400);

    const requestId = randomUUID();
    const first = await mutateSource({
      requestId, action: "create", text: "Same text", time: { startFrame: 24, fileVersion: STORED_FILE },
    });
    expect(first.statusCode, JSON.stringify(first.body)).toBe(200);
    const moved = await mutateSource({
      requestId, action: "create", text: "Same text", time: { startFrame: 25, fileVersion: STORED_FILE },
    });
    expect(moved.statusCode).toBe(409);
  });

  describe("threads, resolve, and mentions", () => {
    const staffOnly = (uid) => actor(uid, [{ role: "staff" }]);
    const onSource = (body, currentActor = staffOnly("staff-2")) => invoke(
      createCmsMutateMediaCommentHandler,
      { schemaVersion: 1, ref: SOURCE_REF, requestId: randomUUID(), ...body },
      currentActor,
    );
    const listSource = (currentActor = staffOnly("staff-2"), body = {}) => invoke(
      createCmsListMediaCommentsHandler,
      { schemaVersion: 1, ref: SOURCE_REF, ...body },
      currentActor,
    );
    const storedComment = async (id, ref = SOURCE_REF) =>
      (await contract.mediaComments(db, ref).doc(id).get()).data();
    const auditActions = async () => (await db.collection("admin_logs").get()).docs
      .map((document) => document.data());

    beforeEach(async () => {
      await Promise.all([
        db.doc("users/staff-3").set({ active: true, displayName: "Riley Staff", grants: [{ role: "staff" }] }),
        db.doc("users/gone-1").set({ active: false, displayName: "Gone Staff", grants: [{ role: "editor" }] }),
      ]);
    });

    it("adds one level of replies on the same item", async () => {
      const parent = await onSource({ action: "create", text: "Logo is cut off" });
      expect(parent.statusCode, JSON.stringify(parent.body)).toBe(200);
      const parentId = parent.body.comment.id;
      expect(parent.body.comment).toMatchObject({ parentId: null, resolvedAt: null, canResolve: true });

      const reply = await onSource({ action: "create", text: "Fixed in v2", parentId }, staffOnly("staff-3"));
      expect(reply.statusCode, JSON.stringify(reply.body)).toBe(200);
      expect(reply.body.comment).toMatchObject({ parentId, canResolve: false, canEdit: true });
      expect(reply.body.comment).not.toHaveProperty("time");
      expect((await storedComment(parentId)).replyCount).toBe(1);

      const toReply = await onSource({ action: "create", text: "Nested", parentId: reply.body.comment.id });
      expect(toReply.statusCode).toBe(400);
      expect(toReply.body.error).toMatch(/first comment in the thread/i);

      const missing = await onSource({ action: "create", text: "Gone", parentId: "e".repeat(64) });
      expect(missing.statusCode).toBe(404);

      // A parent on another item is not in this item's comments.
      const otherItem = await mutateComment({ action: "create", text: "On the image", parentId });
      expect(otherItem.statusCode).toBe(404);

      const timed = await onSource({
        action: "create", text: "Timed reply", parentId, time: { startMs: 1, fileVersion: STORED_FILE },
      });
      expect(timed.statusCode).toBe(400);

      const listed = await listSource();
      expect(listed.body.comments.map((comment) => [comment.text, comment.parentId])).toEqual([
        ["Logo is cut off", null],
        ["Fixed in v2", parentId],
      ]);
      expect(JSON.stringify(listed.body)).not.toContain("replyCount");
      expect(listed.body.comments.map((comment) => comment.hasReplies)).toEqual([true, false]);
      expect((await storedComment(parentId)).replyCount).toBe(1);
      const creates = (await auditActions()).filter((entry) => entry.action === "media_comment_create");
      expect(creates).toHaveLength(2);
      expect(creates.find((entry) => entry.target.commentId === reply.body.comment.id).after)
        .toMatchObject({ parentId, resolved: false });
    });

    it("keeps a first comment with replies and allows its delete after the replies go", async () => {
      const parent = await onSource({ action: "create", text: "Thread start" });
      const parentId = parent.body.comment.id;
      const reply = await onSource({ action: "create", text: "Reply", parentId }, staffOnly("staff-3"));
      const blocked = await onSource({ action: "delete", commentId: parentId, baseVersion: 1 });
      expect(blocked.statusCode).toBe(409);
      expect(blocked.body.code).toBe("media_comment_has_replies");
      expect(await storedComment(parentId)).toBeDefined();

      const removedReply = await onSource({
        action: "delete", commentId: reply.body.comment.id, baseVersion: 1,
      }, staffOnly("staff-3"));
      expect(removedReply.statusCode).toBe(200);
      expect((await storedComment(parentId)).replyCount).toBe(0);
      const removedParent = await onSource({ action: "delete", commentId: parentId, baseVersion: 1 });
      expect(removedParent.statusCode, JSON.stringify(removedParent.body)).toBe(200);
      expect((await auditActions()).map((entry) => entry.action).sort()).toEqual([
        "media_comment_create",
        "media_comment_create",
        "media_comment_delete",
        "media_comment_delete",
      ]);
    });

    it("lets the author, the uploader, and a media manager resolve and reopen", async () => {
      // staff-1 uploaded video-1; staff-2 writes the comment; staff-3 has neither role.
      const created = await onSource({ action: "create", text: "Check the levels" });
      const commentId = created.body.comment.id;
      expect((await listSource(staffOnly("staff-3"))).body.comments[0].canResolve).toBe(false);
      expect((await listSource(staffOnly("staff-1"))).body.comments[0].canResolve).toBe(true);
      expect((await listSource(actor("admin-1", [{ role: "super_admin" }]))).body.comments[0].canResolve)
        .toBe(true);

      const outsider = await onSource({ action: "resolve", commentId, baseVersion: 1 }, staffOnly("staff-3"));
      expect(outsider.statusCode).toBe(403);
      expect((await storedComment(commentId)).resolvedAt).toBeNull();

      const byUploader = await onSource({ action: "resolve", commentId, baseVersion: 1 }, staffOnly("staff-1"));
      expect(byUploader.statusCode, JSON.stringify(byUploader.body)).toBe(200);
      expect(byUploader.body.comment).toMatchObject({
        version: 2,
        resolvedBy: { uid: "staff-1", name: "Sam Staff" },
        canResolve: true,
      });
      expect(byUploader.body.comment.resolvedAt).toBeTypeOf("string");
      // Resolving does not mark the text as edited.
      expect(byUploader.body.comment.updatedAt).toBe(created.body.comment.updatedAt);

      const byAuthor = await onSource({ action: "reopen", commentId, baseVersion: 2 });
      expect(byAuthor.statusCode).toBe(200);
      expect(byAuthor.body.comment).toMatchObject({ version: 3, resolvedAt: null, resolvedBy: null });

      const byManager = await onSource(
        { action: "resolve", commentId, baseVersion: 3 },
        actor("admin-1", [{ role: "super_admin" }]),
      );
      expect(byManager.statusCode).toBe(200);
      expect(byManager.body.comment.resolvedBy).toEqual({ uid: "admin-1", name: "Alex Admin" });

      const audits = (await auditActions()).filter((entry) => entry.action !== "media_comment_create");
      expect(audits.map((entry) => entry.action).sort()).toEqual([
        "media_comment_reopen",
        "media_comment_resolve",
        "media_comment_resolve",
      ]);
      const reopen = audits.find((entry) => entry.action === "media_comment_reopen");
      expect(reopen.before).toMatchObject({ resolved: true, version: 2 });
      expect(reopen.after).toMatchObject({ resolved: false, version: 3 });
      expect(JSON.stringify(audits)).not.toContain("Check the levels");
    });

    it("replays a resolve request, checks versions, and refuses replies and repeats", async () => {
      const created = await onSource({ action: "create", text: "Fix the fade" });
      const commentId = created.body.comment.id;
      const requestId = randomUUID();
      const first = await onSource({ requestId, action: "resolve", commentId, baseVersion: 1 });
      const replay = await onSource({ requestId, action: "resolve", commentId, baseVersion: 1 });
      expect(first.statusCode).toBe(200);
      expect(replay.statusCode, JSON.stringify(replay.body)).toBe(200);
      expect(replay.body.comment).toEqual(first.body.comment);
      expect((await storedComment(commentId)).version).toBe(2);
      expect((await auditActions()).filter((entry) => entry.action === "media_comment_resolve"))
        .toHaveLength(1);

      const reused = await onSource({ requestId, action: "reopen", commentId, baseVersion: 2 });
      expect(reused.statusCode).toBe(409);
      expect(reused.body.error).toMatch(/already used/i);

      const stale = await onSource({ action: "reopen", commentId, baseVersion: 1 });
      expect(stale.statusCode).toBe(409);
      expect(stale.body.code).toBe("media_comment_conflict");
      const again = await onSource({ action: "resolve", commentId, baseVersion: 2 });
      expect(again.statusCode).toBe(409);

      const reply = await onSource({ action: "create", text: "Reply", parentId: commentId });
      expect(reply.statusCode).toBe(200);
      const resolveReply = await onSource({
        action: "resolve", commentId: reply.body.comment.id, baseVersion: 1,
      });
      expect(resolveReply.statusCode).toBe(400);
      expect(resolveReply.body.error).toMatch(/first comment in a thread/i);
    });

    it("stores mention IDs for active staff only and renders names at read time", async () => {
      const unknown = await onSource({ action: "create", text: "Hi @Ghost", mentions: ["staff-1", "ghost-1"] });
      expect(unknown.statusCode).toBe(400);
      expect(unknown.body.code).toBe("media_comment_mention_invalid");
      const inactive = await onSource({ action: "create", text: "Hi @Gone", mentions: ["gone-1"] });
      expect(inactive.statusCode).toBe(400);
      expect(inactive.body.code).toBe("media_comment_mention_invalid");
      expect((await db.collectionGroup("items").get()).docs.filter(
        (document) => document.ref.path.startsWith("mediaComments/"),
      )).toHaveLength(0);

      const created = await onSource({ action: "create", text: "@Sam Staff and @Riley Staff", mentions: ["staff-1", "staff-3"] });
      expect(created.statusCode, JSON.stringify(created.body)).toBe(200);
      expect((await storedComment(created.body.comment.id)).mentions).toEqual(["staff-1", "staff-3"]);
      expect(created.body.comment.mentions).toEqual([
        { uid: "staff-1", name: "Sam Staff" },
        { uid: "staff-3", name: "Riley Staff" },
      ]);

      // A later name change and a deactivation show on the next read; the stored IDs stay.
      await db.doc("users/staff-1").update({ displayName: "Sam Q. Staff" });
      await db.doc("users/staff-3").update({ active: false });
      const listed = await listSource(staffOnly("staff-1"));
      expect(listed.body.comments[0].mentions).toEqual([
        { uid: "staff-1", name: "Sam Q. Staff" },
        { uid: "staff-3", name: "Former staff member" },
      ]);

      // An edit cannot add someone who is not active staff.
      const badEdit = await onSource({
        action: "edit", commentId: created.body.comment.id, baseVersion: 1, text: "Edit", mentions: ["staff-1", "staff-3", "gone-1"],
      });
      expect(badEdit.statusCode).toBe(400);
      expect(badEdit.body.code).toBe("media_comment_mention_invalid");
      const keepMentions = await onSource({
        action: "edit", commentId: created.body.comment.id, baseVersion: 1, text: "Edited text",
      });
      expect(keepMentions.statusCode).toBe(200);
      expect((await storedComment(created.body.comment.id)).mentions).toEqual(["staff-1", "staff-3"]);
      const audit = (await auditActions()).find((entry) => entry.action === "media_comment_edit");
      expect(audit.after.mentions).toEqual(["staff-1", "staff-3"]);

      // An edit that keeps a stored mention of someone who left can still add active staff.
      const added = await onSource({
        action: "edit", commentId: created.body.comment.id, baseVersion: 2,
        text: "Edited text, @Pat Staff", mentions: ["staff-1", "staff-3", "staff-2"],
      });
      expect(added.statusCode, JSON.stringify(added.body)).toBe(200);
      expect((await storedComment(created.body.comment.id)).mentions).toEqual(["staff-1", "staff-3", "staff-2"]);
    });

    describe("file versions and assignment", () => {
      const listAssigned = (currentActor = staffOnly("staff-3"), body = {}, overrides) => invoke(
        createCmsListMediaCommentsHandler, { schemaVersion: 1, assigned: true, ...body }, currentActor, overrides,
      );
      const assign = (comment, assignee, currentActor, overrides = {}, requestId = randomUUID()) => invoke(
        createCmsMutateMediaCommentHandler,
        { schemaVersion: 1, ref: SOURCE_REF, requestId, action: "assign", commentId: comment.id,
          baseVersion: comment.version, assignee },
        currentActor ?? staffOnly("staff-2"),
        overrides,
      );
      const original = async () =>
        sourceMedia.sourceMediaApprovalVersions((await db.doc("mediaSourceAssets/video-1").get()).data()).original;

      beforeEach(async () => {
        await Promise.all([
          db.doc("system/staffAccessActivation").set({ schema: 1, state: "active", cleanScan: true }),
          db.doc("users/staff-3").set({ active: true, displayName: "Riley Staff", accessTier: "editor" }),
          db.doc("users/no-access").set({ active: true, displayName: "Nat Access" }),
        ]);
      });

      it("names the file a comment is about and marks it earlier after a replacement", async () => {
        const originalVersion = await original();
        const created = await onSource({ action: "create", text: "Fix the title", originalVersion });
        expect(created.statusCode, JSON.stringify(created.body)).toBe(200);
        expect(created.body.comment.file).toEqual({ name: "feedback.mp4", current: true, key: expect.any(String) });
        const parentId = created.body.comment.id;

        await db.doc("mediaSourceAssets/video-1").update({ objectVersionId: "version-2", originalName: "second.mp4" });
        // This person still had the first file open, so the reply belongs to the earlier file.
        const late = await onSource({ action: "create", text: "Agreed", parentId, originalVersion });
        expect(late.body.comment.file).toEqual({ name: null, current: false, key: created.body.comment.file.key });
        const fresh = await onSource({ action: "create", text: "Fixed", parentId, originalVersion: await original() });
        expect(fresh.body.comment.file).toEqual({ name: "second.mp4", current: true, key: expect.any(String) });
        expect(fresh.body.comment.file.key).not.toBe(created.body.comment.file.key);
        const unstated = await onSource({ action: "create", text: "No file stated" });
        expect(unstated.body.comment.file).toBeNull();

        const listed = await listSource();
        expect(listed.body.comments.map((comment) => comment.file)).toMatchObject([
          { name: "feedback.mp4", current: false }, { name: null, current: false },
          { name: "second.mp4", current: true }, null,
        ]);
        expect(JSON.stringify(listed.body)).not.toContain(originalVersion);
        const changed = await onSource({
          action: "edit", commentId: parentId, baseVersion: 1, text: "Edit", originalVersion,
        });
        expect(changed.statusCode).toBe(400);
      });

      it("names the file of an image comment", async () => {
        const hash = "b".repeat(64);
        await db.doc("media_assets/asset-1").update({ contentHash: "a".repeat(64),
          master: { contentHash: hash, key: `masters/bb/${hash}.jpg`, mimeType: "image/jpeg", retained: true,
            sizeBytes: 1024, width: 100, height: 100 } });
        const review = await invoke(createCmsGetMediaReviewHandler,
          { schemaVersion: 1, ref: ASSET_REF, approvalHistory: {} });
        const created = await mutateComment({
          action: "create", text: "Crop it", originalVersion: review.body.versions.original,
        });
        expect(created.body.comment.file).toMatchObject({ name: "feedback.png", current: true });
      });

      it("puts an assigned thread in the colleague's own list until it is resolved or handed on", async () => {
        const created = (await onSource({ action: "create", text: "Fix the title" })).body.comment;
        expect((await listAssigned()).body).toMatchObject({ assigned: [], nextCursor: null });

        const requestId = randomUUID();
        const first = await assign(created, "staff-3", undefined, {}, requestId);
        expect(first.statusCode, JSON.stringify(first.body)).toBe(200);
        expect(first.body.comment).toMatchObject({
          version: 2,
          assignee: { uid: "staff-3", name: "Riley Staff" },
          assignedBy: { uid: "staff-2", name: "Taylor Staff" },
        });
        // A repeated request changes nothing, and the same id with another person is refused.
        expect((await assign(created, "staff-3", undefined, {}, requestId)).body).toEqual(first.body);
        expect((await assign(created, "staff-1", undefined, {}, requestId)).statusCode).toBe(409);
        expect((await assign(created, "staff-3")).statusCode).toBe(409);
        expect((await auditActions()).filter((entry) => entry.action === "media_comment_assign")).toHaveLength(1);

        const mine = await listAssigned();
        expect(mine.statusCode, JSON.stringify(mine.body)).toBe(200);
        expect(mine.body.assigned).toHaveLength(1);
        expect(mine.body.assigned[0]).toMatchObject({
          ref: SOURCE_REF, itemKind: "video", itemThumbnail: null, comment: { id: created.id, text: "Fix the title", canResolve: true },
        });
        expect((await listAssigned(staffOnly("staff-2"))).body.assigned).toEqual([]);

        // The assignee can resolve it. Reopening returns it to the list.
        const thread = { commentId: created.id };
        const resolved = await onSource({ action: "resolve", ...thread, baseVersion: 2 }, staffOnly("staff-3"));
        expect(resolved.statusCode, JSON.stringify(resolved.body)).toBe(200);
        expect((await listAssigned()).body.assigned).toEqual([]);
        expect((await assign(resolved.body.comment, null)).statusCode).toBe(409);
        const reopened = await onSource({ action: "reopen", ...thread, baseVersion: 3 });
        expect((await listAssigned()).body.assigned).toHaveLength(1);
        const cleared = await assign(reopened.body.comment, null, staffOnly("staff-3"));
        expect(cleared.body.comment).toMatchObject({ assignee: null, assignedBy: null, assignedAt: null });
        expect((await listAssigned()).body.assigned).toEqual([]);
        // Without the assignment, staff-3 has no say over the thread.
        expect((await assign(cleared.body.comment, "staff-3", staffOnly("staff-3"))).statusCode).toBe(403);
      });

      describe("media alerts", () => {
        const alertsOf = async (uid) => (await db.collection(`mediaAlerts/${uid}/alerts`).get()).docs
          .map((document) => ({ id: document.id, ...document.data() }));
        const kindsOf = async (uid) => (await alertsOf(uid)).map(({ kind }) => kind).sort();
        const listAlerts = (uid, overrides) => invoke(
          createCmsListMediaCommentsHandler, { schemaVersion: 1, alerts: true }, staffOnly(uid), overrides,
        );
        const clear = (uid, clearAlerts) => invoke(
          createCmsMutateMediaCommentHandler, { schemaVersion: 1, clearAlerts }, staffOnly(uid),
        );
        const create = async (uid, body) =>
          (await onSource({ action: "create", text: "Check this", ...body }, staffOnly(uid))).body.comment;
        const change = (uid, comment, body, requestId = randomUUID()) =>
          onSource({ commentId: comment.id, baseVersion: comment.version, requestId, ...body }, staffOnly(uid));

        it("alerts each person once for one change, and never the person who made it", async () => {
          const first = await create("staff-2", { mentions: ["staff-2", "staff-3"] });
          expect(await kindsOf("staff-2")).toEqual([]);
          expect(await kindsOf("staff-3")).toEqual(["mention"]);
          // staff-2 wrote the thread and is mentioned in the reply: one alert, for the mention.
          const requestId = randomUUID();
          const reply = { action: "create", text: "Done", parentId: first.id, mentions: ["staff-2"], requestId };
          await onSource(reply, staffOnly("staff-3"));
          await onSource(reply, staffOnly("staff-3"));
          expect(await kindsOf("staff-2")).toEqual(["mention"]);
          // The author answers. staff-3 replied before, so the answer reaches them.
          await create("staff-2", { parentId: first.id });
          expect(await kindsOf("staff-3")).toEqual(["mention", "reply"]);
          expect(await kindsOf("staff-2")).toEqual(["mention"]);
        });

        it("alerts for an assignment and for a thread that is resolved or reopened", async () => {
          const first = await create("staff-2", {});
          const requestId = randomUUID();
          const assigned = (await assign(first, "staff-3", undefined, {}, requestId)).body.comment;
          await assign(first, "staff-3", undefined, {}, requestId);
          expect(await kindsOf("staff-3")).toEqual(["assignment"]);
          const resolved = (await change("staff-3", assigned, { action: "resolve" })).body.comment;
          expect(await kindsOf("staff-2")).toEqual(["resolved"]);
          await change("staff-2", resolved, { action: "reopen" });
          expect(await kindsOf("staff-3")).toEqual(["assignment", "reopened"]);
          expect(await kindsOf("staff-2")).toEqual(["resolved"]);
        });

        it("alerts only the people an edit adds, and writes no alert for a refused change", async () => {
          const first = await create("staff-2", { mentions: ["staff-3"] });
          const edited = await change("staff-2", first, { action: "edit", text: "New", mentions: ["staff-3", "staff-1"] });
          expect(edited.statusCode).toBe(200);
          expect(await kindsOf("staff-3")).toEqual(["mention"]);
          expect(await kindsOf("staff-1")).toEqual(["mention"]);
          expect((await change("staff-2", first, { action: "resolve" })).statusCode).toBe(409);
          expect(await kindsOf("staff-1")).toEqual(["mention"]);
        });

        it("lists the reader's own alerts newest first and clears only theirs", async () => {
          const first = await create("staff-2", { mentions: ["staff-3", "staff-1"] });
          await assign(first, "staff-3");
          const { alerts, more } = (await listAlerts("staff-3")).body;
          expect(more).toBe(false);
          expect(alerts).toMatchObject([
            { kind: "assignment", ref: SOURCE_REF, itemKind: "video", itemThumbnail: null, commentId: first.id, text: "Check this",
              by: { uid: "staff-2", name: "Taylor Staff" } },
            { kind: "mention" },
          ]);
          expect((await clear("staff-3", [alerts[0].id])).statusCode).toBe(200);
          expect((await clear("staff-3", [alerts[0].id])).statusCode).toBe(200);
          expect((await listAlerts("staff-3")).body.alerts.map(({ kind }) => kind)).toEqual(["mention"]);
          // The mention of both people is one change, so its alerts share an ID. staff-1 keeps theirs.
          expect((await clear("staff-3", [alerts[1].id])).statusCode).toBe(200);
          expect((await listAlerts("staff-3")).body.alerts).toEqual([]);
          expect(await kindsOf("staff-1")).toEqual(["mention"]);
          expect((await clear("staff-3", [])).statusCode).toBe(400);
          expect((await clear("staff-3", ["../users"])).statusCode).toBe(400);
        });

        it("leaves out a deleted comment and a file the reader can no longer open", async () => {
          const first = await create("staff-2", { mentions: ["staff-3"] });
          const refused = Object.assign(new Error("No access"), { name: "MediaSourceAccessError", status: 403 });
          const closed = await listAlerts("staff-3", { authorizeFn: vi.fn(async () => { throw refused; }) });
          expect(closed.body).toEqual({ success: true, alerts: [], more: false });
          await change("staff-2", first, { action: "delete" });
          expect((await listAlerts("staff-3")).body.alerts).toEqual([]);
        });

        it("reads past a full page of alerts the reader cannot open", async () => {
          const first = await create("staff-2", { mentions: ["staff-3"] });
          const [{ id: alertId, ...stored }] = await alertsOf("staff-3");
          const batch = db.batch();
          for (let index = 0; index < 300; index++) {
            batch.set(db.doc(`mediaAlerts/staff-3/alerts/gone-${index}`), {
              ...stored, commentId: "f".repeat(64),
              createdAt: admin.firestore.Timestamp.fromDate(new Date(Date.UTC(2026, 10, 1, 0, 0, index))),
            });
          }
          await batch.commit();
          expect((await listAlerts("staff-3")).body).toMatchObject({ alerts: [{ id: alertId, commentId: first.id }], more: false });
          // The alerts that lead nowhere are gone, so they are not read again.
          expect(await alertsOf("staff-3")).toHaveLength(1);
        });

        describe("a shared collection", () => {
          const sharedWith = (sharing) => db.doc("mediaCollections/pinelands").set({
            schemaVersion: 1, scope: "private", lifecycle: "active", ownerUid: "staff-2", createdBy: "staff-2",
            updatedBy: "staff-2", name: "Pinelands fire", description: "", version: 1, membershipVersion: 1, itemCount: 0,
            coverRef: null, sharing, createdAt: admin.firestore.Timestamp.now(), updatedAt: admin.firestore.Timestamp.now(),
          });
          const tell = (uid, eventId = "e".repeat(64)) => db.runTransaction(async (transaction) =>
            alertStore.writeCollectionSharedAlert({ firestore: db, transaction, uid, eventId, actorUid: "staff-2",
              collectionId: "pinelands", timestamp: admin.firestore.Timestamp.now() }));

          it("alerts the person once, and only while the grant stands", async () => {
            await sharedWith([{ uid: "staff-3", permission: "view" }]);
            await tell("staff-3");
            await tell("staff-3");
            await tell("staff-2");
            expect(await alertsOf("staff-2")).toEqual([]);
            const reader = actor("staff-3", [{ role: "editor" }]);
            const read = () => invoke(createCmsListMediaCommentsHandler, { schemaVersion: 1, alerts: true }, reader);
            const listed = await read();
            expect(listed.body.alerts, JSON.stringify(listed.body)).toEqual([{
              id: "e".repeat(64), kind: "collection_shared", collectionId: "pinelands", itemName: "Pinelands fire",
              by: { uid: "staff-2", name: "Taylor Staff" }, createdAt: expect.any(String),
            }]);
            await db.doc("mediaCollections/pinelands").update({ lifecycle: "archived" });
            expect((await read()).body.alerts).toHaveLength(1);
            await sharedWith([]);
            expect((await read()).body.alerts).toEqual([]);
          });
        });

        describe("a video's new file or viewing copy", () => {
          const record = { sourceId: "video-library", sessionId: "session-1", actor: { uid: "staff-3" }, scope: "viewing_copy" };
          const tell = (fields = {}, assetId = "video-1") => db.runTransaction(async (transaction) =>
            alertStore.writeVideoVersionAlert({ firestore: db, transaction, assetId, record, outcome: "failed",
              errorCode: "original_archived", ...fields }));

          it("lists one alert for one request beside a comment alert, and drops it with the video", async () => {
            await create("staff-2", { mentions: ["staff-3"] });
            await tell();
            await tell();
            const { alerts } = (await listAlerts("staff-3")).body;
            expect(alerts).toHaveLength(2);
            expect(alerts[0]).toEqual({
              id: expect.stringMatching(/^[a-f0-9]{64}$/), kind: "video_version",
              ref: { backend: "s3", sourceId: "video-library", id: "video-1" }, itemName: "Feedback video", itemKind: "video",
              itemThumbnail: null, outcome: "failed", scope: "viewing_copy", restores: false, errorCode: "original_archived",
              by: { uid: "staff-3", name: "Riley Staff" }, createdAt: expect.any(String),
            });
            expect(alerts[1].kind).toBe("mention");
            await db.doc("mediaSourceAssets/video-1").delete();
            expect((await listAlerts("staff-3")).body.alerts).toEqual([]);
          });

          it("sends no email, also to a person who turned alert email on", async () => {
            await db.doc("users/staff-3").update({ email: "riley@example.org", "preferences.mediaAlerts.email": true });
            await tell();
            const [alert] = await alertsOf("staff-3");
            expect(await mediaAlerts.emailMediaAlert({ uid: "staff-3", alertId: alert.id, kind: alert.kind }, { firestore: db }))
              .toEqual({ state: "not_wanted" });
            expect((await db.collection("staffAccessEmailOutbox").get()).empty).toBe(true);
          });
        });

        describe("email", () => {
          const sendEmail = vi.fn(async () => ({ provider: "test", delivered: true }));
          const send = async (overrides = {}) => {
            const [alert] = await alertsOf("staff-3");
            return mediaAlerts.emailMediaAlert({ uid: "staff-3", alertId: alert.id }, {
              firestore: db, sendEmail, adminOrigin: "https://admin.example.org",
              registryFn: () => registry, authorizeFn: async () => true, ...overrides,
            });
          };
          const setEmail = async (alertEmail) => expect((await invoke(createCmsMutateMediaCommentHandler,
            { schemaVersion: 1, alertEmail }, staffOnly("staff-3"))).statusCode).toBe(200);

          beforeEach(async () => {
            sendEmail.mockClear();
            await db.doc("users/staff-3").update({ email: "riley@example.org" });
            await create("staff-2", { mentions: ["staff-3"], text: "Private words" });
          });

          it("sends nothing until the person turns email on", async () => {
            expect(await send()).toEqual({ state: "not_wanted" });
            await setEmail(false);
            expect(await send()).toEqual({ state: "not_wanted" });
            expect(sendEmail).not.toHaveBeenCalled();
            expect((await db.collection("staffAccessEmailOutbox").get()).empty).toBe(true);
          });

          it("sends one message for one alert, with no comment text", async () => {
            await setEmail(true);
            expect(await send()).toEqual({ state: "sent" });
            expect(await send()).toEqual({ state: "skipped" });
            expect(sendEmail).toHaveBeenCalledTimes(1);
            const [message] = sendEmail.mock.calls[0];
            expect(message).toMatchObject({
              to: "riley@example.org", subject: "Taylor Staff mentioned you in a comment: Feedback video" });
            expect(message.text).toContain("https://admin.example.org/media/videos/video-library?asset=video-1&comment=");
            expect(message.text).toContain("https://admin.example.org/account/settings");
            expect(message.text + message.html).not.toContain("Private words");
          });

          it("sends nothing about a file the person cannot open, or to an inactive account", async () => {
            await setEmail(true);
            const refused = Object.assign(new Error("No access"), { name: "MediaSourceAccessError", status: 403 });
            expect(await send({ authorizeFn: async () => { throw refused; } })).toEqual({ state: "failed" });
            await db.doc("users/staff-3").update({ active: false });
            expect(await send()).toEqual({ state: "not_wanted" });
            expect(sendEmail).not.toHaveBeenCalled();
          });

          it("keeps a message for the next retry when the choice cannot be read", async () => {
            await setEmail(true);
            const [alert] = await alertsOf("staff-3");
            const id = `staff-3--${alert.id}--media_alert`;
            await db.runTransaction(async (transaction) => staffEmail.queueStaffAccessEmail(transaction, db, {
              uid: "staff-3", deliveryId: alert.id, eventType: "media_alert", to: "riley@example.org",
            }, new Date()));
            const failing = {
              runTransaction: db.runTransaction.bind(db),
              collection: db.collection.bind(db),
              getAll: async () => { throw new Error("unavailable"); },
            };
            await expect(staffEmail.deliverStaffAccessEmail(id, { firestore: failing, sendEmail })).rejects.toThrow("unavailable");
            expect((await db.doc(`staffAccessEmailOutbox/${id}`).get()).data()).toMatchObject({ state: "pending", attemptCount: 0 });
            expect(await staffEmail.deliverStaffAccessEmail(id, {
              firestore: db, sendEmail, registryFn: () => registry, authorizeFn: async () => true })).toEqual({ state: "sent" });
          });

          it("puts the alert of a named account in the next staff notice", async () => {
            vi.stubEnv("CMS_STAFF_EMAIL_ACCOUNTS", "staff-3");
            try {
              // A mention is part of the default choice.
              const [alert] = await alertsOf("staff-3");
              expect(await mediaAlerts.emailMediaAlert({ uid: "staff-3", alertId: alert.id, kind: alert.kind }, { firestore: db })).toEqual({ state: "waiting" });
              expect(sendEmail).not.toHaveBeenCalled();
              const run = (hour) => staffNotices.sendStaffNotices({
                firestore: db, now: () => new Date(`2026-12-23T${hour}:00:00.000Z`), sendEmail,
                adminOrigin: "https://admin.example.org", registryFn: () => registry, authorizeFn: async () => true });
              expect(await run("08")).toEqual({ "staff-3": { state: "nothing" } });
              expect(await run("12")).toEqual({ "staff-3": { state: "sent", notices: 1 } });
              expect(await run("13")).toEqual({ "staff-3": { state: "nothing" } });
              const [message] = sendEmail.mock.calls[0];
              expect(message.subject).toBe("Taylor Staff mentioned you in a comment: Feedback video");
              expect(message.text).toContain("https://admin.example.org/media/videos/video-library?asset=video-1&comment=");
              expect(message.text + message.html).not.toContain("Private words");
            } finally {
              vi.unstubAllEnvs();
            }
          });

          it("leaves out of a held email what was solved before it went", async () => {
            vi.stubEnv("CMS_STAFF_EMAIL_ACCOUNTS", "staff-3");
            try {
              const resolve = (comment) => change("staff-2", comment, { action: "resolve" });
              // The mention that beforeEach made stays open. A mention in a thread that was over before waits too.
              const over = (await create("staff-2", { text: "Over" }));
              await resolve(over);
              await create("staff-2", { text: "One more thing", parentId: over.id, mentions: ["staff-3"] });
              // Solved: a mention, a mention in a reply, and assignments that ended, moved or were taken back.
              await resolve(await create("staff-2", { text: "Mention", mentions: ["staff-3"] }));
              const thread = await create("staff-2", { text: "Thread" });
              await create("staff-2", { text: "Reply", parentId: thread.id, mentions: ["staff-3"] });
              await resolve({ ...thread, version: (await storedComment(thread.id)).version });
              const assigned = async (text) => (await assign(await create("staff-2", { text }), "staff-3")).body.comment;
              await resolve(await assigned("Ended"));
              await db.doc("users/staff-1").update({ accessTier: "editor" });
              expect((await assign(await assigned("Moved"), "staff-1")).statusCode).toBe(200);
              expect((await assign(await assigned("Taken back"), null)).statusCode).toBe(200);
              await assigned("Still open");
              const alerts = await alertsOf("staff-3");
              expect(alerts.map(({ kind }) => kind).sort()).toEqual([
                ...Array(4).fill("assignment"), ...Array(4).fill("mention"), "resolved"]);
              for (const { id, kind } of alerts)
                await mediaAlerts.emailMediaAlert({ uid: "staff-3", alertId: id, kind }, { firestore: db });
              expect(await staffNotices.sendStaffNotices({
                firestore: db, now: () => new Date("2026-12-23T12:00:00.000Z"), sendEmail,
                adminOrigin: "https://admin.example.org", registryFn: () => registry, authorizeFn: async () => true,
              })).toEqual({ "staff-3": { state: "sent", notices: 3 } });
              const { text } = sendEmail.mock.calls[0][0];
              expect(text.match(/assigned you a comment: /g)).toHaveLength(1);
              expect(text.match(/mentioned you in a comment: /g)).toHaveLength(2);
            } finally {
              vi.unstubAllEnvs();
            }
          });

          it.each([
            ["turns email off", () => setEmail(false), async () => true],
            ["loses access to the file", async () => {}, async () => {
              throw Object.assign(new Error("No access"), { name: "MediaSourceAccessError", status: 403 });
            }],
            ["clears the alert", async () => clear("staff-3", (await alertsOf("staff-3")).map(({ id }) => id)), async () => true],
          ])("does not retry a message after the person %s", async (_change, change, authorizeFn) => {
            await setEmail(true);
            const provider = {
              sendEmail: undefined, accountId: "account-id", apiToken: "synthetic-token",
              from: "sender@example.org", replyTo: "help@example.org",
              fetchFn: async () => new Response("{}", { status: 503 }),
            };
            // The real sender: outside production it sends only to a listed address.
            vi.stubEnv("CMS_STAFF_EMAIL_ONLY_TO_SHA256", createHash("sha256").update("riley@example.org").digest("hex"));
            try {
              expect(await send(provider)).toEqual({ state: "pending" });
            } finally {
              vi.unstubAllEnvs();
            }
            await change();
            const later = () => new Date(Date.now() + 60 * 60 * 1000);
            expect(await staffEmail.retryPendingStaffAccessEmails({
              firestore: db, now: later, sendEmail, registryFn: () => registry, authorizeFn }))
              .toEqual([{ state: "failed" }]);
            expect(sendEmail).not.toHaveBeenCalled();
          });
        });
      });

      it("keeps one assignment when two people assign at the same time", async () => {
        const created = (await onSource({ action: "create", text: "Fix the title" })).body.comment;
        await db.doc("users/staff-1").update({ accessTier: "editor" });
        const results = await Promise.all([assign(created, "staff-3"), assign(created, "staff-1")]);
        expect(results.map((result) => result.statusCode).sort()).toEqual([200, 409]);
        expect((await storedComment(created.id)).version).toBe(2);
      });

      it("refuses an assignee who is not active staff or cannot open the file, and a reply", async () => {
        const created = (await onSource({ action: "create", text: "Fix the title" })).body.comment;
        for (const [uid, message] of [["ghost-1", /not active staff/], ["gone-1", /not active staff/]]) {
          const refused = await assign(created, uid);
          expect(refused.statusCode).toBe(400);
          expect(refused.body).toMatchObject({ code: "media_comment_assignee_invalid" });
          expect(refused.body.error).toMatch(message);
        }
        const closed = await assign(created, "no-access", undefined, { authorizeFn: async ({ actor: person }) => {
          if (person.uid === "no-access") throw new mediaSources.MediaSourceAccessError(403, "Denied");
        } });
        expect(closed.body.error).toMatch(/cannot open this file/);
        const image = (await mutateComment({ action: "create", text: "Crop it" })).body.comment;
        const onImage = await mutateComment({
          action: "assign", commentId: image.id, baseVersion: 1, assignee: "no-access",
        });
        expect(onImage.body.error).toMatch(/cannot open this file/);

        const reply = await onSource({ action: "create", text: "Reply", parentId: created.id });
        expect((await assign(reply.body.comment, "staff-3")).statusCode).toBe(400);
        expect((await onSource({ action: "create", text: "New", assignee: "staff-3" })).statusCode).toBe(400);
        expect((await auditActions()).filter((entry) => entry.action === "media_comment_assign")).toEqual([]);
      });

      it("pages the assigned list and leaves out items the reader can no longer open", async () => {
        const seed = db.batch();
        for (let index = 1; index <= 70; index++) {
          // The newest 35 are on an image that no longer exists.
          const ref = index > 35 ? { backend: "r2", id: "missing-1" } : SOURCE_REF;
          const at = admin.firestore.Timestamp.fromMillis(1_800_000_000_000 + index);
          seed.set(contract.mediaComments(db, ref).doc(index.toString(16).padStart(64, "0")), {
            schemaVersion: 1, ref, canonicalRef: index > 35 ? "r2:missing-1" : "s3:video-library:video-1",
            authorUid: "staff-2", authorName: "Taylor Staff", text: `Comment ${index}`, version: 1,
            createFingerprint: "c".repeat(64), createdAt: at, updatedAt: at, parentId: null, mentions: [],
            resolvedAt: null, resolvedBy: null, replyCount: 0,
            assigneeUid: "staff-3", assignedBy: "staff-2", assignedAt: at,
          });
        }
        await seed.commit();
        const texts = [];
        let cursor;
        do {
          const page = await listAssigned(undefined, cursor ? { cursor } : {});
          expect(page.statusCode, JSON.stringify(page.body)).toBe(200);
          expect(page.body.assigned.length).toBeGreaterThan(0);
          texts.push(...page.body.assigned.map((row) => row.comment.text));
          cursor = page.body.nextCursor;
        } while (cursor);
        expect(texts).toEqual(Array.from({ length: 35 }, (_, index) => `Comment ${35 - index}`));

        const denied = { authorizeFn: async () => { throw new mediaSources.MediaSourceAccessError(403, "Denied"); } };
        expect((await listAssigned(undefined, {}, denied)).body).toMatchObject({ assigned: [], nextCursor: null });
        expect((await listAssigned(actor("staff-3", [], false))).statusCode).toBe(403);
        for (const body of [{ assigned: false }, { cursor: "bad" }, { ref: SOURCE_REF }]) {
          expect((await listAssigned(undefined, body)).statusCode).toBe(400);
        }
      });
    });

    it("returns the fields the open, resolved, mine, and mentions-me filters use", async () => {
      const mine = await onSource({ action: "create", text: "Mine", mentions: ["staff-3"] });
      const theirs = await onSource({ action: "create", text: "Theirs" }, staffOnly("staff-3"));
      await onSource({ action: "resolve", commentId: theirs.body.comment.id, baseVersion: 1 }, staffOnly("staff-3"));
      const forStaff3 = (await listSource(staffOnly("staff-3"))).body.comments;
      expect(forStaff3.map((comment) => ({
        text: comment.text,
        mine: comment.canEdit,
        mentionsYou: comment.mentionsYou,
        resolved: comment.resolvedAt !== null,
      }))).toEqual([
        { text: "Mine", mine: false, mentionsYou: true, resolved: false },
        { text: "Theirs", mine: true, mentionsYou: false, resolved: true },
      ]);
      expect(mine.body.comment.mentionsYou).toBe(false);
    });

    it("lists active named staff for mentions only to readers of the item", async () => {
      await db.doc("users/no-name").set({ active: true, grants: [{ role: "staff" }] });
      const listed = await listSource(staffOnly("staff-2"), { staff: true });
      expect(listed.statusCode, JSON.stringify(listed.body)).toBe(200);
      expect(listed.body).toEqual({
        success: true,
        staff: [
          { uid: "admin-1", name: "Alex Admin" },
          { uid: "staff-3", name: "Riley Staff" },
          { uid: "staff-1", name: "Sam Staff" },
          { uid: "staff-2", name: "Taylor Staff" },
        ],
      });
      const scoped = await listComments(
        { staff: true },
        actor("staff-1", [{ role: "editor", sections: [], registeredMediaSections: [] }]),
      );
      expect(scoped.statusCode).toBe(404);
      expect(scoped.body).not.toHaveProperty("staff");
    });
  });
});
