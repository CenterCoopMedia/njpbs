import { isolatedFirestore, clearEmulatorFirestore } from "../helpers/emulator-firestore.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import uploads from "../../functions/source-media-uploads.js";
import uploadContract from "../../functions/lib/source-media-upload-contract.js";
import versions from "../../functions/lib/source-video-replacement.js";
import cleanup from "../../functions/lib/source-video-replacement-cleanup.js";
import retired from "../../functions/lib/retired-video-copies.js";
import writtenAddresses from "../../functions/lib/written-video-addresses.js";
import notifications from "../../functions/lib/staff-access-notification.js";
import runtime from "../../functions/source-video-replacement.js";
import viewingCopies from "../../functions/lib/video-viewing-copy.js";
import sourceMedia from "../../functions/source-media.js";
import s3MediaSource from "../../functions/lib/s3-media-source.js";
import previews from "../../functions/video-previews.js";
import previewJob from "../../functions/lib/video-preview-job.js";
import previewProcessor from "../../functions/lib/video-preview-processor.js";
import renditions from "../../functions/lib/source-media-rendition.js";
import sourceContract from "../../functions/lib/source-media-contract.js";
import snapshots from "../../functions/lib/publish-snapshot.js";
import publicVideo from "../../functions/lib/public-video.js";
import withdrawals from "../../functions/lib/public-video-withdrawal.js";
import publication from "../../functions/lib/source-video-replacement-publication.js";
import clips from "../../functions/video-clips.js";
import transcriptJobs from "../../functions/lib/video-transcript-job.js";
import transcriptHandlers from "../../functions/video-transcripts.js";
import transcriptProcessor from "../../functions/lib/video-transcript-processor.js";
import transcriptWorker from "../../functions/lib/video-transcript-worker.js";
import paidFallback from "../../functions/lib/video-transcript-paid-fallback.js";
import transcriptContract from "../../functions/lib/video-transcript-contract.js";
import clipTranscripts from "../../functions/lib/clip-transcript-export.js";
import clipContract from "../../functions/lib/video-clip-contract.js";
import { S3Client } from "@aws-sdk/client-s3";
import { Readable } from "node:stream";
import { importSourcePage } from "../../scripts/import-s3-source-media.mjs";

const db = isolatedFirestore("source-video-replacement.test.js");
// The actual H.264/AAC fixture used by the transcript worker, uploaded through the
// public multipart contract. Only external storage/workflow responses are supplied.
const video = readFileSync(new URL("../../infrastructure/boardwalk-transcription-worker/fixtures/alignment-english-h264-aac.mp4", import.meta.url));
const checksum = createHash("sha256").update(video).digest("base64");
const composite = `${createHash("sha256").update(Buffer.from(checksum, "base64")).digest("base64")}-1`;
const source = { id: "video-library", access: "active_staff", prefix: "shared/", writable: true, bucket: "fixture-originals", expectedBucketOwner: "123456789012" };
const actor = { uid: "replacement-editor", email: "editor@example.test", displayName: "Editor", authTime: 1_700_000_000, principal: { id: "replacement-editor", grants: [{ role: "admin" }] } };
const startTime = Date.parse("2026-11-03T14:20:00Z");
let clock, assetId, objects, calls, completeHook;
const assetRef = () => db.doc(`mediaSourceAssets/${assetId}`);
const replacementRef = () => db.doc(`mediaSourceReplacements/${assetId}`);

function fixture(overrides = {}) {
  const asset = { id: assetId, sourceId: source.id, lifecycle: "active", kind: "video", name: "County meeting",
    originalName: "original.mp4", nameSort: "county meeting", updatedAtSort: new Date(clock).toISOString(),
    description: "Keep this description", credit: "NJ PBS", license: "Station owned", tags: ["county"],
    mimeType: "video/mp4", sizeBytes: video.length, checksumSha256: composite, version: 1, preview: "browser", rightsStatus: "complete",
    objectKey: `shared/objects/${assetId}.mp4`, objectVersionId: "original-v1", createdAt: new Date(clock).toISOString(),
    updatedAt: new Date(clock).toISOString(), createdBy: actor.uid, ...overrides };
  const job = previewJob.pendingPreview(asset, clock), prefix = `outputs/${job.id}/${job.attemptId}/`;
  asset.rendition = previewJob.renditionState(job, "ready", {
    web: { objectKey: `${prefix}preview.mp4`, objectVersionId: "web-v1", sizeBytes: video.length, mimeType: "video/mp4", durationSeconds: 2 },
    poster: { objectKey: `${prefix}preview-poster.0000000.jpg`, objectVersionId: "poster-v1", sizeBytes: 4, mimeType: "image/jpeg" },
  });
  return asset;
}
function remember(asset) {
  for (const key of [asset.objectKey, asset.rendition.web.objectKey, asset.rendition.poster.objectKey]) objects.set(key, video);
}
const uploader = {
  async start(_source, session) { calls.push(["start", session.id]); return { uploadId: randomUUID() }; },
  async cancel() {},
  async signParts() { return []; },
  async listParts() { return [{ partNumber: 1, sizeBytes: video.length, checksumSha256: checksum, etag: "fixture-etag" }]; },
  async complete(_source, session) { objects.set(session.objectKey, video); await completeHook?.(session); return { VersionId: session.id }; },
  async head(_source, session) { return { VersionId: session.id, ContentLength: video.length, ChecksumSHA256: composite,
    Metadata: { "boardwalk-session": session.id, "boardwalk-asset": session.assetId } }; },
};
async function call(action, body, currentActor = actor, runtimeCleanup = false, cleanupDeps = {}) {
  const [parse, run, operation] = {
    start: [uploadContract.parseStartUploadRequest, uploads.startUpload, "upload"],
    sign: [uploadContract.parseSignUploadPartsRequest, uploads.signUploadParts, "upload"],
    cancel: [value => uploadContract.parseSessionRequest(value, { requiresVersion: true }), uploads.cancelUpload, "upload"],
    resume: [value => uploadContract.parseSessionRequest(value), uploads.resumeUpload, "upload"],
    complete: [value => uploadContract.parseSessionRequest(value, { requiresVersion: true }), uploads.completeUpload, "upload"],
    rollback: [value => runtime.parseReplacementRequest(value, true), async ({ firestore, actor, source, request }) => ({ asset: await versions.requestVideoRollback({ firestore, actor, source, ...request, now: clock, sessionId: randomUUID() }) }), "metadata"],
    choose: [runtime.parseReplacementChoice, async ({ firestore, actor, source, request }) => ({ asset: await versions.chooseReplacement({ firestore, actor, source, ...request, now: clock }) }), "metadata"],
  }[action];
  const handler = uploads.makeHandler({ maxBytes: 96 * 1024, parse, run, operation }, {
    firestore: db, registryFn: () => new Map([[source.id, source]]), requirePrincipalFn: async () => currentActor,
    verifyAppCheckFn: async () => ({}), uploader, nowFn: () => new Date(clock).toISOString(), log: { error() {}, warn() {}, info() {} },
    ...(!runtimeCleanup ? { replacementEnabledFn: () => ({ enabled: true }) } : {}),
    ...cleanupDeps,
  });
  const res = { statusCode: 200, headersSent: false, set() {}, status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; this.headersSent = true; return this; } };
  await handler({ method: "POST", body, rawBody: Buffer.from(JSON.stringify(body)), headers: { "content-type": "application/json" } }, res);
  return res;
}
async function start(overrides = {}, currentActor = actor) {
  const current = (await assetRef().get()).data();
  return call("start", { sourceId: source.id, requestId: randomUUID(), originalName: "corrected.mp4", mimeType: "video/mp4",
    sizeBytes: video.length, lastModified: 1234, replacement: { assetId, expectedVersion: current.version, confirmed: true }, ...overrides }, currentActor);
}
async function upload() {
  const started = await start();
  expect(started.statusCode, JSON.stringify(started.body)).toBe(200);
  const { sessionId } = started.body.upload;
  const signed = await call("sign", { sourceId: source.id, sessionId, version: 1, parts: [{ partNumber: 1, sizeBytes: video.length, checksumSha256: checksum }] });
  expect(signed.statusCode, JSON.stringify(signed.body)).toBe(200);
  const completed = await call("complete", { sourceId: source.id, sessionId, version: signed.body.version });
  expect(completed.statusCode, JSON.stringify(completed.body)).toBe(200);
  return sessionId;
}
async function processPreview(status = "SUCCEEDED") {
  const processor = previewProcessor.createVideoPreviewProcessor({ source, workflowArn: "arn:aws:states:us-east-2:123456789012:stateMachine:fixture" }, {
    s3: { async send() { const row = (await replacementRef().get()).data(); return { VersionId: row.candidate.objectVersionId, ContentLength: video.length }; } },
    client: { async send(command) {
      if (command.constructor.name === "StartExecutionCommand") return {};
      const row = (await replacementRef().get()).data();
      const job = (await db.doc(`mediaSourcePreviewJobs/${row.jobId}`).get()).data();
      const prefix = `outputs/${job.id}/${job.attemptId}/`;
      const output = { id: job.id, attemptId: job.attemptId,
        web: { objectKey: `${prefix}preview.mp4`, objectVersionId: `${job.id}-web`, sizeBytes: video.length, mimeType: "video/mp4", durationSeconds: 2 },
        poster: { objectKey: `${prefix}preview-poster.0000000.jpg`, objectVersionId: `${job.id}-poster`, sizeBytes: 4, mimeType: "image/jpeg" } };
      return { status, output: JSON.stringify(output) };
    } },
  });
  for (let i = 0; i < 2; i++) await previews.processPreviewTick({ firestore: db, config: { source }, processor, now: () => clock });
}
async function promote(prepareCopy = async () => null) {
  await runtime.processReplacement({ firestore: db, ref: replacementRef(), source, now: clock, prepareCopy,
    requestTranscript: async ({ record }) => { calls.push(["transcript", record.assetId]); }, transcriptConfig: () => ({}) });
  const current = (await assetRef().get()).data(); remember(current); return current;
}
async function choose(action, currentActor = actor, overrides = {}) {
  const { sessionId } = (await replacementRef().get()).data();
  return call("choose", { sourceId: source.id, assetId, replacementId: sessionId, action, ...overrides }, currentActor);
}
/** The new file of a public video waits until staff watch it and choose it. */
async function chooseNewFile(prepareCopy) {
  await promote(prepareCopy);
  expect((await replacementRef().get()).data().state).toBe("review");
  const response = await choose("use");
  expect(response.statusCode, JSON.stringify(response.body)).toBe(200);
}
async function promoteChosen(prepareCopy) { await chooseNewFile(prepareCopy); return promote(prepareCopy); }
async function replace() { const sessionId = await upload(); await processPreview(); return { sessionId, current: await promote() }; }

// Exercise the real copy and withdrawal owners through actual SDK HTTP boundaries.
function publicCopyProviders() {
  const publicObjects = new Map();
  let firstPut;
  const origin = "https://media.njpbs.org";
  vi.stubEnv("CMS_MEDIA_PUBLIC_ORIGIN", origin);
  const urls = (asset, generation = 0) => {
    const keys = publicVideo.publicVideoKeys(assetId, asset.rendition.web, asset.rendition.poster, generation);
    return { url: `${origin}/${keys.video}`, posterUrl: `${origin}/${keys.poster}`, width: 1920, height: 1080, mimeType: "video/mp4" };
  };
  const s3 = new S3Client({ region: "us-east-2", maxAttempts: 1,
    credentials: { accessKeyId: "fixture", secretAccessKey: "fixture" },
    requestHandler: { async handle(request) {
      expect(request.method).toBe("GET");
      const bytes = request.path.endsWith(".jpg") ? Buffer.from("jpeg") : video;
      return { response: { statusCode: 200, headers: { "x-amz-version-id": request.query.versionId,
        "content-length": String(bytes.length) }, body: Readable.from([bytes]) } };
    } } });
  const client = new S3Client({ region: "auto", endpoint: "https://r2.example.invalid", forcePathStyle: true, maxAttempts: 1,
    credentials: { accessKeyId: "fixture", secretAccessKey: "fixture" },
    requestHandler: { async handle(request) {
      const key = request.path.replace(/^\/public\//, "");
      if (request.method === "HEAD") return { response: { statusCode: publicObjects.has(key) ? 200 : 404,
        headers: publicObjects.has(key) ? { "content-length": String(publicObjects.get(key).length) } : {}, body: Readable.from([]) } };
      if (request.method === "PUT") {
        await firstPut?.();
        firstPut = undefined;
        const chunks = []; for await (const chunk of request.body) chunks.push(Buffer.from(chunk));
        publicObjects.set(key, Buffer.concat(chunks));
      } else { expect(request.method).toBe("DELETE"); publicObjects.delete(key); }
      return { response: { statusCode: 200, headers: {}, body: Readable.from([]) } };
    } } });
  const r2 = { client, bucket: "public" };
  // Cloudflare accepts the purge; a public read is served from the public bucket.
  const publicRead = async (url, options) => options.method === "POST" ? Response.json({ success: true })
    : new Response(null, { status: publicObjects.has(new URL(url).pathname.slice(1)) ? 200 : 404 });
  return { urls, publicObjects, beforeFirstPut(fn) { firstPut = fn; }, close() { s3.destroy(); client.destroy(); vi.unstubAllEnvs(); },
    async seed(asset) {
      const media = urls(asset);
      for (const url of [media.url, media.posterUrl]) publicObjects.set(new URL(url).pathname.slice(1), video);
      await db.doc(`cmsPublicVideos/${assetId}`).set({ schemaVersion: 1, media });
      return media;
    },
    prepareCopy: input => runtime.preparePublicCopy({ ...input, s3, r2,
      config: { renditionBucket: "fixture-derived", renditionExpectedBucketOwner: source.expectedBucketOwner } }),
    recover: (at = Date.now() + 2 * publicVideo.PUBLIC_VIDEO_OPERATION_MS, fetchImpl = publicRead) => withdrawals.createPublicVideoWithdrawalRecoveryHandler({ firestore: db, r2Fn: () => r2,
      purgeConfigFn: () => ({ zoneId: "c".repeat(32), token: "fixture" }), now: () => at,
      fetchImpl, log: { info() {}, warn() {}, error() {} } })(),
    withdraw: (event, at = Date.now()) => withdrawals.createPublicVideoWithdrawalHandler({ firestore: db, r2Fn: () => r2,
      purgeConfigFn: () => ({ zoneId: "c".repeat(32), token: "fixture" }), now: () => at,
      fetchImpl: publicRead, log: { info() {}, warn() {}, error() {} } })(event),
  };
}

// Ends every swap's 14 days that are over at `now`, without the later provider work.
const purge = (now = clock, dryRun = false, log = { info() {}, warn() {} }) =>
  cleanup.releaseRetiredCopies({ firestore: db, now, dryRun, log });
const retiredCopies = async () => (await db.collection(retired.RETIRED_COPIES).orderBy("expiresAt").get()).docs.map(row => row.data());
const supersededVersions = async () => (await replacementRef().collection("versions").where("state", "==", "superseded").get()).docs.map(row => row.data());

beforeEach(async () => {
  await clearEmulatorFirestore(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/demo-njpbs/databases/(default)/documents`, { method: "DELETE" }, db);
  clock = startTime; assetId = `video-${randomUUID()}`; objects = new Map(); calls = []; completeHook = undefined;
  await db.doc(`users/${actor.uid}`).set({ active: true, accessTier: "admin" });
  await db.doc("system/staffAccessActivation").set({ schema: 1, state: "active", cleanScan: true });
  const asset = fixture(); await assetRef().set(asset); remember(asset);
});

describe("video replacement HTTP contract and processing boundary", () => {
  it("tells the browser the current version when a cancel has an old one, and cancels only with it", async () => {
    const { sessionId } = (await start()).body.upload;
    const signed = await call("sign", { sourceId: source.id, sessionId, version: 1,
      parts: [{ partNumber: 1, sizeBytes: video.length, checksumSha256: checksum }] });
    const refused = await call("cancel", { sourceId: source.id, sessionId, version: 1 });
    expect(refused).toMatchObject({ statusCode: 409, body: { version: signed.body.version } });
    expect((await db.doc(`mediaSourceUploads/${sessionId}`).get()).data().status).toBe("active");
    expect((await call("cancel", { sourceId: source.id, sessionId, version: refused.body.version })).statusCode).toBe(200);
  });
  it("commits a replacement candidate once after the Firestore SDK retries its callback", async () => {
    const started = await start();
    expect(started.statusCode).toBe(200);
    const sessionId = started.body.upload.sessionId;
    const sessionRef = db.doc(`mediaSourceUploads/${sessionId}`);
    await sessionRef.update({ status: "completing" });
    const session = { id: sessionId, ...(await sessionRef.get()).data() };
    const holdRef = db.doc(`mediaSourcePreviewJobs/hold-${sessionId}`);
    await holdRef.set({ active: true, phase: "reserved", assetId, sourceId: source.id });
    const candidate = uploads.completedAsset(session, { VersionId: sessionId, ContentLength: video.length,
      ChecksumSHA256: composite, Metadata: { "boardwalk-session": sessionId, "boardwalk-asset": assetId } }, new Date(clock).toISOString());
    let attempts = 0;
    const retrying = new Proxy(db, { get(target, key) {
      if (key === "runTransaction") return callback => target.runTransaction(async transaction => {
        attempts++;
        const result = await callback(transaction);
        // Abort before commit: the real SDK must discard these writes and invoke
        // the same closure again, as it does after transaction contention.
        if (attempts === 1) throw Object.assign(new Error("retryable contention fixture"), { code: 10 });
        return result;
      });
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    const result = await versions.storeReplacementCandidate({ firestore: retrying, session, candidate, actor });
    expect(attempts).toBe(2);
    expect(result.replacement.state).toBe("processing");
    expect((await sessionRef.get()).data()).toMatchObject({ status: "completed", version: 2 });
    expect((await holdRef.get()).data()).toMatchObject({ active: false, phase: "consumed" });
    const record = (await replacementRef().get()).data();
    expect(record).toMatchObject({ state: "processing", candidate: { objectVersionId: sessionId, originalName: "corrected.mp4" } });
    const jobs = (await db.collection("mediaSourcePreviewJobs").where("assetId", "==", assetId).get()).docs
      .filter(row => row.id !== holdRef.id);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].data()).toMatchObject({ assetId, sourceId: source.id, replacementSessionId: sessionId, active: true });
    expect((await replacementRef().collection("history").get()).size).toBe(1);
    expect((await db.collection("admin_logs").where("action", "==", "media.video.replace.request").get()).size).toBe(1);
  });

  it.each(["deleted", "changed", "superseded"])("releases a refused completed upload when its target is %s and keeps a record of its private file", async reason => {
    const started = await start(), sessionId = started.body.upload.sessionId;
    const signed = await call("sign", { sourceId: source.id, sessionId, version: 1,
      parts: [{ partNumber: 1, sizeBytes: video.length, checksumSha256: checksum }] });
    completeHook = async () => {
      if (reason === "deleted") await assetRef().delete();
      else if (reason === "changed") await assetRef().update({ objectVersionId: "external-change" });
      else await replacementRef().update({ sessionId: "newer-session", state: "uploading" });
    };
    const response = await call("complete", { sourceId: source.id, sessionId, version: signed.body.version });
    expect(response.statusCode, JSON.stringify(response.body)).toBe(410);
    const sessionRef = db.doc(`mediaSourceUploads/${sessionId}`);
    expect((await sessionRef.get()).data().status).toBe("canceled");
    expect((await db.doc(`mediaSourcePreviewJobs/hold-${sessionId}`).get()).data()).toMatchObject({ active: false, phase: "released" });
    if (reason === "superseded") expect((await replacementRef().get()).data()).toMatchObject({ sessionId: "newer-session", state: "uploading" });
    else expect((await replacementRef().get()).data().state).toBe("failed");
    expect((await db.collection("mediaSourcePreviewJobs").where("actorUid", "==", actor.uid).where("active", "==", true).get()).empty).toBe(true);
    expect((await call("resume", { sourceId: source.id, sessionId })).statusCode).toBe(410);
    expect((await call("cancel", { sourceId: source.id, sessionId, version: signed.body.version })).statusCode).toBe(200);
    const candidateKey = (await sessionRef.get()).data().objectKey;
    expect(await supersededVersions()).toEqual([expect.objectContaining({ binary: expect.objectContaining({ objectKey: candidateKey, objectVersionId: sessionId }) })]);
    if (reason === "changed") expect((await start()).statusCode).toBe(200);
  });
  it("releases a refused candidate recovered by Resume after the completed-object response was lost", async () => {
    const started = await start(), sessionId = started.body.upload.sessionId;
    const signed = await call("sign", { sourceId: source.id, sessionId, version: 1,
      parts: [{ partNumber: 1, sizeBytes: video.length, checksumSha256: checksum }] });
    const head = uploader.head;
    try {
      uploader.head = async () => { throw Error("S3 response lost"); };
      expect((await call("complete", { sourceId: source.id, sessionId, version: signed.body.version })).statusCode).toBe(500);
    } finally { uploader.head = head; }
    expect((await db.doc(`mediaSourceUploads/${sessionId}`).get()).data().status).toBe("completing");
    await assetRef().delete();
    expect((await call("resume", { sourceId: source.id, sessionId })).statusCode).toBe(410);
    expect((await db.doc(`mediaSourceUploads/${sessionId}`).get()).data().status).toBe("canceled");
    expect((await db.doc(`mediaSourcePreviewJobs/hold-${sessionId}`).get()).data().active).toBe(false);
    expect(await supersededVersions()).toHaveLength(1);
  });
  async function stopInLastStep() {
    const { sessionId } = (await start()).body.upload;
    const signed = await call("sign", { sourceId: source.id, sessionId, version: 1,
      parts: [{ partNumber: 1, sizeBytes: video.length, checksumSha256: checksum }] });
    const head = uploader.head;
    try {
      uploader.head = async () => { throw Error("S3 response lost"); };
      expect((await call("complete", { sourceId: source.id, sessionId, version: signed.body.version })).statusCode).toBe(500);
    } finally { uploader.head = head; }
    return { sessionId, version: signed.body.version };
  }
  it("cancels a replacement that stopped in its last step, and keeps a record of the finished file (#2340)", async () => {
    const before = (await assetRef().get()).data();
    const { sessionId, version } = await stopInLastStep();
    const response = await call("cancel", { sourceId: source.id, sessionId, version });
    expect(response.statusCode, JSON.stringify(response.body)).toBe(200);
    expect((await db.doc(`mediaSourceUploads/${sessionId}`).get()).data().status).toBe("canceled");
    expect((await db.doc(`mediaSourcePreviewJobs/hold-${sessionId}`).get()).data()).toMatchObject({ active: false, phase: "released" });
    expect((await assetRef().get()).data()).toEqual(before);
    expect((await replacementRef().get()).data().state).toBe("canceled");
    expect(await supersededVersions()).toEqual([expect.objectContaining({ binary: expect.objectContaining({ objectVersionId: sessionId }) })]);
    expect((await start()).statusCode).toBe(200);
  });
  it("finishes a replacement that stopped in its last step when the sweep runs (#2340)", async () => {
    const { sessionId } = await stopInLastStep();
    await expect(uploads.sweepAbandonedUploads({ firestore: db, registry: new Map([[source.id, source]]), uploader,
      log: { warn() {}, info() {} }, nowFn: () => new Date(clock).toISOString() })).resolves.toEqual({ found: 1, canceled: 0, saved: 1 });
    expect((await db.doc(`mediaSourceUploads/${sessionId}`).get()).data().status).toBe("completed");
    expect((await replacementRef().get()).data()).toMatchObject({ sessionId, state: "processing" });
  });
  it.each(["the sweep", "the person"])("waits for a free place, then lets %s save a replacement whose file arrived after a failed last step (#2340)", async who => {
    const { sessionId } = (await start()).body.upload;
    const signed = await call("sign", { sourceId: source.id, sessionId, version: 1,
      parts: [{ partNumber: 1, sizeBytes: video.length, checksumSha256: checksum }] });
    const session = db.doc(`mediaSourceUploads/${sessionId}`);
    await session.update({ status: "completing", version: signed.body.version + 1, finishRequestedAt: new Date(clock).toISOString() });
    const run = () => uploads.sweepAbandonedUploads({ firestore: db, registry: new Map([[source.id, source]]), uploader,
      log: { warn() {}, info() {} }, nowFn: () => new Date(clock).toISOString() });
    const { head, complete } = uploader;
    try {
      uploader.complete = async () => { throw Error("S3 is not available"); };
      uploader.head = async () => { throw Object.assign(Error("missing"), { name: "NotFound" }); };
      await expect(run()).resolves.toEqual({ found: 1, canceled: 0, saved: 0 });
    } finally { Object.assign(uploader, { head, complete }); }
    const hold = db.doc(`mediaSourcePreviewJobs/hold-${sessionId}`);
    expect((await hold.get()).data()).toMatchObject({ active: false, phase: "released" });
    const { actorUid } = (await session.get()).data();
    const busy = ["busy-1", "busy-2"].map(id => db.doc(`mediaSourcePreviewJobs/${id}`));
    await Promise.all(busy.map(ref => ref.set({ active: true, actorUid })));
    await expect(run()).resolves.toEqual({ found: 1, canceled: 0, saved: 0 });
    expect((await session.get()).data().status).toBe("completing");
    expect((await replacementRef().get()).data().state).toBe("uploading");
    await Promise.all(busy.map(ref => ref.delete()));
    if (who === "the sweep") await expect(run()).resolves.toEqual({ found: 1, canceled: 0, saved: 1 });
    else expect((await call("resume", { sourceId: source.id, sessionId })).statusCode).toBe(200);
    expect((await session.get()).data().status).toBe("completed");
    expect((await replacementRef().get()).data()).toMatchObject({ sessionId, state: "processing" });
    expect((await hold.get()).data()).toMatchObject({ active: false, phase: "consumed" });
  });
  it.each([null, "failed", "processing"])("refuses rollback to a retained viewing copy in state %s without locking the video", async state => {
    await replace();
    const record = (await replacementRef().get()).data();
    const previous = replacementRef().collection("versions").doc(record.previousId);
    await previous.update({ "binary.rendition": state ? { ...fixture().rendition, state } : null });
    const response = await call("rollback", { sourceId: source.id, assetId, expectedVersion: 2, confirmed: true });
    expect(response.statusCode).toBe(409);
    expect((await previous.get()).data().state).toBe("retained");
    expect((await replacementRef().get()).data().state).toBe("complete");
    expect((await start()).statusCode).toBe(200);
  });
  it("permanently releases a rollback whose accepted candidate is no longer ready", async () => {
    const { current } = await replace();
    const previous = replacementRef().collection("versions").doc((await replacementRef().get()).data().previousId);
    expect((await call("rollback", { sourceId: source.id, assetId, expectedVersion: 2, confirmed: true })).statusCode).toBe(200);
    await replacementRef().update({ "candidate.rendition.state": "failed" });
    await expect(promote()).rejects.toThrow("replacement_candidate_not_ready");
    expect((await replacementRef().get()).data()).toMatchObject({ state: "failed", errorCode: "replacement_candidate_not_ready" });
    expect((await previous.get()).data().state).toBe("retained");
    expect((await assetRef().get()).data().objectKey).toBe(current.objectKey);
    expect((await start()).statusCode).toBe(200);
  });
  it("cancels an expired upload and releases its replacement reservation", async () => {
    const started = await start();
    clock += 25 * 60 * 60 * 1000;
    const response = await call("cancel", { sourceId: source.id, sessionId: started.body.upload.sessionId, version: 1 });
    expect(response.statusCode, JSON.stringify(response.body)).toBe(200);
    expect((await replacementRef().get()).data().state).toBe("canceled");
    expect((await assetRef().get()).data()).not.toHaveProperty("replacement");
    expect((await start()).statusCode).toBe(200);
  });
  it.each(["boardwalk", "imported", "metadata-lost"])("rescans a replaced %s asset without reviving retained or candidate keys", async layout => {
    if (layout === "imported") {
      await assetRef().delete();
      const key = "shared/external/master.mp4";
      assetId = createHash("sha256").update(`${source.id}\0${key}`).digest("hex").slice(0, 40);
      await assetRef().set(fixture({ objectKey: key }));
    }
    const old = (await assetRef().get()).data();
    const { current } = await replace();
    const keys = [old.objectKey, current.objectKey, `shared/objects/${assetId}/replacements/in-flight.mp4`];
    const s3 = { async send(command) {
      if (command.constructor.name === "ListObjectVersionsCommand") return { IsTruncated: false,
        Versions: keys.map((Key, index) => ({ Key, VersionId: index === 0 ? old.objectVersionId : current.objectVersionId,
          Size: video.length, IsLatest: true })) };
      return { ContentType: "video/mp4", Metadata: layout === "boardwalk" ? { "boardwalk-asset": assetId } : {} };
    } };
    const result = await importSourcePage({ firestore: db, s3, source, restart: true });
    expect(result).toMatchObject({ indexed: 0, skipped: 3, complete: true });
    const assets = await db.collection("mediaSourceAssets").get();
    expect(assets.size).toBe(1);
    expect(assets.docs[0].data()).toEqual(current);
    // A subsequent replacement must be able to delete the original rollback
    // version; an importer-created duplicate would permanently protect it.
    expect((await start()).statusCode).toBe(200);
  });
  it.each(["claim", "save"])("keeps a record of a processing candidate when its target disappears during preview %s", async stage => {
    await upload();
    const record = (await replacementRef().get()).data();
    const jobRef = db.doc(`mediaSourcePreviewJobs/${record.jobId}`);
    const claimed = stage === "save" ? await previewJob.claimPreview(db, jobRef, clock) : null;
    await assetRef().delete();
    if (claimed) await previewJob.savePreview(db, jobRef, claimed, { active: false, phase: "ready" },
      previewJob.renditionState(claimed, "ready", fixture().rendition));
    else await previewJob.claimPreview(db, jobRef, clock);
    expect((await jobRef.get()).data()).toMatchObject({ active: false, phase: "stale" });
    expect((await replacementRef().get()).data()).toMatchObject({ state: "failed", errorCode: "replacement_video_changed" });
    expect(await supersededVersions()).toEqual([expect.objectContaining({ binary: expect.objectContaining({ objectKey: record.candidate.objectKey }) })]);
  });
  it("waits for an already submitted conversion to settle before it retires a missing target's candidate", async () => {
    await upload();
    const record = (await replacementRef().get()).data();
    const jobRef = db.doc(`mediaSourcePreviewJobs/${record.jobId}`);
    const pending = await previewJob.claimPreview(db, jobRef, clock);
    await assetRef().delete();
    await previewJob.savePreview(db, jobRef, pending, { phase: "running", executionArn: "fixture-workflow", leaseUntil: 0 },
      previewJob.renditionState(pending, "processing"));
    expect((await jobRef.get()).data()).toMatchObject({ active: true, phase: "running" });
    expect(await supersededVersions()).toEqual([]);
    const running = await previewJob.claimPreview(db, jobRef, clock);
    expect(running).not.toBeNull();
    await previewJob.savePreview(db, jobRef, running, { phase: "ready", active: false },
      previewJob.renditionState(running, "ready", fixture().rendition));
    expect((await replacementRef().get()).data().state).toBe("failed");
    expect(await supersededVersions()).toHaveLength(1);
  });
  it("keeps an ordinary original conversion active after replacement until its provider settles", async () => {
    const old = (await assetRef().get()).data();
    const job = { ...previewJob.pendingPreview(old, clock), phase: "running", executionArn: "fixture-original-workflow" };
    await replace();
    const current = (await assetRef().get()).data();
    const jobRef = db.doc(`mediaSourcePreviewJobs/${job.id}`);
    await jobRef.set(job);
    const claimed = await previewJob.claimPreview(db, jobRef, clock);
    expect(claimed).not.toBeNull();
    await previewJob.savePreview(db, jobRef, claimed, { failures: 0, leaseUntil: 0 });
    expect((await jobRef.get()).data()).toMatchObject({ phase: "running", active: true });
    const terminal = await previewJob.claimPreview(db, jobRef, clock);
    await previewJob.savePreview(db, jobRef, terminal, { phase: "ready", active: false },
      previewJob.renditionState(terminal, "ready", old.rendition));
    expect((await assetRef().get()).data().rendition).toEqual(current.rendition);
    expect((await jobRef.get()).data()).toMatchObject({ phase: "stale", active: false });
  });
  it("preserves an ordinary original's late start and unknown writer fence after promotion", async () => {
    const old = (await assetRef().get()).data();
    const jobRef = db.doc(`mediaSourcePreviewJobs/${previewJob.previewIdentity(old)}`);
    await jobRef.set(previewJob.pendingPreview(old, clock));
    const pending = await previewJob.claimPreview(db, jobRef, clock);
    await replace();
    expect(await previewJob.savePreview(db, jobRef, pending,
      { phase: "running", executionArn: "fixture-original-workflow", leaseUntil: 0 }, previewJob.renditionState(pending, "processing"))).toBe(true);
    const running = await previewJob.claimPreview(db, jobRef, clock);
    expect(running).not.toBeNull();
    await previewJob.savePreview(db, jobRef, running, { phase: "failed", active: false },
      previewJob.renditionState(running, "failed", { errorCode: "conversion_failed" }));
    expect((await jobRef.get()).data()).toMatchObject({ phase: "stale", active: false });
    const record = (await replacementRef().get()).data();
    const previousRef = replacementRef().collection("versions").doc(record.previousId);
    const retry = await start();
    expect(retry.statusCode).toBe(200);
    expect((await previousRef.get()).data().state).toBe("retained");
  });
  it("keeps a lost original start outcome fenced after its file is replaced", async () => {
    const old = (await assetRef().get()).data();
    await replace();
    const job = { ...previewJob.pendingPreview(old, clock), failures: 1 };
    const jobRef = db.doc(`mediaSourcePreviewJobs/${job.id}`);
    await jobRef.set(job);
    expect(await previewJob.claimPreview(db, jobRef, clock)).toBeNull();
    expect((await jobRef.get()).data()).toMatchObject({ phase: "needs_reconciliation", active: false });
  });
  it("requires permission, explicit confirmation and an unchanged asset version before storage writes", async () => {
    const staff = { ...actor, principal: { id: actor.uid, grants: [{ role: "staff" }] } };
    expect((await start({}, staff)).statusCode).toBe(403);
    for (const replacement of [{ assetId, expectedVersion: 1, confirmed: false }, { assetId, expectedVersion: 0, confirmed: true }])
      expect((await start({ replacement })).statusCode).toBe(400);
    expect((await start({ replacement: { assetId, expectedVersion: 99, confirmed: true } })).statusCode).toBe(409);
    expect((await start({ metadata: { name: "overwrite" } })).statusCode).toBe(400);
    expect((await assetRef().get()).data()).toMatchObject({ objectVersionId: "original-v1", version: 1 });
  });
  it("keeps current playback, staff metadata and placements throughout processing, then retains one rollback version and audit hash", async () => {
    const parentSource = { sourceId: source.id, assetId: "parent-video" };
    await assetRef().update({ parentSource });
    const before = (await assetRef().get()).data();
    const placement = db.doc("cmsPosts/fixture-placement");
    await placement.set({ status: "draft", blocks: [{ id: "video-block", order: 0, visible: true, type: "video", data: { sourceId: source.id, assetId } }] });
    await upload();
    await assetRef().update({ name: "Staff edit during processing", credit: "Staff credit", version: 2 });
    await processPreview();
    expect((await assetRef().get()).data()).toMatchObject({ objectVersionId: "original-v1", rendition: before.rendition });
    const current = await promote();
    expect(current).toMatchObject({ name: "Staff edit during processing", credit: "Staff credit", description: before.description, tags: before.tags, version: 3 });
    expect(sourceContract.sourceMediaAssetSummary(sourceContract.parseSourceMediaAsset(assetId, current)).parentSource).toEqual(parentSource);
    expect(current.objectVersionId).not.toBe(before.objectVersionId);
    expect((await placement.get()).data().blocks[0].data.assetId).toBe(assetId);
    const retained = await replacementRef().collection("versions").get();
    expect(retained.size).toBe(1);
    expect(retained.docs[0].data()).toMatchObject({ state: "retained", expiresAt: clock + versions.RETENTION_MS, binary: { objectKey: before.objectKey, checksumSha256: composite } });
    expect(objects.has(before.objectKey)).toBe(true);
    const history = await replacementRef().collection("history").where("action", "==", "replace").get();
    expect(history.docs[0].data()).toMatchObject({ by: "Editor", previousSizeBytes: video.length, previousChecksumSha256: composite });
    expect(calls.filter(([kind]) => kind === "transcript")).toEqual([]);
    expect((await db.collection("admin_logs").where("action", "==", "media.video.replace").get()).size).toBe(1);
  });
  it("processing failure leaves the old viewing copy live and allows another replacement", async () => {
    const before = (await assetRef().get()).data();
    await upload(); await processPreview("FAILED"); await promote();
    expect((await assetRef().get()).data()).toMatchObject({ objectKey: before.objectKey, rendition: before.rendition, replacement: { state: "failed" } });
    expect((await start()).statusCode).toBe(200);
  });
  it("public copy failure cannot promote, and an idempotent retry promotes the same candidate", async () => {
    await upload(); await processPreview();
    await expect(promote(async () => { throw Error("provider offline"); })).rejects.toThrow("provider offline");
    expect((await assetRef().get()).data().objectVersionId).toBe("original-v1");
    const first = await promote(); await promote();
    expect((await assetRef().get()).data().version).toBe(first.version);
    expect((await replacementRef().collection("versions").get()).size).toBe(1);
  });
  it("keeps the private file of every replacement, and only the last one can be restored", async () => {
    const keys = [(await assetRef().get()).data().objectKey];
    for (let round = 0; round < 3; round++) { keys.push((await replace()).current.objectKey); clock++; }
    clock += versions.RETENTION_MS; await purge();
    const kept = (await replacementRef().collection("versions").get()).docs.map(row => row.data());
    expect(kept.map(row => row.binary.objectKey).sort()).toEqual(keys.slice(0, 3).sort());
    expect(kept.filter(row => row.state === "retained").map(row => row.binary.objectKey)).toEqual([keys[2]]);
  });
  it("rollback restores the previous binary within 14 days", async () => {
    const original = (await assetRef().get()).data();
    await replace();
    clock += versions.RETENTION_MS - 1;
    const response = await call("rollback", { sourceId: source.id, assetId, expectedVersion: 2, confirmed: true });
    expect(response.statusCode, JSON.stringify(response.body)).toBe(200);
    await promote();
    const restored = (await assetRef().get()).data();
    expect(restored).toMatchObject({ objectKey: original.objectKey, rendition: original.rendition });
  });
  it("ends the restore window after 14 days and keeps the private file", async () => {
    const original = (await assetRef().get()).data();
    await replace(); clock += versions.RETENTION_MS;
    const status = () => runtime.getReplacement({ firestore: db, request: { sourceId: source.id, assetId }, now: clock });
    expect(await status()).toMatchObject({ previous: null, previousExpired: true });
    expect((await call("rollback", { sourceId: source.id, assetId, expectedVersion: 2, confirmed: true })).statusCode).toBe(409);
    await purge();
    expect(await status()).toMatchObject({ previous: null, previousExpired: true });
    const { previousId } = (await replacementRef().get()).data();
    expect((await replacementRef().collection("versions").doc(previousId).get()).data()).toMatchObject({ state: "retained", binary: { objectKey: original.objectKey } });
  });
  it("returns the newest 20 history entries and says when older ones exist", async () => {
    const entry = index => replacementRef().collection("history").doc(`entry-${index}`)
      .set({ action: "replace", at: new Date(clock + index).toISOString(), by: "Editor", originalName: `${index}.mp4` });
    const read = () => runtime.getReplacement({ firestore: db, request: { sourceId: source.id, assetId }, now: clock });
    await Promise.all(Array.from({ length: 20 }, (_, index) => entry(index)));
    expect(await read()).toMatchObject({ olderHistory: false, history: { length: 20 } });
    await entry(20);
    const full = await read();
    expect(full.olderHistory).toBe(true);
    expect(full.history.map(({ originalName }) => originalName)).toEqual(Array.from({ length: 20 }, (_, index) => `${20 - index}.mp4`));
  });
});

describe("publication snapshot guard", () => {
  it("updates only library video bytes, preserving drafts, editorial version and every placement", () => {
    const media = { url: `https://media.njpbs.org/cms-media/video/${assetId}/${"a".repeat(64)}.mp4`, posterUrl: `https://media.njpbs.org/cms-media/video/${assetId}/${"a".repeat(64)}.jpg`, mimeType: "video/mp4", width: 640, height: 360 };
    // Public copies use the exact immutable URL/data schema accepted by players.
    const block = { id: "video-block", order: 0, visible: true, type: "video", data: { sourceId: source.id, assetId, public: media } };
    const before = { version: 9, name: "Draft title", published: { sourceVersion: 3, blocks: [block] } };
    const nextMedia = { ...media, width: 1280 };
    const next = { ...before, published: publication.refreshSnapshot(before.published, { assetId, media: nextMedia }) };
    expect(() => publication.assertVideoReplacementRefresh(before, next, { assetId, media: nextMedia })).not.toThrow();
    expect(() => publication.assertVideoReplacementRefresh(before, { ...next, name: "Changed draft" }, { assetId, media: nextMedia })).toThrow(/editorial/);
  });
});



async function seedPublicationOwner() {
  const deployment = (await import("../../functions/lib/public-deployment.js")).default;
  const context = (await import("../../functions/lib/public-context-revision.js")).default;
  const posts = (await import("../../functions/lib/no-build-post-ownership.js")).default;
  const pages = (await import("../../functions/lib/no-build-page-ownership.js")).default;
  const dbTarget = new Proxy(db, { get(target, key) { if (key === "projectId") return "njpbs-site-dev";
    const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value; } });
  const sha = "a".repeat(40);
  await db.doc("system/publicDeployment").set({ ...deployment.initialPublicDeploymentPointer(), activeGeneration: 1,
    activeDeploymentId: "11111111-1111-4111-8111-111111111111", activeCommitSha: sha,
    lastReservedGeneration: 1, newestEligibleGeneration: 1, newestEligibleBuildBatchId: "baseline", mediaLifecycleReady: true });
  await db.doc(context.PUBLIC_CONTEXT_PATH).set({ schemaVersion: 1, revision: 1, withdrawalRevision: 0, homeRevision: 0 });
  await db.doc("system/noBuildPostAdmission").set({ schemaVersion: 2, enabled: true, revision: 1,
    backgroundBucket: "njpbs-dev-public-artifacts", families: { posts: { mode: "all" }, pages: { mode: "all" } } });
  await db.doc("system/cmsPublicationRuntime").set({ schemaVersion: 1, phase: "paused", commitSha: sha,
    serializerId: "node-compute-publisher", cloud: { phase: "ready", commitSha: sha, serializerId: "cloudflare-dev-publisher" } });
  await db.doc(posts.CAPABILITY_PATH).set({ schemaVersion: 2, rendererSha: sha, servingEnabled: true, generation: 1 });
  await db.doc(pages.PAGE_CAPABILITY_PATH).set({ schemaVersion: 1, rendererSha: sha, servingEnabled: true, generation: 1,
    terminalOwner: { schemaVersion: 1, transport: "page-no-build-v1", rendererSha: sha } });
  return dbTarget;
}

describe("replacement through the real publication admission owner", () => {
  it.each(["post", "page"])("queues a %s binary refresh without publishing its saved draft", async kind => {
    const dbTarget = await seedPublicationOwner();
    const media = { url: `https://media.njpbs.org/cms-media/video/${assetId}/${"c".repeat(64)}.mp4`,
      posterUrl: `https://media.njpbs.org/cms-media/video/${assetId}/${"c".repeat(64)}.jpg`,
      width: 640, height: 360, mimeType: "video/mp4" };
    const newMedia = { ...media, url: media.url.replace("c".repeat(64), "d".repeat(64)),
      posterUrl: media.posterUrl.replace("c".repeat(64), "d".repeat(64)) };
    let document, documentId, collection;
    if (kind === "post") {
      const post = JSON.parse(readFileSync(new URL("../../site/tests/fixtures/shadow-posts/post.json", import.meta.url), "utf8")).document;
      document = { ...post, type: "post", version: post.published.sourceVersion + 1, title: "Unpublished staff draft", blocks: [] };
      documentId = post.id; collection = "cmsPosts";
    } else {
      documentId = "contact"; collection = "cmsPages";
      const published = snapshots.createPublishedSnapshot({ collection,
        document: { id: documentId, version: 1, title: "Contact", blocks: [] },
        publishedAt: new Date(clock).toISOString(), publishedBy: actor.uid });
      document = { id: documentId, version: 2, title: "Unpublished staff draft", blocks: [], status: "published",
        publiclyVisible: true, publishAt: published.publishedAt, published };
    }
    document.published.blocks = [{ id: "video-block", order: 0, visible: true, type: "video",
      data: { sourceId: source.id, assetId, title: "Meeting", public: media } }];
    const owner = db.doc(`${collection}/${documentId}`);
    await owner.set(document);
    await db.doc(`cmsPublicVideos/${assetId}`).set({ media: newMedia });

    let result;
    vi.stubEnv("CMS_DEPLOYMENT_ENVIRONMENT", "development");
    try {
      result = await publication.migrateVideoReferences({ firestore: dbTarget, assetId, media: newMedia });
    } finally {
      vi.unstubAllEnvs();
    }

    expect(result).toEqual({ changed: 1, pending: true, deferred: false, failedOwners: [] });
    const updated = (await owner.get()).data();
    expect(updated).toMatchObject({ version: document.version, title: "Unpublished staff draft", blocks: [], publishBuildPending: true,
      published: { sourceVersion: document.published.sourceVersion, blocks: [{ data: { assetId, public: newMedia } }] } });
    expect(updated.published.previousVideoCopies).toContainEqual({ assetId, url: media.url });
    const queue = (await db.doc(`cmsPublishQueue/${updated.publishBuildQueueId}`).get()).data();
    expect(queue).toMatchObject({ status: "pending", transport: `${kind}-no-build-v1` });
  });

  it("does not reuse a failed rollback's public generation on its next attempt", async () => {
    const providers = publicCopyProviders();
    try {
      const original = (await assetRef().get()).data(); await providers.seed(original);
      await upload(); await processPreview(); const current = await promoteChosen(providers.prepareCopy);
      const currentMedia = (await db.doc(`cmsPublicVideos/${assetId}`).get()).data().media;
      expect((await call("rollback", { sourceId: source.id, assetId, expectedVersion: current.version, confirmed: true })).statusCode).toBe(200);
      let failedMedia;
      await expect(promote(async input => {
        const copy = await providers.prepareCopy(input); failedMedia = copy.record.media;
        await db.doc(`users/${actor.uid}`).update({ active: false }); return copy;
      })).rejects.toMatchObject({ status: 403 });
      expect((await db.doc(`cmsPublicVideos/${assetId}`).get()).data().media).toEqual(currentMedia);
      await db.doc(`users/${actor.uid}`).update({ active: true });
      expect((await call("rollback", { sourceId: source.id, assetId, expectedVersion: current.version, confirmed: true })).statusCode).toBe(200);
      await promote(providers.prepareCopy);
      const restored = (await db.doc(`cmsPublicVideos/${assetId}`).get()).data();
      expect(restored.media.url).not.toBe(failedMedia.url);
      const before = { status: "published", publiclyVisible: true, published: { blocks: [{ type: "video", visible: true, order: 0,
        data: { sourceId: source.id, assetId, public: failedMedia } }] } };
      await providers.withdraw({ data: { before: { data: () => before }, after: { data: () => null } } });
      expect((await db.doc(`cmsPublicVideos/${assetId}`).get()).data().revoked).not.toBe(true);
      for (const url of [restored.media.url, restored.media.posterUrl]) expect(providers.publicObjects.has(new URL(url).pathname.slice(1))).toBe(true);
    } finally { providers.close(); }
  });
});


describe("review regressions for cleanup activation and queue fairness", () => {
  it("rejects a replacement while the switch is off, before touching the retained rollback or opening a multipart session", async () => {
    await replace(); const before = (await replacementRef().get()).data(); const previous = await replacementRef().collection("versions").get();
    const starts = calls.filter(([kind]) => kind === "start").length;
    const current = (await assetRef().get()).data();
    const response = await call("start", { sourceId: source.id, requestId: randomUUID(), originalName: "corrected.mp4", mimeType: "video/mp4",
      sizeBytes: video.length, lastModified: 1234, replacement: { assetId, expectedVersion: current.version, confirmed: true } }, actor, true);
    expect(response.statusCode).toBe(503); expect(response.body.code).toBe("replacement_unavailable");
    expect((await replacementRef().get()).data()).toEqual(before);
    expect((await previous.docs[0].ref.get()).data().state).toBe("retained");
    expect(calls.filter(([kind]) => kind === "start")).toHaveLength(starts);
  });
  it("accepts a replacement when the switch is on and the cleanup is a dry run", async () => {
    const { videoReplacementRuntimeConfig } = (await import("../../functions/lib/media-source-runtime.js")).default;
    expect(videoReplacementRuntimeConfig()).toMatchObject({ enabled: false, dryRun: true });
    vi.stubEnv("CMS_VIDEO_REPLACEMENT_ENABLED", "true");
    try {
      expect(videoReplacementRuntimeConfig()).toMatchObject({ enabled: true, dryRun: true });
      vi.stubEnv("CMS_VIDEO_REPLACEMENT_CLEANUP_DRY_RUN", "false");
      expect(videoReplacementRuntimeConfig()).toMatchObject({ enabled: true, dryRun: false });
      // The first switch stops the 14-day deletion too.
      vi.stubEnv("CMS_VIDEO_REPLACEMENT_ENABLED", "false");
      expect(videoReplacementRuntimeConfig()).toMatchObject({ enabled: false, dryRun: true });
      vi.stubEnv("CMS_VIDEO_REPLACEMENT_ENABLED", "true");
      vi.stubEnv("CMS_VIDEO_REPLACEMENT_CLEANUP_DRY_RUN", "true");
      const current = (await assetRef().get()).data();
      const response = await call("start", { sourceId: source.id, requestId: randomUUID(), originalName: "corrected.mp4", mimeType: "video/mp4",
        sizeBytes: video.length, lastModified: 1234, replacement: { assetId, expectedVersion: current.version, confirmed: true } }, actor, true);
      expect(response.statusCode).toBe(200);
    } finally { vi.unstubAllEnvs(); }
  });
  it("replaces a video again after a dry run left its expired file in place", async () => {
    await replace();
    clock += 15 * 24 * 60 * 60 * 1000;
    const tick = () => runtime.processReplacements({ firestore: db, source, now: clock, dryRun: true, log: { warn() {}, info() {} } });
    await tick();
    const versionIds = async () => (await replacementRef().collection("versions").get()).docs.map(({ id }) => id);
    const [expired] = await versionIds();
    const old = (await assetRef().get()).data();
    const { current } = await replace();
    expect(current.objectVersionId).not.toBe(old.objectVersionId);
    await tick();
    // Both earlier files are still recorded, and only the last one can be restored.
    expect(await versionIds()).toHaveLength(2);
    const status = await runtime.getReplacement({ firestore: db, request: { assetId, sourceId: source.id }, now: clock });
    expect(status.previous.id).not.toBe(expired);
    expect(status.previousExpired).toBe(false);
  });
});


describe("deployment and cancellation boundaries", () => {
  it.each(["cmsStartSourceMediaUpload", "cmsSignSourceMediaUploadParts", "cmsResumeSourceMediaUpload", "cmsCompleteSourceMediaUpload"])("uploads need only the edge secret on %s", name => {
    const names = uploads[name].__endpoint.secretEnvironmentVariables.map(secret => secret.key);
    expect(names).toEqual(["CMS_EDGE_ORIGIN_SECRET"]);
  });
  it("keeps and queues the live file's pending transcript after a later replacement is canceled", async () => {
    const { current } = await replace();
    await replacementRef().update({ transcriptPending: true, transcriptError: "transcription_waiting" });
    const next = await start(); expect(next.statusCode).toBe(200);
    const { sessionId, version } = next.body.upload;
    expect((await call("cancel", { sourceId: source.id, sessionId, version })).statusCode).toBe(200);
    expect((await replacementRef().get()).data().transcriptPending).toBe(true);
    await runtime.processReplacement({ firestore: db, ref: replacementRef(), source, now: clock, transcriptConfig: () => ({ enabled: true, localEnabled: true }) });
    const jobs = await db.collection("mediaSourceTranscriptJobs").where("assetId", "==", assetId).get();
    expect(jobs.size).toBe(1);
    expect(jobs.docs[0].data()).toMatchObject({ sourceObjectKey: current.objectKey, sourceObjectVersionId: current.objectVersionId, active: true });
    const selected = await transcriptJobs.getTranscriptJob({ firestore: db, source,
      request: transcriptContract.parseTranscriptRequest({ sourceId: source.id, assetId }, { read: true }) });
    expect(selected).toMatchObject({ id: jobs.docs[0].id, maxSpeakers: 10, active: true });
    expect((await replacementRef().get()).data().transcriptPending).toBe(false);
  });
  it.each([false, true])("exposes replacement only when the runtime is ready (%s)", async enabled => {
    const sourceMedia = (await import("../../functions/source-media.js")).default;
    const handler = sourceMedia.createCmsListMediaSourcesHandler({ firestore: db, requirePrincipalFn: async () => actor,
      registryFn: () => new Map([[source.id, source]]), replacementEnabledFn: () => enabled, log: { error() {} } });
    const res = { headersSent: false, set() {}, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } };
    await handler({ method: "POST", body: {}, rawBody: Buffer.from("{}"), headers: { "content-type": "application/json" } }, res);
    expect(res.body.sources[0]).toMatchObject({ canEditMetadata: true, canReplace: enabled });
  });
});


describe("review regressions for reference scans and interrupted cancellation", () => {
  it("reads reference fields without fetching unrelated editorial payloads", async () => {
    const ref = db.doc("cmsPosts/reference-scan");
    const block = { id: "source-video", type: "video", visible: true, order: 0, data: { sourceId: source.id, assetId } };
    await ref.set({ type: "post", status: "scheduled", blocks: [block], title: "Unrelated saved draft title",
      internalNotes: "Internal review context", published: { sourceVersion: 3, blocks: [], metadata: { type: "post", title: "Unrelated published title" } } });
    let row;
    for await (const read of publication.contentRows(db)) if (read.id === ref.id) row = read;
    expect(row.ref.path).toBe(ref.path);
    expect(row.data()).toMatchObject({ type: "post", status: "scheduled", blocks: [block], published: { sourceVersion: 3 } });
    expect(row.data()).not.toHaveProperty("title");
    expect(row.data()).not.toHaveProperty("internalNotes");
    expect(row.data().published.metadata).not.toHaveProperty("title");
  });
  it("reconciles an interrupted cancellation on retry and immediately admits the next replacement", async () => {
    const first = await start(); expect(first.statusCode).toBe(200);
    const { sessionId, version } = first.body.upload;
    // Persist the real interrupted boundary: cancellation committed, replacement lock still held.
    await db.doc(`mediaSourceUploads/${sessionId}`).update({ status: "canceled", version: version + 2, canceledAt: new Date(clock).toISOString() });
    expect((await replacementRef().get()).data().state).toBe("uploading");
    expect((await call("cancel", { sourceId: source.id, sessionId, version })).statusCode).toBe(200);
    expect((await replacementRef().get()).data().state).toBe("canceled");
    expect((await assetRef().get()).data()).not.toHaveProperty("replacement");
    expect((await start()).statusCode).toBe(200);
  });
});


it("promotes a legacy file without a checksum storage read and records missing metadata honestly", async () => {
  const before = (await assetRef().get()).data();
  const { FieldValue } = await import("firebase-admin/firestore");
  await assetRef().update({ checksumSha256: FieldValue.delete() });
  await upload(); await processPreview();
  await promote();
  expect((await assetRef().get()).data().objectVersionId).not.toBe(before.objectVersionId);
  const history = await replacementRef().collection("history").where("action", "==", "replace").get();
  expect(history.docs[0].data()).toMatchObject({ previousSizeBytes: video.length, previousChecksum: null });
  const retained = await replacementRef().collection("versions").get();
  expect(retained.docs[0].data()).toMatchObject({ checksum: null, binary: { checksumSha256: null } });
});










it("continues past an unrefreshable published owner, reports the failure and admits rollback", async () => {
  const dbTarget = await seedPublicationOwner();
  await replace();
  const media = { url: `https://media.njpbs.org/cms-media/video/${assetId}/${"c".repeat(64)}.mp4`, posterUrl: `https://media.njpbs.org/cms-media/video/${assetId}/${"c".repeat(64)}.jpg`, width: 640, height: 360, mimeType: "video/mp4" };
  const newMedia = { ...media, url: media.url.replace("c".repeat(64), "d".repeat(64)), posterUrl: media.posterUrl.replace("c".repeat(64), "d".repeat(64)) };
  const block = { id: "video-block", order: 0, visible: true, type: "video", data: { sourceId: source.id, assetId, title: "Meeting", public: media } };
  const broken = JSON.parse(readFileSync(new URL("../../site/tests/fixtures/shadow-posts/post.json", import.meta.url), "utf8")).document;
  broken.id = "000-unrefreshable"; delete broken.type; broken.publiclyVisible = true;
  broken.published.blocks = [block];
  await db.doc(`cmsPosts/${broken.id}`).set(broken);
  const published = snapshots.createPublishedSnapshot({ collection: "cmsPages", document: { id: "contact", version: 1, title: "Contact", blocks: [block] }, publishedAt: new Date(clock).toISOString(), publishedBy: actor.uid });
  await db.doc("cmsPages/contact").set({ id: "contact", version: 2, title: "Saved draft", blocks: [], status: "published", publiclyVisible: true, publishAt: published.publishedAt, published });
  await db.doc(`cmsPublicVideos/${assetId}`).set({ media: newMedia });
  await replacementRef().update({ migrationPending: true });
  await runtime.processReplacement({ firestore: dbTarget, ref: replacementRef(), source, now: clock, log: { warn() {} } });
  const state = await runtime.getReplacement({ firestore: db, request: { sourceId: source.id, assetId }, now: clock });
  expect(state).toMatchObject({ state: "complete", migrationPending: true, errorCode: "publication_refresh_failed", asset: { replacement: { errorCode: "publication_refresh_failed" } } });
  expect((await replacementRef().get()).data().migrationFailedOwners).toEqual([`cmsPosts/${broken.id}`]);
  expect((await db.doc("cmsPages/contact").get()).data()).toMatchObject({ publishBuildPending: true, published: { blocks: [{ data: { public: newMedia } }] } });
  const next = await start(); expect(next.statusCode).toBe(409); expect(next.body.error).toContain("Restore the previous file");
  expect((await call("rollback", { sourceId: source.id, assetId, expectedVersion: state.asset.version, confirmed: true })).statusCode).toBe(200);
  expect((await replacementRef().get()).data()).toMatchObject({ state: "ready", rollbackPreviousId: state.previous.id });
  await db.doc(`users/${actor.uid}`).update({ active: false });
  await expect(promote(async () => {
    const lease = await publicVideo.acquirePublicVideoCopy({ firestore: db, assetId });
    return { ...lease, record: lease.previous };
  })).rejects.toMatchObject({ status: 403 });
  const refused = await runtime.getReplacement({ firestore: db, request: { sourceId: source.id, assetId }, now: clock });
  expect(refused).toMatchObject({ state: "complete", migrationPending: true, errorCode: "publication_refresh_failed",
    previous: { id: state.previous.id }, asset: { replacement: { state: "complete", errorCode: "publication_refresh_failed" } } });
  await db.doc(`users/${actor.uid}`).update({ active: true });
  await db.doc(`cmsPosts/${broken.id}`).delete();
  await runtime.processReplacement({ firestore: dbTarget, ref: replacementRef(), source, now: clock, log: { warn() {} } });
  expect(await runtime.getReplacement({ firestore: db, request: { sourceId: source.id, assetId }, now: clock }))
    .toMatchObject({ state: "complete", migrationPending: true, errorCode: null });
  // The refresh has recovered; the separate publication owner must finish its queued work.
  await db.doc("cmsPages/contact").update({ publishBuildPending: false });
  await runtime.processReplacement({ firestore: dbTarget, ref: replacementRef(), source, now: clock, log: { warn() {} } });
  const recovered = await runtime.getReplacement({ firestore: db, request: { sourceId: source.id, assetId }, now: clock });
  expect(recovered).toMatchObject({ state: "complete", migrationPending: false, errorCode: null });
  expect((await start()).statusCode).toBe(200);
});


it.each(["failed", "cancelled", "public_unconfirmed", "retry"].flatMap(status => [
  [status, false], [status, true],
]))("keeps rollback available after a %s owner publication (already refreshed: %s)", async (status, refreshed) => {
  const dbTarget = await seedPublicationOwner();
  await replace();
  const media = { url: `https://media.njpbs.org/cms-media/video/${assetId}/${"c".repeat(64)}.mp4`,
    posterUrl: `https://media.njpbs.org/cms-media/video/${assetId}/${"c".repeat(64)}.jpg`, width: 640, height: 360, mimeType: "video/mp4" };
  const oldMedia = { ...media, url: media.url.replace("c".repeat(64), "d".repeat(64)) };
  const published = snapshots.createPublishedSnapshot({ collection: "cmsPages", document: { id: "contact", version: 1,
    title: "Contact", blocks: [{ id: "video", order: 0, visible: true, type: "video",
      data: { sourceId: source.id, assetId, public: refreshed ? media : oldMedia } }] },
    publishedAt: new Date(clock).toISOString(), publishedBy: actor.uid });
  await db.doc("cmsPages/contact").set({ id: "contact", version: 2, title: "Saved draft", blocks: [], publiclyVisible: true,
    status: "published", published, publishBuildPending: true, publishBuildQueueId: status === "retry" ? "active-retry" : null,
    publishBuildSettlement: { status: status === "retry" ? "failed" : status, sourceVersion: 1, operation: "publish" } });
  if (status === "retry") await db.doc("cmsPublishQueue/active-retry").set({ status: "pending" });
  await db.doc(`cmsPublicVideos/${assetId}`).set({ media });
  await replacementRef().update({ migrationPending: true });
  await runtime.processReplacement({ firestore: dbTarget, ref: replacementRef(), source, now: clock, log: { warn() {} } });
  if (status === "retry") {
    expect(await runtime.getReplacement({ firestore: db, request: { sourceId: source.id, assetId }, now: clock }))
      .toMatchObject({ migrationPending: true, errorCode: null });
    expect((await call("rollback", { sourceId: source.id, assetId, expectedVersion: (await assetRef().get()).data().version, confirmed: true })).statusCode).toBe(409);
    await db.doc("cmsPublishQueue/active-retry").update({ status: "failed" });
    await runtime.processReplacement({ firestore: dbTarget, ref: replacementRef(), source, now: clock, log: { warn() {} } });
  }
  const state = await runtime.getReplacement({ firestore: db, request: { sourceId: source.id, assetId }, now: clock });
  expect(state).toMatchObject({ state: "complete", migrationPending: true, errorCode: "publication_refresh_failed" });
  expect((await replacementRef().get()).data().migrationFailedOwners).toEqual(["cmsPages/contact"]);
  expect((await call("rollback", { sourceId: source.id, assetId, expectedVersion: state.asset.version, confirmed: true })).statusCode).toBe(200);
});

it("writes no cursor on a minute with no replacement work", async () => {
  const tick = () => runtime.processReplacements({ firestore: db, source, now: Date.now(), dryRun: true, log: { warn() {} } });
  await tick();
  expect((await db.doc("mediaSourceReplacementScans/tick").get()).exists).toBe(false);
  await db.doc("mediaSourceReplacementScans/tick").set({ promotions: "gone", migrations: null, transcripts: null });
  await tick();
  // The stale cursor resets once; the next idle minute leaves the document as it was.
  const reset = await db.doc("mediaSourceReplacementScans/tick").get();
  expect(reset.data()).toEqual({ promotions: null, migrations: null, transcripts: null });
  await tick();
  expect((await db.doc("mediaSourceReplacementScans/tick").get()).updateTime.isEqual(reset.updateTime)).toBe(true);
});

it.each(["promotions", "migrations", "transcripts"])("rotates %s past a full persistently blocked batch and wraps", async kind => {
  if (kind === "promotions") { await upload(); await processPreview(); }
  else {
    await replace();
    await replacementRef().update(kind === "migrations" ? { migrationPending: true } : { transcriptPending: true });
  }
  const batch = db.batch();
  for (let index = 0; index < 100; index++) {
    const id = `a-blocked-${String(index).padStart(3, "0")}`;
    batch.set(db.doc(`mediaSourceReplacements/${id}`), { assetId: id, sourceId: source.id, sessionId: id,
      state: "ready", leaseUntil: clock + 60_000,
      ...(kind === "migrations" ? { migrationPending: true } : kind === "transcripts" ? { transcriptPending: true } : {}) });
  }
  await batch.commit();
  const pending = record => kind === "promotions" ? record.state === "ready" : record[kind === "migrations" ? "migrationPending" : "transcriptPending"];
  const tick = () => runtime.processReplacements({ firestore: db, source, now: clock, dryRun: true,
    prepareCopy: async () => null, transcriptConfig: () => ({}), requestTranscript: async () => {}, log: { warn() {} } });
  await tick();
  expect(pending((await replacementRef().get()).data())).toBe(true);
  await tick();
  expect(pending((await replacementRef().get()).data())).toBe(false);
  expect((await db.doc("mediaSourceReplacements/a-blocked-000").get()).data().state).toBe("ready");
  clock += 60_001;
  await tick();
  // The cursor wraps and retries earlier IDs once their lease ends. Their missing
  // asset is a terminal refusal, proving work ran rather than inspecting cursors.
  expect((await db.doc("mediaSourceReplacements/a-blocked-000").get()).data().state).toBe("failed");
});

it.each(["promotions", "migrations", "transcripts"])("processes %s past five protected records in one tick", async kind => {
  if (kind === "promotions") { await upload(); await processPreview(); }
  else {
    await replace();
    await replacementRef().update(kind === "migrations" ? { migrationPending: true } : { transcriptPending: true });
  }
  for (let index = 0; index < 5; index++) {
    const blocked = `a-blocked-${index}`;
    const record = { assetId: blocked, sourceId: source.id, sessionId: blocked, state: kind === "promotions" ? "ready" : "canceled",
      actor: { uid: actor.uid, name: "Staff", email: null }, leaseUntil: clock + 60_000 };
    if (kind === "promotions") {
      const asset = fixture({ id: blocked, objectKey: `shared/objects/${blocked}.mp4` });
      await db.doc(`mediaSourceAssets/${blocked}`).set(asset);
      record.base = versions.binary(asset);
      record.candidate = versions.binary(fixture({ id: blocked, objectKey: `shared/objects/${blocked}/candidate.mp4`, objectVersionId: "candidate" }));
    }
    if (kind === "migrations") {
      record.state = "complete"; record.migrationPending = true;
      const media = { url: `https://media.njpbs.org/cms-media/video/${blocked}/${"a".repeat(64)}.mp4`, posterUrl: `https://media.njpbs.org/cms-media/video/${blocked}/${"a".repeat(64)}.jpg`, width: 640, height: 360, mimeType: "video/mp4" };
      await db.doc(`cmsPublicVideos/${blocked}`).set({ media: { ...media, width: 1280 } });
      await db.doc(`cmsPosts/${blocked}`).set({ publiclyVisible: true, status: "published", published: { sourceVersion: 1,
        metadata: { type: "post", slug: blocked }, blocks: [{ id: "video", visible: true, order: 0, type: "video", data: { sourceId: source.id, assetId: blocked, public: media } }] } });
    }
    if (kind === "transcripts") record.transcriptPending = true;
    await db.doc(`mediaSourceReplacements/${blocked}`).set(record);
  }
  const tick = () => runtime.processReplacements({ firestore: db, source, now: clock, dryRun: true,
    prepareCopy: async () => null, transcriptConfig: () => ({ enabled: true, localEnabled: true }), log: { warn() {} } });
  await tick();
  const after = (await replacementRef().get()).data();
  expect(kind === "promotions" ? after.state === "complete" : after[kind === "migrations" ? "migrationPending" : "transcriptPending"] === false).toBe(true);
  for (let index = 0; index < 5; index++) {
    const blocked = (await db.doc(`mediaSourceReplacements/a-blocked-${index}`).get()).data();
    expect(kind === "promotions" ? blocked.state === "ready" : blocked[kind === "migrations" ? "migrationPending" : "transcriptPending"]).toBe(true);
  }
});


describe("replacement publication authorization", () => {
  it.each([false, true])("refuses a transcript edit whose file was replaced during its PUT (lost response: %s)", async lostResponse => {
    const request = transcriptContract.parseTranscriptRequest({ sourceId: source.id, assetId });
    const { job } = await transcriptJobs.requestTranscript({ firestore: db, source, request, actor, now: clock });
    const jobRef = db.doc(`${transcriptJobs.TRANSCRIPT_JOBS}/${job.id}`);
    await jobRef.update({ phase: "ready", active: false, totalSegments: 1, editRevision: 0, outputs: { "segments.json": "segments-v1" } });
    const segments = [{ speaker: "spk_0", startSeconds: 0, endSeconds: 1, text: "Hello.",
      words: [{ startSeconds: 0, endSeconds: 1, text: "Hello." }] }];
    const stored = new Map();
    let entered, release, puts = 0;
    const writing = new Promise(resolve => { entered = resolve; });
    const finish = new Promise(resolve => { release = resolve; });
    const client = new S3Client({ region: "us-east-2", maxAttempts: 1,
      credentials: { accessKeyId: "fixture", secretAccessKey: "fixture" }, requestHandler: { async handle(request) {
        if (request.method === "GET") return { response: { statusCode: 200, headers: {}, body: Readable.from([JSON.stringify(segments)]) } };
        if (request.method === "DELETE") { stored.delete(request.path); return { response: { statusCode: 204, headers: {}, body: Readable.from([]) } }; }
        expect(request.method).toBe("PUT");
        const index = puts++, chunks = []; for await (const chunk of request.body) chunks.push(Buffer.from(chunk));
        if (index === 0) { entered(); await finish; }
        stored.set(request.path, Buffer.concat(chunks));
        if (index === 0 && lostResponse) throw Object.assign(Error("fixture committed PUT response lost"), { code: "ECONNRESET" });
        return { response: { statusCode: 200, headers: { "x-amz-version-id": `edit-${index}` }, body: Readable.from([]) } };
      } } });
    const config = { source, bucket: "fixture-derived", region: "us-east-2", accountId: source.expectedBucketOwner,
      controlRoleArn: "arn:aws:iam::123456789012:role/fixture-control", dataRoleArn: "arn:aws:iam::123456789012:role/fixture-data" };
    const processor = transcriptProcessor.createVideoTranscriptProcessor(config, { firestore: db, s3: client });
    const handler = transcriptHandlers.createTranscriptHandler("edit", { firestore: db, registryFn: () => new Map([[source.id, source]]),
      configFn: () => config, processor, requirePrincipalFn: async () => actor, verifyAppCheckFn: async () => ({}), log: { warn() {} } });
    const body = { sourceId: source.id, assetId, transcriptId: job.id, revision: 0,
      segments: [{ index: 0, text: "Edited.", speaker: "spk_0" }], speakerNames: {} };
    const res = { statusCode: 200, set() {}, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } };
    const editing = handler({ method: "POST", body, rawBody: Buffer.from(JSON.stringify(body)), headers: { "content-type": "application/json" } }, res);
    try {
      await Promise.race([writing, editing.then(() => { throw Error(`Edit ended before PUT: ${JSON.stringify(res.body)}`); })]);
      await replace();
      release(); await editing;
      expect(res.statusCode).toBeGreaterThanOrEqual(400);
      expect((await jobRef.get()).data()).toMatchObject({ editRevision: 0, outputs: { "segments.json": "segments-v1" } });
    } finally { release(); await editing; client.destroy(); }
  });
  it.each(["srt", "vtt", "tsv", "avid", "premiere"])("gives no link to a %s export whose file was replaced while it was written", async format => {
    const request = transcriptContract.parseTranscriptRequest({ sourceId: source.id, assetId });
    const { job } = await transcriptJobs.requestTranscript({ firestore: db, source, request, actor, now: clock });
    const jobRef = db.doc(`${transcriptJobs.TRANSCRIPT_JOBS}/${job.id}`);
    await jobRef.update({ phase: "ready", active: false, totalSegments: 1, outputs: { "segments.json": "segments-v1" } });
    const segments = [{ speaker: "spk_0", startSeconds: 0, endSeconds: 1, text: "Hello.",
      words: [{ startSeconds: 0, endSeconds: 1, text: "Hello." }] }];
    let entered, release;
    const startedWriting = new Promise(resolve => { entered = resolve; });
    const mayFinish = new Promise(resolve => { release = resolve; });
    const client = new S3Client({ region: "us-east-2", maxAttempts: 1,
      credentials: { accessKeyId: "fixture", secretAccessKey: "fixture" },
      requestHandler: { async handle(request) {
        if (request.method === "GET") return { response: { statusCode: 200,
          headers: { "x-amz-version-id": "segments-v1" }, body: Readable.from([JSON.stringify(segments)]) } };
        expect(request.method).toBe("PUT");
        for await (const chunk of request.body) expect(chunk.length).toBeGreaterThan(0);
        entered(); await mayFinish;
        return { response: { statusCode: 200, headers: { "x-amz-version-id": "export-v1" }, body: Readable.from([]) } };
      } } });
    const config = { source, bucket: "fixture-derived", region: "us-east-2", accountId: source.expectedBucketOwner,
      controlRoleArn: "arn:aws:iam::123456789012:role/fixture-control", dataRoleArn: "arn:aws:iam::123456789012:role/fixture-data" };
    const processor = transcriptProcessor.createVideoTranscriptProcessor(config, { firestore: db, s3: client });
    const handler = transcriptHandlers.createTranscriptHandler("download", { firestore: db,
      registryFn: () => new Map([[source.id, source]]), configFn: () => config, processor,
      requirePrincipalFn: async () => actor, verifyAppCheckFn: async () => ({}), log: { warn() {} } });
    const body = { sourceId: source.id, assetId, transcriptId: job.id, format,
      ...(format === "avid" ? { frameRate: "30/1", frameOffset: 0 } : {}) };
    const res = { statusCode: 200, set() {}, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } };
    const download = handler({ method: "POST", body, rawBody: Buffer.from(JSON.stringify(body)), headers: { "content-type": "application/json" } }, res);
    try {
      await Promise.race([startedWriting, download.then(() => { throw Error(`Export ended before its write: ${JSON.stringify(res.body)}`); })]);
      await replace();
      release(); await download;
      expect(res.statusCode).toBe(404);
      expect(JSON.stringify(res.body)).not.toContain("https://");
    } finally { release(); await download; client.destroy(); }
  });
  it("owns cleanup before the first public write and releases only promoted URLs atomically", async () => {
    const providers = publicCopyProviders();
    try {
      await providers.seed((await assetRef().get()).data());
      await upload(); await processPreview();
      const media = providers.urls((await replacementRef().get()).data().candidate, 1);
      const requestRef = db.doc(`cmsPublicVideoWithdrawals/${assetId}`);
      const older = `https://media.njpbs.org/cms-media/video/${assetId}/${"a".repeat(64)}.mp4`;
      await requestRef.set({ revision: "older", urls: [older], nextAttemptAt: Date.now() });
      let checked = false;
      providers.beforeFirstPut(async () => {
        expect((await requestRef.get()).data().urls).toEqual(expect.arrayContaining([older, media.url, media.posterUrl]));
        await requestRef.update({ nextAttemptAt: 0 });
        await providers.recover(Date.now());
        expect((await requestRef.get()).data().urls).toContain(media.url);
        checked = true;
      });
      await promoteChosen(providers.prepareCopy);
      expect(checked).toBe(true);
      expect((await requestRef.get()).data().urls).toEqual([older]);
      await providers.recover();
      for (const url of [media.url, media.posterUrl]) expect(providers.publicObjects.has(new URL(url).pathname.slice(1))).toBe(true);
    } finally { providers.close(); }
  });
  it("withdraws a prepared public copy after a retry ends permanently before preparing again", async () => {
    const providers = publicCopyProviders();
    try {
      const original = (await assetRef().get()).data();
      const originalMedia = await providers.seed(original);
      await upload(); await processPreview();
      const candidateMedia = providers.urls((await replacementRef().get()).data().candidate, 1);
      await chooseNewFile(providers.prepareCopy);
      await expect(promote(async input => {
        const copy = await providers.prepareCopy(input);
        await db.doc(`cmsPublicVideos/${assetId}`).update({ "operation.id": "changed-copy-owner", "operation.expiresAt": 0 });
        return copy;
      })).rejects.toThrow(/public video copy changed/);
      expect((await replacementRef().get()).data().state).toBe("ready");
      await assetRef().delete();
      await expect(promote(providers.prepareCopy)).rejects.toMatchObject({ status: 404 });
      expect((await db.doc(`cmsPublicVideoWithdrawals/${assetId}`).get()).data()?.urls).toEqual(expect.arrayContaining([candidateMedia.url, candidateMedia.posterUrl]));
      await providers.recover();
      for (const url of [candidateMedia.url, candidateMedia.posterUrl]) expect(providers.publicObjects.has(new URL(url).pathname.slice(1))).toBe(false);
      for (const url of [originalMedia.url, originalMedia.posterUrl]) expect(providers.publicObjects.has(new URL(url).pathname.slice(1))).toBe(true);
      expect((await db.doc(`cmsPublicVideoWithdrawals/${assetId}`).get()).exists).toBe(false);
    } finally { providers.close(); }
  });
  it("withdraws a refused rollback's newly public copy while retaining its private file and current playback", async () => {
    const providers = publicCopyProviders();
    try {
      const original = (await assetRef().get()).data();
      const { current } = await replace();
      const previousId = (await replacementRef().get()).data().previousId;
      const currentMedia = await providers.seed(current), rollbackMedia = providers.urls(original, 1);
      expect((await call("rollback", { sourceId: source.id, assetId, expectedVersion: current.version, confirmed: true })).statusCode).toBe(200);
      await expect(promote(async input => {
        const copy = await providers.prepareCopy(input);
        await db.doc(`users/${actor.uid}`).update({ active: false });
        return copy;
      })).rejects.toMatchObject({ status: 403 });
      expect((await replacementRef().collection("versions").doc(previousId).get()).data()).toMatchObject({ state: "retained" });
      expect((await assetRef().get()).data().objectVersionId).toBe(current.objectVersionId);
      expect((await db.doc(`cmsPublicVideoWithdrawals/${assetId}`).get()).data()?.urls).toEqual(expect.arrayContaining([rollbackMedia.url, rollbackMedia.posterUrl]));
      await providers.recover();
      for (const url of [rollbackMedia.url, rollbackMedia.posterUrl]) expect(providers.publicObjects.has(new URL(url).pathname.slice(1))).toBe(false);
      for (const url of [currentMedia.url, currentMedia.posterUrl]) expect(providers.publicObjects.has(new URL(url).pathname.slice(1))).toBe(true);
    } finally { providers.close(); }
  });
  const scoped = section => ({ ...actor, principal: { id: actor.uid, grants: [{ role: "editor", sections: [section], registeredMediaSections: [section] }] } });
  async function scheduled(section) {
    await db.doc("cmsPosts/scheduled-use").set({ type: "post", status: "scheduled", section, blocks: [
      { id: "video", type: "video", visible: true, order: 0, data: { sourceId: source.id, assetId } }] });
  }
  it("permits a manager's private replacement but requires publish authority for scheduled uses", async () => {
    const manager = { ...actor, principal: { id: actor.uid, grants: [{ tier: "contributor" }] } };
    const first = await start({}, manager); expect(first.statusCode).toBe(200);
    await call("cancel", { sourceId: source.id, sessionId: first.body.upload.sessionId, version: 1 });
    await scheduled("news");
    expect((await start({}, manager)).statusCode).toBe(403);
    expect(calls.filter(call => call[0] === "start")).toHaveLength(1);
  });
  it("requires the actor's publish scope to cover every use", async () => {
    await scheduled("news");
    expect((await start({}, scoped("arts"))).statusCode).toBe(403);
    expect((await start({}, scoped("news"))).statusCode).toBe(200);
  });
  it("names a use that the actor may not publish", async () => {
    await scheduled("news");
    await db.doc("cmsPosts/scheduled-use").update({ title: "Budget vote" });
    expect((await start({}, scoped("arts"))).body.error).toBe(
      "This video is used in “Budget vote”, which you do not have permission to publish. Ask someone who can publish all of its uses to make this change.",
    );
    const use = (await db.doc("cmsPosts/scheduled-use").get()).data();
    await db.doc("cmsPosts/second-use").set({ ...use, title: "Council recap" });
    await db.doc("cmsPosts/arts-use").set({ ...use, section: "arts", title: "Gallery night" });
    const { error } = (await start({}, scoped("arts"))).body;
    expect(error).toMatch(/used in “(Budget vote|Council recap)” and 1 more, which/);
    expect(error).not.toContain("Gallery night");
  });
  const jobsFor = async objectVersionId => (await db.collection("mediaSourceTranscriptJobs").where("assetId", "==", assetId).get())
    .docs.map(row => row.data()).filter(job => job.sourceObjectVersionId === objectVersionId);
  const queueTranscript = (transcriptConfig, log) => runtime.processReplacement({ firestore: db, ref: replacementRef(), source, now: clock,
    transcriptConfig: () => transcriptConfig, log });
  it("requests no transcript for a new file when the video never had one", async () => {
    const { current } = await replace();
    expect(calls.filter(([kind]) => kind === "transcript")).toEqual([]);
    expect((await replacementRef().get()).data()).toMatchObject({ state: "complete", transcriptPending: false });
    expect(await jobsFor(current.objectVersionId)).toEqual([]);
  });
  it("makes the new file's transcript on the free worker first, with the paid backup and the settings of the transcript it replaces", async () => {
    const before = (await assetRef().get()).data();
    const { job } = await transcriptJobs.requestTranscript({ firestore: db, source, actor, now: clock, localEnabled: true,
      request: transcriptContract.parseTranscriptRequest({ sourceId: source.id, assetId, languageCode: "es-US", maxSpeakers: 3 }) });
    await db.doc(`mediaSourceTranscriptJobs/${job.id}`).update({ active: false, phase: "ready" });
    await db.doc("mediaSourceTranscriptJobs/older").set({ ...job, id: "older", languageCode: "en-US", active: false, phase: "ready", createdAt: "2020-01-01T00:00:00.000Z" });
    const sessionId = await upload(); await processPreview();
    await replacementRef().update({ state: "promoting" });
    await versions.promoteReplacement({ firestore: db, assetId, sessionId, now: clock });
    const current = (await assetRef().get()).data(); remember(current);
    expect(current.objectVersionId).not.toBe(before.objectVersionId);
    expect((await replacementRef().get()).data()).toMatchObject({ transcriptPending: true, transcriptSettings: { languageCode: "es-US", maxSpeakers: 3 } });

    const warn = vi.fn();
    await queueTranscript({ enabled: false, localEnabled: true }, { warn });
    expect(warn).toHaveBeenCalledWith("Replacement transcription waiting", { assetId, reason: "replacement_transcription_unavailable" });
    expect(await jobsFor(current.objectVersionId)).toEqual([]);

    await queueTranscript({ enabled: true, localEnabled: true });
    expect(await jobsFor(current.objectVersionId)).toEqual([expect.objectContaining({
      provider: "local", processingPolicy: "local-elevenlabs-amazon-v1", requestedAuthTime: actor.authTime, languageCode: "es-US", maxSpeakers: 3 })]);
    const [queued] = await jobsFor(current.objectVersionId);
    const queuedRef = db.doc(`mediaSourceTranscriptJobs/${queued.id}`);
    expect(await transcriptWorker.routeLocalFallback({ firestore: db, ref: queuedRef, source, fallbackEnabled: true, now: Date.parse(queued.createdAt) + 6 * 60_000 })).toBe(true);
    expect((await queuedRef.get()).data()).toMatchObject({ provider: "amazon-transcribe", paidFallbackState: "pending", active: true });
    // No station key is saved here, so the paid route goes to Amazon. A job without a sign-in time would stop instead.
    expect(await paidFallback.routePaidFallback({ firestore: db, ref: queuedRef, source, settings: { enabled: true, amazonFallbackEnabled: true },
      admit: vi.fn(), now: Date.parse(queued.createdAt) + 6 * 60_000 })).toBe(true);
    expect((await queuedRef.get()).data()).toMatchObject({ paidFallbackState: "amazon", active: true, phase: "pending" });
    expect((await replacementRef().get()).data()).toMatchObject({ transcriptPending: false, transcriptError: null });
  });
  it("clears the replaced file's waiting transcript when the previous file returns", async () => {
    const { current } = await replace();
    await replacementRef().update({ transcriptPending: true, transcriptError: "transcription_waiting" });
    expect((await call("rollback", { sourceId: source.id, assetId, expectedVersion: current.version, confirmed: true })).statusCode).toBe(200);
    await promote();
    expect((await replacementRef().get()).data()).toMatchObject({ lastAction: "rollback", transcriptPending: false, transcriptError: null });
    const status = await runtime.getReplacement({ firestore: db, request: { sourceId: source.id, assetId }, now: clock });
    expect(status).toMatchObject({ state: "complete", errorCode: null });
  });
  it.each(["publish authority", "inactive"])("ends a permanently refused promotion (%s), keeps its candidate private and admits an authorized retry", async reason => {
    const before = (await assetRef().get()).data();
    await upload(); await processPreview();
    const candidate = (await replacementRef().get()).data().candidate;
    if (reason === "publish authority") {
      await db.doc(`users/${actor.uid}`).set({ active: true, accessTier: "editor" });
      await scheduled("news");
    } else await db.doc(`users/${actor.uid}`).set({ active: false, accessTier: "admin" });
    await expect(promote()).rejects.toMatchObject({ status: 403 });
    expect((await assetRef().get()).data().objectVersionId).toBe(before.objectVersionId);
    expect((await replacementRef().get()).data()).toMatchObject({ state: "failed", errorCode: "replacement_permission_changed" });
    expect((await replacementRef().get()).data()).not.toHaveProperty("candidate");
    expect(await supersededVersions()).toEqual([expect.objectContaining({ binary: expect.objectContaining({ objectKey: candidate.objectKey }) })]);
    await db.doc(`users/${actor.uid}`).set({ active: true, accessTier: "admin" });
    expect((await start()).statusCode).toBe(200);
  });
  it("releases a refused rollback's previous version for retry and eventual expiry", async () => {
    const { current } = await replace();
    const previousId = (await replacementRef().get()).data().previousId;
    expect((await call("rollback", { sourceId: source.id, assetId, expectedVersion: current.version, confirmed: true })).statusCode).toBe(200);
    await db.doc(`users/${actor.uid}`).update({ active: false });
    await expect(promote()).rejects.toMatchObject({ status: 403 });
    expect((await replacementRef().get()).data()).toMatchObject({ state: "failed", previousId });
    expect((await replacementRef().get()).data()).not.toHaveProperty("rollbackPreviousId");
    expect((await replacementRef().collection("versions").doc(previousId).get()).data().state).toBe("retained");
    expect((await assetRef().get()).data().objectVersionId).toBe(current.objectVersionId);
    await db.doc(`users/${actor.uid}`).update({ active: true });
    expect((await call("rollback", { sourceId: source.id, assetId, expectedVersion: current.version, confirmed: true })).statusCode).toBe(200);
    expect((await promote()).objectVersionId).toBe("original-v1");
  });
  it("retires a ready candidate when its asset disappears", async () => {
    await upload(); await processPreview();
    const candidate = (await replacementRef().get()).data().candidate;
    await assetRef().delete();
    await expect(promote()).rejects.toMatchObject({ status: 404 });
    expect((await replacementRef().get()).data()).toMatchObject({ state: "failed", errorCode: "replacement_video_changed" });
    expect((await supersededVersions())[0].binary.objectKey).toBe(candidate.objectKey);
  });
});

describe("first-publication serialization", () => {
  it("cannot promote across a first public copy operation without a media record", async () => {
    const before = (await assetRef().get()).data();
    await upload(); await processPreview();
    const first = await publicVideo.acquirePublicVideoCopy({ firestore: db, assetId });
    expect((await db.doc(`cmsPublicVideos/${assetId}`).get()).data()).not.toHaveProperty("media");
    await expect(promote()).rejects.toThrow(/public video copy changed/);
    await expect(promote(runtime.preparePublicCopy)).rejects.toThrow(/public copy is changing/);
    expect((await assetRef().get()).data().objectVersionId).toBe(before.objectVersionId);
    await first.release();
    await promote(runtime.preparePublicCopy);
    expect((await assetRef().get()).data().objectVersionId).not.toBe(before.objectVersionId);
    expect((await db.doc(`cmsPublicVideos/${assetId}`).get()).exists).toBe(false);
    // A publisher that loaded v1 before promotion cannot acquire a slot later
    // and create an untracked public copy of the retired binary.
    await expect(publicVideo.acquirePublicVideoCopy({ firestore: db, assetId, asset: before })).rejects.toThrow(/video changed/);
    expect((await db.doc(`cmsPublicVideos/${assetId}`).get()).exists).toBe(false);
  });
});

describe("completed exports retain their independent seven-day lifecycle", () => {
  async function savedExport(scope = "clip", overrides = {}) {
    const request = clipContract.parseClipRequest({ sourceId: source.id, assetId,
      ...(scope === "source" ? { scope, format: "prores_mov", frameRateMode: "source" } : { inMs: 0, outMs: 1000 }) }, "request");
    const summary = await clips.requestClip({ firestore: db, source, actor, now: clock, request });
    const ref = db.doc(`${clipContract.CLIP_JOBS}/${summary.id}`);
    const job = (await ref.get()).data();
    const editor = scope === "source";
    const output = { objectKey: `outputs/clips/${job.id}/${job.attemptId}/${editor ? "prores.mov" : "preview.mp4"}`,
      objectVersionId: "saved-export", sizeBytes: video.length, mimeType: editor ? "video/quicktime" : "video/mp4",
      durationSeconds: editor ? 2 : 1, ...(editor ? { container: "quicktime", videoCodec: "prores", profile: "prores_422_hq",
        width: 1920, height: 1080, scanType: "progressive", frameRateNumerator: 30, frameRateDenominator: 1,
        sourceFrameRateNumerator: 30, sourceFrameRateDenominator: 1, conversionMethod: "none", timecodeMode: "embedded_or_zero_based",
        audioChannels: 2, audioTracks: 2, audioCodec: "pcm", audioSampleRate: 48000, audioBitDepth: 24,
        sourceStartSeconds: 0, sourceEndSeconds: 2, sourceFrameDurationSeconds: 1 / 30 } : {}) };
    await ref.update({ phase: "ready", active: false, output: clipContract.validateClipOutput(job, {
      id: job.id, attemptId: job.attemptId, [editor ? "prores" : "web"]: output }), ...overrides });
    return (await ref.get()).data();
  }
  it.each(["clip", "source"])("keeps a completed %s export and its history across replacement", async scope => {
    const saved = await savedExport(scope);
    expect((await clips.recentClips(db, source, { sourceId: source.id, assetId, scope }, actor, clock)).clips[0])
      .toMatchObject({ id: saved.id, matchesCurrentFile: true });
    await replace();
    const request = { sourceId: source.id, assetId, clipId: saved.id };
    expect((await clips.getClip(db, source, request, clock)).job.id).toBe(saved.id);
    const history = await clips.recentClips(db, source, { sourceId: source.id, assetId, scope }, actor, clock);
    expect(history.clips.map(job => job.id)).toEqual([saved.id]);
    expect(history.clips[0].matchesCurrentFile).toBe(false);
    expect((await clips.recentClips(db, source, { sourceId: source.id, assetId, scope }, { uid: "other" }, clock)).clips).toEqual([]);
    await expect(clips.getClip(db, { ...source, prefix: "other/" }, request, clock)).rejects.toMatchObject({ status: 404 });
    const expired = Date.parse(saved.expiresAt) + 1;
    await expect(clips.getClip(db, source, request, expired)).rejects.toMatchObject({ status: 404 });
    expect((await clips.recentClips(db, source, { sourceId: source.id, assetId, scope }, actor, expired)).clips).toEqual([]);
  });
  it("advances a bounded history cursor past expired old-version jobs", async () => {
    const saved = await savedExport();
    for (let index = 1; index <= 50; index++) {
      const job = { ...saved, inMs: index * 10, outMs: index * 10 + 500,
        requestedAt: new Date(clock + index * 1000).toISOString(), expiresAt: new Date(clock - 1).toISOString() };
      job.id = clipContract.clipIdentity(job);
      await db.doc(`${clipContract.CLIP_JOBS}/${job.id}`).set(job);
    }
    await replace();
    const request = { sourceId: source.id, assetId, scope: "clip" };
    const first = await clips.recentClips(db, source, request, actor, clock);
    expect(first.clips).toEqual([]); expect(first.nextCursor).toBeTruthy();
    const next = clipContract.parseClipRequest({ ...request, cursor: first.nextCursor }, "get");
    const second = await clips.recentClips(db, source, next, actor, clock);
    expect(second.clips.map(job => job.id)).toEqual([saved.id]); expect(second.nextCursor).toBeNull();
  });
  it.each(["clip", "source"])("downloads the exact completed %s export after replacement through the actual S3 SDK", async scope => {
    const saved = await savedExport(scope); await replace();
    const job = (await clips.getClip(db, source, { assetId, clipId: saved.id }, clock)).job;
    const client = new S3Client({ region: "us-east-2", credentials: { accessKeyId: "fixture", secretAccessKey: "fixture" },
      requestHandler: { async handle(request) {
        expect(request.method).toBe("HEAD"); expect(request.query.versionId).toBe("saved-export");
        return { response: { statusCode: 200, headers: { "x-amz-version-id": "saved-export", "content-length": String(video.length) }, body: Readable.from([]) } };
      } } });
    try {
      const access = await clips.clipRead({ region: "us-east-2", renditionBucket: "fixture-derived" }, source, job, clock, { client });
      expect(new URL(access.url).searchParams.get("versionId")).toBe("saved-export");
    } finally { client.destroy(); }
  });
  it("does not expose an unfinished, forged or different-asset export after replacement", async () => {
    const saved = await savedExport("clip", { phase: "running", active: true }); await replace();
    const request = { assetId, clipId: saved.id }, ref = db.doc(`${clipContract.CLIP_JOBS}/${saved.id}`);
    await expect(clips.getClip(db, source, request, clock)).rejects.toMatchObject({ status: 404 });
    await ref.update({ phase: "ready", active: false, sourceObjectKey: "shared/forged.mp4" });
    await expect(clips.getClip(db, source, request, clock)).rejects.toMatchObject({ status: 404 });
    await ref.set({ ...saved, phase: "ready", assetId: "other-asset" });
    await expect(clips.getClip(db, source, request, clock)).rejects.toMatchObject({ status: 404 });
  });
});


it("admits rollback after an abandoned upload expires while a live upload remains excluded", async () => {
  await replace();
  const pending = await start();
  expect(pending.statusCode).toBe(200);
  const current = (await assetRef().get()).data();
  expect((await call("rollback", { sourceId: source.id, assetId, expectedVersion: current.version, confirmed: true })).statusCode).toBe(409);
  clock = Date.parse(pending.body.upload.expiresAt);
  const restored = await call("rollback", { sourceId: source.id, assetId, expectedVersion: current.version, confirmed: true });
  expect(restored.statusCode).toBe(200);
  expect((await assetRef().get()).data().objectVersionId).toBe(current.objectVersionId);
  await promote();
  expect((await assetRef().get()).data().objectVersionId).toBe("original-v1");
});

it("preserves the last successful promotion history after a follow-up upload is cancelled", async () => {
  await replace();
  const pending = await start();
  expect(pending.statusCode).toBe(200);
  const { sessionId, version } = pending.body.upload;
  expect((await call("cancel", { sourceId: source.id, sessionId, version })).statusCode).toBe(200);
  const status = await runtime.getReplacement({ firestore: db, request: { sourceId: source.id, assetId }, now: clock });
  expect(status).toMatchObject({ lastAction: "replace", previousExpired: false, previous: { originalName: "original.mp4" } });
});

describe("a new viewing copy of the same original", () => {
  const request = async (overrides = {}, currentActor = actor) => viewingCopies.requestViewingCopy({ firestore: db, actor: currentActor, source,
    assetId, expectedVersion: (await assetRef().get()).data().version, now: clock, ...overrides });
  const record = async () => (await replacementRef().get()).data();
  const copies = async () => (await db.collection("mediaSourcePreviewJobs").where("assetId", "==", assetId).get()).docs;
  const attempt = asset => asset.rendition.attemptId;
  const rollback = async () => {
    const response = await call("rollback", { sourceId: source.id, assetId, expectedVersion: (await assetRef().get()).data().version, confirmed: true });
    expect(response.statusCode, JSON.stringify(response.body)).toBe(200);
    clock++; return promote();
  };
  async function renew() { await request(); await processPreview(); clock++; return promote(); }
  it("converts beside the current copy under its own job, then changes only the viewing copy", async () => {
    const before = (await assetRef().get()).data();
    const first = previewJob.pendingPreview(before, clock);
    await db.doc(`mediaSourcePreviewJobs/${first.id}`).set({ ...first, attemptId: attempt(before), phase: "ready", active: false });
    await request();
    const jobs = await copies();
    expect(jobs).toHaveLength(2);
    // The worker recomputes this id from the original and refuses any other.
    expect(new Set(jobs.map(row => row.data().id))).toEqual(new Set([renditions.sourceMediaRenditionId(before)]));
    expect((await db.doc(`mediaSourcePreviewJobs/${first.id}`).get()).data()).toMatchObject({ attemptId: attempt(before), phase: "ready" });
    await assetRef().update({ name: "Staff edit during conversion", version: 2 });
    await processPreview();
    expect((await assetRef().get()).data().rendition).toEqual(before.rendition);
    const after = await promote();
    expect(after).toMatchObject({ ...versions.binary(before), rendition: { state: "ready" }, name: "Staff edit during conversion", version: 3,
      replacement: { scope: "viewing_copy", state: "complete" } });
    expect(attempt(after)).not.toBe(attempt(before));
    const audits = (await db.collection("admin_logs").get()).docs.map(row => row.data());
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorUid: actor.uid, action: "media.video.viewing_copy.replace",
      before: { rendition: { attemptId: attempt(before) } }, after: { rendition: { attemptId: attempt(after) } } });
    expect(calls.filter(([kind]) => kind === "transcript")).toEqual([]);
  });



  it("a failed conversion changes nothing in use, frees its capacity and keeps its own record", async () => {
    const before = (await assetRef().get()).data();
    const request1 = transcriptContract.parseTranscriptRequest({ sourceId: source.id, assetId });
    const { job } = await transcriptJobs.requestTranscript({ firestore: db, source, request: request1, actor, now: clock });
    const jobRef = db.doc(`${transcriptJobs.TRANSCRIPT_JOBS}/${job.id}`);
    await jobRef.update({ phase: "ready", active: false });
    const transcript = (await jobRef.get()).data();
    for (let round = 0; round < 2; round++) {
      await request(); await processPreview("FAILED"); await promote();
    }
    expect((await assetRef().get()).data()).toEqual({ ...before, replacement: expect.objectContaining({ scope: "viewing_copy", state: "failed" }) });
    expect((await db.collection("mediaSourcePreviewJobs").where("active", "==", true).get()).empty).toBe(true);
    // Each failed attempt keeps its own record.
    expect(await supersededVersions()).toHaveLength(2);
    expect((await jobRef.get()).data()).toEqual(transcript);
    expect((await db.collection("admin_logs").where("action", "==", "media.video.viewing_copy.replace").get()).empty).toBe(true);
    await request();
  });

  describe("the alert to the person who asked", () => {
    const alerts = async (uid = actor.uid) => (await db.collection(`mediaAlerts/${uid}/alerts`).orderBy("createdAt").get()).docs.map(row => row.data());
    const alert = fields => ({ schemaVersion: 1, kind: "video_version", ref: { backend: "s3", sourceId: source.id, id: assetId },
      canonicalRef: `s3:${source.id}:${assetId}`, scope: "viewing_copy", restores: false, errorCode: null, actorUid: actor.uid,
      createdAt: expect.anything(), ...fields });

    it("comes once, when the new viewing copy is in use after other work ends", async () => {
      const { job } = await transcriptJobs.requestTranscript({ firestore: db, source, actor, now: clock,
        request: transcriptContract.parseTranscriptRequest({ sourceId: source.id, assetId }) });
      await request(); await processPreview(); await promote(); await promote();
      expect((await record()).errorCode).toBe("viewing_copy_in_use");
      expect(await alerts()).toEqual([]);
      await db.doc(`${transcriptJobs.TRANSCRIPT_JOBS}/${job.id}`).update({ active: false, phase: "ready" });
      await promote(); await promote();
      expect(await alerts()).toEqual([alert({ outcome: "in_use" })]);
    });

    it("does not come back after the person clears it and the background work runs again", async () => {
      const { sessionId } = await replace();
      expect(await alerts()).toEqual([alert({ outcome: "in_use", scope: "file" })]);
      const [row] = (await db.collection(`mediaAlerts/${actor.uid}/alerts`).get()).docs;
      await row.ref.delete();
      await promote(); await processPreview();
      await versions.promoteReplacement({ firestore: db, assetId, sessionId, now: clock });
      expect(await alerts()).toEqual([]);
    });

    it("comes once with the reason when the conversion fails", async () => {
      await request(); await processPreview("FAILED"); await processPreview("FAILED"); await promote();
      expect(await alerts()).toEqual([alert({ outcome: "failed", errorCode: "conversion_failed" })]);
    });

    it("waits through a retry, then says that the video changed or permission changed", async () => {
      await upload(); await processPreview();
      await expect(promote(async () => { throw new Error("offline"); })).rejects.toThrow("offline");
      expect(await alerts()).toEqual([]);
      await db.doc(`users/${actor.uid}`).update({ active: false });
      await expect(promote()).rejects.toMatchObject({ status: 403 });
      expect(await alerts()).toEqual([alert({ outcome: "failed", scope: "file", errorCode: "replacement_permission_changed" })]);
      await db.doc(`users/${actor.uid}`).update({ active: true });
      await request(); await assetRef().update({ objectVersionId: "changed-elsewhere" }); await processPreview();
      expect((await alerts()).at(-1)).toEqual(alert({ outcome: "failed", errorCode: "replacement_video_changed" }));
    });

    it("says when the version before it is in use again, and tells only the person who asked for that", async () => {
      await renew(); await rollback();
      expect(await alerts()).toEqual([alert({ outcome: "in_use" }), alert({ outcome: "in_use", restores: true })]);
    });

    it("says nothing about a video that was deleted meanwhile", async () => {
      await request(); await assetRef().update({ lifecycle: "deleted" }); await processPreview("FAILED");
      expect(await alerts()).toEqual([]);
    });
  });

  it("joins repeated and concurrent requests, and refuses a stale repeat after the switch", async () => {
    await Promise.all(Array.from({ length: 3 }, () => request({ expectedVersion: 1 })));
    await request({ expectedVersion: 1 });
    expect(await copies()).toHaveLength(1);
    expect((await start()).statusCode).toBe(409);
    await processPreview(); await promote();
    await expect(request({ expectedVersion: 1 })).rejects.toMatchObject({ status: 409 });
    expect(await copies()).toHaveLength(1);
  });

  it("refuses a request without permission, during a file replacement or at capacity", async () => {
    await expect(request({}, { ...actor, principal: { id: actor.uid, grants: [] } })).rejects.toMatchObject({ status: 403 });
    await start();
    await expect(request()).rejects.toMatchObject({ status: 409 });
    await replacementRef().delete();
    for (const row of await db.collection("mediaSourcePreviewJobs").listDocuments()) await row.delete();
    await Promise.all(Array.from({ length: 20 }, (_, index) => db.doc(`mediaSourcePreviewJobs/busy-${index}`).set({ active: true, actorUid: "other" })));
    await expect(request()).rejects.toMatchObject({ status: 503 });
    expect((await replacementRef().get()).exists).toBe(false);
  });

  describe("of a video without a ready copy", () => {
    const jobRef = async () => db.doc(`mediaSourcePreviewJobs/${previewJob.previewIdentity((await assetRef().get()).data())}`);
    /** The video as the last conversion left it, with the job of that conversion. */
    async function withoutCopy(phase, changes = {}) {
      const asset = (await assetRef().get()).data();
      const job = { ...previewJob.pendingPreview(asset, clock), actorUid: "uploader", phase, active: false, failures: 5, ...changes };
      await db.doc(`mediaSourcePreviewJobs/${job.id}`).set(job);
      await assetRef().update({ rendition: previewJob.renditionState(job, "failed", { errorCode: "processing_failed" }) });
      return job;
    }
    const workflowArn = "arn:aws:states:us-east-2:123456789012:stateMachine:fixture";
    /** Runs the minute tick until the conversion has started and ended. Returns the names of the conversions that it started. */
    async function convert({ alreadyStarted = false } = {}) {
      const started = [];
      const processor = previewProcessor.createVideoPreviewProcessor({ source, workflowArn }, {
        s3: { send: async () => ({ VersionId: "original-v1", ContentLength: video.length }) },
        client: { async send(command) {
          if (command.constructor.name === "StartExecutionCommand") {
            if (alreadyStarted) throw Object.assign(new Error("exists"), { name: "ExecutionAlreadyExists" });
            started.push(command.input.name);
            return {};
          }
          const job = (await (await jobRef()).get()).data(), prefix = `outputs/${job.id}/${job.attemptId}/`;
          return { status: "SUCCEEDED", output: JSON.stringify({ id: job.id, attemptId: job.attemptId,
            web: { objectKey: `${prefix}preview.mp4`, objectVersionId: "web-v2", sizeBytes: video.length, mimeType: "video/mp4", durationSeconds: 2 },
            poster: { objectKey: `${prefix}preview-poster.0000000.jpg`, objectVersionId: "poster-v2", sizeBytes: 4, mimeType: "image/jpeg" } }) };
        } },
      });
      for (let i = 0; i < 2; i++) await previews.processPreviewTick({ firestore: db, config: { source }, processor, now: () => clock });
      return started;
    }

    it("makes one after a conversion that failed, as a new attempt and without a version to restore", async () => {
      const failed = await withoutCopy("failed");
      expect(await request()).toMatchObject({ viewingCopy: { state: "processing" } });
      expect(await convert()).toHaveLength(1);
      const after = (await assetRef().get()).data();
      expect(after).toMatchObject({ version: 1, rendition: { state: "ready" } });
      expect(attempt(after)).not.toBe(failed.attemptId);
      expect(after).not.toHaveProperty("replacement");
      expect((await replacementRef().get()).exists).toBe(false);
      expect((await db.collection("admin_logs").get()).docs.map(row => row.data())).toEqual([expect.objectContaining({
        actorUid: actor.uid, action: "media.video.viewing_copy.request", before: { state: "failed" }, after: { attemptId: attempt(after) } })]);
    });

    it("makes one for a video that never had a conversion", async () => {
      await assetRef().update({ rendition: null });
      await request(); await convert();
      expect((await assetRef().get()).data().rendition.state).toBe("ready");
    });

    it.each(["running", "pending"])("finds a conversion that finished after its %s job gave up, without a second one", async (last) => {
      const job = await withoutCopy("needs_reconciliation");
      if (last === "running") await (await jobRef()).update({ executionArn: previewProcessor.executionArn(workflowArn, job) });
      await request();
      expect(await convert({ alreadyStarted: true })).toEqual([]);
      expect((await assetRef().get()).data().rendition).toMatchObject({ state: "ready", attemptId: job.attemptId });
    });

    it("finds the existing execution when staff retry a refused status check", async () => {
      const job = await withoutCopy("running");
      const executionArn = previewProcessor.executionArn(workflowArn, job);
      const ref = await jobRef();
      await ref.update({ active: true, executionArn });
      const check = previewProcessor.createVideoPreviewProcessor({ source, workflowArn }, {
        client: { send: async () => {
          throw Object.assign(new Error("denied"), { name: "AccessDeniedException", $metadata: { httpStatusCode: 403 } });
        } },
      });
      await previews.processPreviewTick({ firestore: db, config: { source }, processor: check, now: () => clock });
      expect((await ref.get()).data()).toMatchObject({
        active: false, phase: "needs_reconciliation", attemptId: job.attemptId, executionArn,
      });
      expect((await assetRef().get()).data().rendition).toMatchObject({ state: "failed", errorCode: "processing_failed" });
      await request({ firstCopy: true });
      expect(await convert()).toEqual([]);
      expect((await assetRef().get()).data().rendition).toMatchObject({ state: "ready", attemptId: job.attemptId });
    });

    it("joins repeated requests, and refuses one at capacity, of an old version or during a file replacement", async () => {
      await withoutCopy("failed");
      await expect(request({ expectedVersion: 99 })).rejects.toMatchObject({ status: 409 });
      await Promise.all([1, 2].map(index => db.doc(`mediaSourcePreviewJobs/busy-${index}`).set({ active: true, actorUid: actor.uid })));
      await expect(request()).rejects.toMatchObject({ status: 429 });
      for (const index of [1, 2]) await db.doc(`mediaSourcePreviewJobs/busy-${index}`).delete();
      await Promise.all(Array.from({ length: 3 }, () => request({ firstCopy: true })));
      expect(await convert()).toHaveLength(1);
      expect(await request({ firstCopy: true })).toMatchObject({ viewingCopy: { state: "ready" } });
      expect((await replacementRef().get()).exists).toBe(false);

      await withoutCopy("failed");
      expect((await start()).statusCode).toBe(200);
      await expect(request()).rejects.toMatchObject({ status: 409 });
    });
  });

  it.each(["transcript", "alignment", "clip"])("waits for a %s that started during the conversion, then switches", async kind => {
    const before = (await assetRef().get()).data();
    await request(); await processPreview();
    let ref;
    if (kind === "transcript") {
      const parsed = transcriptContract.parseTranscriptRequest({ sourceId: source.id, assetId });
      const { job } = await transcriptJobs.requestTranscript({ firestore: db, source, request: parsed, actor, now: clock });
      ref = db.doc(`${transcriptJobs.TRANSCRIPT_JOBS}/${job.id}`);
    } else if (kind === "clip") {
      const parsed = clipContract.parseClipRequest({ sourceId: source.id, assetId, inMs: 0, outMs: 1000 }, "request");
      const { id } = await clips.requestClip({ firestore: db, source, actor, now: clock, request: parsed });
      ref = db.doc(`${clipContract.CLIP_JOBS}/${id}`);
    } else {
      ref = db.doc("mediaSourceTranscriptAlignmentJobs/alignment");
      await ref.set({ assetId, active: true, phase: "running" });
    }
    const prepareCopy = vi.fn(async () => null);
    await promote(prepareCopy);
    const waiting = await replacementRef().get();
    expect(waiting.data()).toMatchObject({ state: "ready", errorCode: "viewing_copy_in_use" });
    await promote(prepareCopy);
    expect((await replacementRef().get()).updateTime.isEqual(waiting.updateTime)).toBe(true);
    expect(prepareCopy).not.toHaveBeenCalled();
    expect((await assetRef().get()).data().rendition).toEqual(before.rendition);
    await ref.update({ active: false, phase: "ready" });
    expect(attempt(await promote(prepareCopy))).not.toBe(attempt(before));
    expect(await record()).toMatchObject({ state: "complete" });
    expect(await record()).not.toHaveProperty("errorCode");
  });

  it("ends an automatic draft of the old copy, so staff do not wait", async () => {
    const before = (await assetRef().get()).data();
    await request(); await processPreview();
    const parsed = transcriptContract.parseTranscriptRequest({ sourceId: source.id, assetId });
    const { job } = await transcriptJobs.requestTranscript({ firestore: db, source, request: parsed, actor, now: clock });
    const ref = db.doc(`${transcriptJobs.TRANSCRIPT_JOBS}/${job.id}`);
    await ref.update({ automatic: true });
    expect(attempt(await promote())).not.toBe(attempt(before));
    expect(await record()).toMatchObject({ state: "complete" });
    expect((await ref.get()).data()).toMatchObject({ active: false, phase: "cancelled" });
  });

  it("does not switch when work starts while the public copy is prepared", async () => {
    const before = (await assetRef().get()).data();
    await request(); await processPreview();
    const parsed = transcriptContract.parseTranscriptRequest({ sourceId: source.id, assetId });
    let job;
    await expect(promote(async () => {
      ({ job } = await transcriptJobs.requestTranscript({ firestore: db, source, request: parsed, actor, now: clock }));
      return null;
    })).rejects.toThrow("viewing_copy_in_use");
    expect((await assetRef().get()).data().rendition).toEqual(before.rendition);
    expect(await record()).toMatchObject({ state: "ready", leaseUntil: 0 });
    await db.doc(`${transcriptJobs.TRANSCRIPT_JOBS}/${job.id}`).update({ active: false, phase: "ready" });
    expect(attempt(await promote())).not.toBe(attempt(before));
  });

  it("keeps saved transcripts readable and editable, and transcribes again from the new copy", async () => {
    const before = (await assetRef().get()).data();
    const parsed = transcriptContract.parseTranscriptRequest({ sourceId: source.id, assetId });
    const { job } = await transcriptJobs.requestTranscript({ firestore: db, source, request: parsed, actor, now: clock });
    const jobRef = db.doc(`${transcriptJobs.TRANSCRIPT_JOBS}/${job.id}`);
    await jobRef.update({ phase: "ready", active: false, editRevision: 3, speakerNames: { spk_0: "Host" } });
    const saved = (await jobRef.get()).data();
    const after = await renew();
    clock += versions.RETENTION_MS; await purge();
    expect((await jobRef.get()).data()).toEqual(saved);
    const read = await transcriptJobs.getTranscriptJob({ firestore: db, source, request: { ...parsed, transcriptId: job.id, languageCode: undefined, maxSpeakers: undefined }, renditionBucket: "fixture-derived" });
    expect(read.id).toBe(job.id);
    await transcriptJobs.commitTranscriptEdit({ firestore: db, source, actor, job: read, renditionBucket: "fixture-derived",
      request: { sourceId: source.id, assetId, transcriptId: job.id, revision: 3, segments: [], speakerNames: { spk_0: "Guest" } }, editedOutputs: {}, speakerNames: { spk_0: "Guest" } });
    expect((await jobRef.get()).data()).toMatchObject({ editRevision: 4, speakerNames: { spk_0: "Guest" } });
    const again = await transcriptJobs.requestTranscript({ firestore: db, source, actor, now: clock, localEnabled: true,
      request: transcriptContract.parseTranscriptRequest({ sourceId: source.id, assetId, provider: "local", newAttemptOf: job.id }) });
    expect(again).toMatchObject({ cached: false, job: { previousTranscriptId: job.id, input: { objectKey: after.rendition.web.objectKey } } });
    expect(job.input.objectKey).toBe(before.rendition.web.objectKey);
  });

  it("keeps clip downloads and the full export history", async () => {
    const make = async (inMs, changes) => {
      const parsed = clipContract.parseClipRequest({ sourceId: source.id, assetId, inMs, outMs: inMs + 1000 }, "request");
      const { id } = await clips.requestClip({ firestore: db, source, actor, now: clock, request: parsed });
      await db.doc(`${clipContract.CLIP_JOBS}/${id}`).update({ active: false, ...changes });
      clock++; return id;
    };
    const ready = await make(0, { phase: "ready" }), failed = await make(100, { phase: "failed" });
    await renew();
    const history = await clips.recentClips(db, source, { sourceId: source.id, assetId, scope: "clip" }, actor, clock);
    expect(history.clips.map(clip => [clip.id, clip.state, clip.matchesCurrentFile])).toEqual([[failed, "failed", true], [ready, "ready", true]]);
    expect((await clips.getClip(db, source, { assetId, clipId: ready }, clock)).job.id).toBe(ready);
    expect((await clipTranscripts.readTranscriptClip(db, source, { assetId, clipId: ready }, clock)).clip.id).toBe(ready);
    await replace();
    await expect(clipTranscripts.readTranscriptClip(db, source, { assetId, clipId: ready }, clock)).rejects.toMatchObject({ status: 404 });
  });

  it("moves the public copy with the switch and back with the rollback", async () => {
    const providers = publicCopyProviders();
    try {
      const before = (await assetRef().get()).data(), media = await providers.seed(before);
      const publicRecord = async () => (await db.doc(`cmsPublicVideos/${assetId}`).get()).data();
      await request(); await processPreview();
      expect((await publicRecord()).media).toEqual(media);
      const after = await promoteChosen(providers.prepareCopy);
      expect((await publicRecord()).webVersionId).toBe(after.rendition.web.objectVersionId);
      expect(providers.publicObjects.has(new URL(media.url).pathname.slice(1))).toBe(true);
      await promote(providers.prepareCopy);
      const response = await call("rollback", { sourceId: source.id, assetId, expectedVersion: after.version, confirmed: true });
      expect(response.statusCode, JSON.stringify(response.body)).toBe(200);
      clock++;
      expect(attempt(await promote(providers.prepareCopy))).toBe(attempt(before));
      expect((await publicRecord()).webVersionId).toBe(before.rendition.web.objectVersionId);
    } finally { providers.close(); }
  });

  it.each([false, true])("keeps the approved captions of the same original with pending withdrawal %s", async (pending) => {
    const providers = publicCopyProviders();
    try {
      const { objectKey, objectVersionId } = (await assetRef().get()).data(), media = await providers.seed((await assetRef().get()).data());
      const captions = [{ url: `https://media.njpbs.org/cms-media/video/${assetId}/${"d".repeat(64)}.vtt`, language: "en-US" }];
      const captionSources = { originalKey: objectKey, originalVersionId: objectVersionId,
        languages: { "en-US": { approvedAt: "2026-10-08T12:00:00.000Z" } } };
      const publicRef = db.doc(`cmsPublicVideos/${assetId}`);
      await publicRef.set({ schemaVersion: 1, media: { ...media, captions }, captionSources });
      const withdrawalRef = db.doc(`cmsPublicVideoWithdrawals/${assetId}`);
      await request(); await processPreview(); await promoteChosen(async (input) => {
        const copy = await providers.prepareCopy(input);
        if (pending) {
          const current = (await withdrawalRef.get()).data();
          await withdrawalRef.set(withdrawals.withdrawalRequest(current, captions.map(({ url }) => url), clock));
        }
        return copy;
      });
      const record = (await publicRef.get()).data();
      expect(record.media.url).not.toBe(media.url);
      expect(record).toMatchObject({ media: { captions }, captionSources });
      // Their addresses are in use, so neither the 14 days nor a withdrawal ends them.
      expect((await retiredCopies()).map(row => row.urls)).toEqual([[media.url, media.posterUrl]]);
      expect((await withdrawalRef.get()).data()?.urls ?? []).toEqual(pending ? [captions[0].url] : []);
    } finally { providers.close(); }
  });

  it("keeps a replaced file restorable: undo the viewing copy first, then the file", async () => {
    const original = (await assetRef().get()).data();
    const { current: replaced } = await replace(); clock++;
    const renewed = await renew();
    const status = () => runtime.getReplacement({ firestore: db, request: { sourceId: source.id, assetId }, now: clock });
    expect(await status()).toMatchObject({ scope: "viewing_copy", previous: { scope: "viewing_copy" } });
    expect(attempt(renewed)).not.toBe(attempt(replaced));
    expect(attempt(await rollback())).toBe(attempt(replaced));
    expect(await status()).toMatchObject({ previous: { scope: "file", originalName: original.originalName } });
    expect(await rollback()).toMatchObject(versions.binary(original));
    expect((await assetRef().get()).data().replacement).not.toHaveProperty("scope");
  });
});

describe("the public copy that a replacement leaves behind", () => {
  const video = (copy) => ({ id: "video", type: "video", visible: true, order: 0, data: { sourceId: source.id, assetId, public: copy } });
  const post = (copy, extra = {}) => ({ type: "post", status: "published", publiclyVisible: true, published: { sourceVersion: 1, blocks: [video(copy)] }, ...extra });
  const event = (before, after) => ({ data: { before: { data: () => before }, after: { data: () => after } } });
  const media = async () => (await db.doc(`cmsPublicVideos/${assetId}`).get()).data().media;
  const postRef = () => db.doc("cmsPosts/live-player");
  let providers;
  const served = copy => [copy.url, copy.posterUrl].map(url => providers.publicObjects.has(new URL(url).pathname.slice(1)));
  /** The page moves from one copy to the other, and the withdrawal owner hears of it. */
  async function move(from, to) { await postRef().set(post(to)); await providers.withdraw(event(post(from), post(to)), clock); }
  async function swap() {
    const from = await media();
    await upload(); await processPreview(); await promoteChosen(providers.prepareCopy);
    const to = await media();
    await move(from, to);
    return { from, to };
  }
  const alerts = async () => (await db.collection(notifications.STAFF_ACCESS_NOTIFICATION_COLLECTION).get()).docs.map(row => row.data());
  const expire = async () => { await purge(); clock += publicVideo.PUBLIC_VIDEO_OPERATION_MS; await providers.recover(clock); };
  beforeEach(async () => {
    providers = publicCopyProviders();
    await postRef().set(post(await providers.seed((await assetRef().get()).data())));
  });
  afterEach(() => providers.close());

  it("still plays for 14 days, then goes, and the private original stays", async () => {
    const original = (await assetRef().get()).data();
    const { from, to } = await swap();
    expect(await retiredCopies()).toEqual([{ assetId, urls: [from.url, from.posterUrl], expiresAt: clock + 14 * 86_400_000 }]);
    // The page no longer uses the old address, and no request waits for it.
    expect((await db.doc(`cmsPublicVideoWithdrawals/${assetId}`).get()).exists).toBe(false);
    const { expiresAt } = (await retiredCopies())[0];
    clock = expiresAt - 1; await expire();
    expect(served(from)).toEqual([true, true]);
    clock = expiresAt; await expire();
    expect(served(from)).toEqual([false, false]);
    expect(served(to)).toEqual([true, true]);
    expect(await retiredCopies()).toEqual([]);
    expect(await media()).toEqual(to);
    const { previousId } = (await replacementRef().get()).data();
    expect((await replacementRef().collection("versions").doc(previousId).get()).data().binary.objectKey).toBe(original.objectKey);
    const audit = (await db.collection("admin_logs").where("action", "==", "media.video.public_copy.expire").get()).docs;
    expect(audit.map(row => row.data().target)).toEqual([`mediaSourceAssets/${assetId}`]);
  });
  it("keeps the captions of a replaced copy for the same 14 days, and the new file starts without them", async () => {
    const url = `https://media.njpbs.org/cms-media/video/${assetId}/${"d".repeat(64)}.vtt`;
    const stored = () => providers.publicObjects.has(new URL(url).pathname.slice(1));
    providers.publicObjects.set(new URL(url).pathname.slice(1), Buffer.from("WEBVTT"));
    await db.doc(`cmsPublicVideos/${assetId}`).update({ "media.captions": [{ url, language: "en-US" }] });
    await postRef().set(post(await media()));
    const { from, to } = await swap();
    expect(to.captions).toBeUndefined();
    // The caption worker looks for approvals of the file that is public now.
    expect((await db.doc(`cmsPublicVideoCaptions/${assetId}`).get()).data()).toMatchObject({ compare: true });
    const [{ urls, expiresAt }] = await retiredCopies();
    expect(urls).toEqual([from.url, from.posterUrl, url]);
    clock = expiresAt - 1; await expire();
    expect([stored(), ...served(from)]).toEqual([true, true, true]);
    clock = expiresAt; await expire();
    expect([stored(), ...served(from), ...served(to)]).toEqual([false, false, false, true, true]);
  });

  it("gives each swap its own 14 days, also when the previous file comes back", async () => {
    const first = await swap(); clock += 86_400_000;
    const response = await call("rollback", { sourceId: source.id, assetId, expectedVersion: 2, confirmed: true });
    expect(response.statusCode, JSON.stringify(response.body)).toBe(200);
    await promote(providers.prepareCopy);
    const restored = await media();
    await move(first.to, restored);
    expect((await retiredCopies()).map(row => row.urls[0])).toEqual([first.from.url, first.to.url]);
    clock += 13 * 86_400_000; await expire();
    expect([first.from, first.to, restored].map(copy => served(copy)[0])).toEqual([false, true, true]);
    clock += 86_400_000; await expire();
    expect([first.to, restored].map(copy => served(copy)[0])).toEqual([false, true]);
  });
  it("goes at once with the current copy when staff take the video off every page", async () => {
    const { from, to } = await swap();
    const hidden = post(to, { status: "draft", publiclyVisible: false });
    await postRef().set(hidden);
    await providers.withdraw(event(post(to), hidden), clock);
    expect([served(from), served(to)]).toEqual([[false, false], [false, false]]);
  });
  it("goes at once when staff cancel the schedule of a video that was never live", async () => {
    const scheduled = { type: "post", status: "scheduled", blocks: [{ ...video(), data: { sourceId: source.id, assetId } }] };
    await postRef().set(scheduled);
    const from = await media();
    await upload(); await processPreview(); await promoteChosen(providers.prepareCopy);
    expect((await media()).url).not.toBe(from.url);
    expect(served(from)).toEqual([true, true]);
    const canceled = { ...scheduled, status: "draft" };
    await postRef().set(canceled);
    await providers.withdraw(event(scheduled, canceled), clock);
    expect(served(from)).toEqual([false, false]);
  });
  it("stays while another page still shows the video, and while a page still plays the old address", async () => {
    const { from, to } = await swap();
    await db.doc("cmsPages/about").set(post(from));
    await postRef().delete();
    await providers.withdraw(event(post(to), undefined), clock);
    expect(served(from)).toEqual([true, true]);
    clock += 14 * 86_400_000; await expire();
    expect(served(from)).toEqual([true, true]);
    await db.doc("cmsPages/about").delete();
    clock += 86_400_000; await expire();
    expect(served(from)).toEqual([false, false]);
  });
  it.each([
    ["a Program link", "cmsPosts/program", url => ({ type: "program", status: "published", publiclyVisible: true, published: { metadata: { type: "program", watchUrl: url } } })],
    ["a scheduled newsletter", "cmsPosts/newsletter", url => ({ type: "newsletter", status: "scheduled", signupUrl: url })],
    ["the homepage", "cmsPages/home", url => ({ status: "published", published: { blocks: [{ type: "cta", data: { href: url } }] } })],
    ["the shared story links", "cmsSettings/story-ctas", url => ({ links: [{ href: url }] })],
  ])("waits a day at a time while %s has the address", async (_name, path, record) => {
    const { from } = await swap();
    await db.doc(path).set(record(from.url));
    clock += 14 * 86_400_000; await expire();
    expect(served(from)).toEqual([true, true]);
    expect((await retiredCopies())[0].expiresAt).toBe(clock + 86_400_000);
    expect((await db.doc(`cmsPublicVideoWithdrawals/${assetId}`).get()).exists).toBe(false);
    await db.doc(path).delete();
    clock += 86_400_000; await expire();
    expect(served(from)).toEqual([false, false]);
  });
  it("stays when staff add the address after the 14 days ended and before the deletion", async () => {
    const { from } = await swap();
    clock += 14 * 86_400_000; await purge();
    await db.doc("cmsPosts/program").set({ type: "program", status: "published", publiclyVisible: true, published: { watchUrl: from.url } });
    clock += publicVideo.PUBLIC_VIDEO_OPERATION_MS; await providers.recover(clock);
    expect(served(from)).toEqual([true, true]);
    expect((await retiredCopies()).map(row => row.expiresAt)).toEqual([clock + 86_400_000]);
  });
  it("finds an address in each record that changed between the scan and the claim", async () => {
    const url = "https://media.njpbs.org/cms-media/video/old.mp4";
    const inUse = scan => db.runTransaction(transaction => writtenAddresses.addressesInUse({ firestore: db, transaction, scan }));
    await db.doc("cmsPages/about").set({ status: "published", published: { blocks: [] } });
    const scan = await writtenAddresses.scanAddresses(db, [url]);
    await db.doc("cmsPages/about").set({ status: "published", published: { blocks: [{ type: "text" }] } });
    expect(await inUse(scan)).toEqual([]);
    for (const [path, record] of [["cmsPages/about", { status: "published", published: { blocks: [{ href: url }] } }],
      ["cmsPosts/new-newsletter", { type: "newsletter", status: "scheduled", href: url }], ["cmsSettings/story-ctas", { href: url }]]) {
      await db.doc(path).set(record);
      expect(await inUse(scan)).toEqual([{ path, title: null, urls: [url] }]);
      // A record that loses the address after its scan no longer holds the copy.
      const linked = await writtenAddresses.scanAddresses(db, [url]);
      expect(await inUse(linked)).toHaveLength(1);
      await db.doc(path).update({ published: { blocks: [] }, href: null });
      expect(await inUse(linked)).toEqual([]);
      await db.doc(path).delete();
      expect(await inUse(linked)).toEqual([]);
    }
  });
  it("tells the fleet coordinator once which records still use the address", async () => {
    const { from } = await swap();
    await db.doc("cmsPages/about").set({ title: "About us", status: "published", published: { blocks: [{ type: "cta", data: { href: from.url } }] } });
    clock += 14 * 86_400_000; await expire();
    clock += 86_400_000; await expire();
    expect(served(from)).toEqual([true, true]);
    const [alert, ...others] = await alerts();
    expect(others).toEqual([]);
    expect(alert).toMatchObject({ reason: "linked", assetId, places: [{ path: "cmsPages/about", title: "About us" }], placeCount: 1, state: "for_coordinator" });
  });
  it("tells the coordinator once when a deletion has failed for an hour", async () => {
    await swap();
    clock += 14 * 86_400_000; await purge();
    const fail = async () => { clock += publicVideo.PUBLIC_VIDEO_OPERATION_MS; await providers.recover(clock, async () => Response.json({ success: false })); };
    for (let attempt = 0; attempt < 4; attempt++) await fail();
    expect(await alerts()).toEqual([]);
    await fail(); await fail();
    const rows = await alerts();
    expect(rows).toMatchObject([{ reason: "failing", assetId, stage: "purge", places: [], state: "for_coordinator" }]);
    clock += publicVideo.PUBLIC_VIDEO_OPERATION_MS; await providers.recover(clock);
    expect((await db.doc(`cmsPublicVideoWithdrawals/${assetId}`).get()).exists).toBe(false);
  });
  it("gives the public-copy slot back at once when a deletion fails", async () => {
    const { from } = await swap();
    clock += 14 * 86_400_000; await purge();
    clock += publicVideo.PUBLIC_VIDEO_OPERATION_MS; await providers.recover(clock, async () => Response.json({ success: false }));
    const record = (await db.doc(`cmsPublicVideos/${assetId}`).get()).data();
    expect(record.operation).toBeUndefined();
    expect(record.pendingWithdrawalUrls).toEqual([from.url, from.posterUrl]);
    const copy = await publicVideo.acquirePublicVideoCopy({ firestore: db, assetId, now: clock });
    expect(copy.pendingWithdrawalUrls).toEqual([from.url, from.posterUrl]);
    await copy.release();
  });
  it("keeps a linked copy when staff take the video off every page inside the 14 days", async () => {
    const { from, to } = await swap();
    const { expiresAt } = (await retiredCopies())[0];
    await db.doc("cmsSettings/story-ctas").set({ links: [{ href: from.url }] });
    const hidden = post(to, { status: "draft", publiclyVisible: false });
    await postRef().set(hidden);
    await providers.withdraw(event(post(to), hidden), clock);
    expect([served(from), served(to)]).toEqual([[true, true], [false, false]]);
    expect((await retiredCopies())[0].expiresAt).toBe(expiresAt);
    expect(await alerts()).toEqual([]);
    await db.doc("cmsSettings/story-ctas").delete();
    clock = expiresAt; await expire();
    expect(served(from)).toEqual([false, false]);
  });
  it("goes at once after its 14 days in a dry run when staff take the video off every page", async () => {
    const { from, to } = await swap();
    clock += 20 * 86_400_000;
    const hidden = post(to, { status: "draft", publiclyVisible: false });
    await postRef().set(hidden);
    await providers.withdraw(event(post(to), hidden), clock);
    expect([served(from), served(to)]).toEqual([[false, false], [false, false]]);
  });
  it("keeps its record until the deletion is proven, then writes one audit entry", async () => {
    const { from } = await swap();
    const audit = async () => (await db.collection("admin_logs").where("action", "==", "media.video.public_copy.expire").get()).size;
    clock += 14 * 86_400_000; await purge();
    clock += publicVideo.PUBLIC_VIDEO_OPERATION_MS; await providers.recover(clock, async () => Response.json({ success: false }));
    expect([await retiredCopies(), await audit()]).toEqual([[{ assetId, urls: [from.url, from.posterUrl], expiresAt: null }], 0]);
    clock += publicVideo.PUBLIC_VIDEO_OPERATION_MS; await providers.recover(clock);
    expect([await retiredCopies(), await audit()]).toEqual([[], 1]);
    expect(served(from)).toEqual([false, false]);
  });
  it("ignores the address in a draft, a deleted record and the history of a settled publication", async () => {
    const { from, to } = await swap();
    await postRef().set(post(to, { published: { sourceVersion: 1, blocks: [video(to)], previousVideoCopies: [{ assetId, url: from.url }] } }));
    await db.doc("cmsPosts/draft").set({ status: "draft", note: from.url });
    await db.doc("cmsPosts/deleted").set({ status: "scheduled", deleted: true, note: from.url });
    clock += 14 * 86_400_000; await expire();
    expect(served(from)).toEqual([false, false]);
  });
  it("reports each due copy once in a dry run and changes nothing", async () => {
    const { from } = await swap(); clock += 14 * 86_400_000;
    const rows = await retiredCopies(), reported = [];
    const tick = dryRun => runtime.processReplacements({ firestore: db, source, now: clock, dryRun, log: { warn() {}, info: (_message, row) => reported.push(row.assetId) } });
    await tick(true); await tick(true);
    expect(reported).toEqual([assetId]);
    expect(await retiredCopies()).toEqual(rows);
    expect(served(from)).toEqual([true, true]);
    await tick(false);
    expect((await retiredCopies()).map(row => row.expiresAt)).toEqual([null]);
    expect((await db.doc(`cmsPublicVideoWithdrawals/${assetId}`).get()).data().urls).toEqual([from.url, from.posterUrl]);
  });
});

describe("the choice before a new file of a public video goes into use", () => {
  let providers, before, current;
  const record = async () => (await replacementRef().get()).data();
  const publicRecord = async () => (await db.doc(`cmsPublicVideos/${assetId}`).get()).data();
  const alerts = async (uid = actor.uid) => (await db.collection(`mediaAlerts/${uid}/alerts`).get()).docs.map(row => row.data());
  const status = () => runtime.getReplacement({ firestore: db, request: { sourceId: source.id, assetId }, now: clock });
  const colleague = { ...actor, uid: "choosing-colleague", email: "colleague@example.test", displayName: "Colleague" };
  const viewer = { ...actor, principal: { id: actor.uid, grants: [] } };
  beforeEach(async () => {
    providers = publicCopyProviders();
    before = (await assetRef().get()).data();
    current = await providers.seed(before);
    await db.doc(`users/${colleague.uid}`).set({ active: true, accessTier: "admin" });
  });
  afterEach(() => providers.close());
  async function wait(kind = "file") {
    if (kind === "file") await upload();
    else await viewingCopies.requestViewingCopy({ firestore: db, actor, source, assetId, expectedVersion: 1, now: clock });
    await processPreview(); await promote(providers.prepareCopy); clock++;
  }
  /** The media read endpoint, with only the storage signer supplied. */
  async function watch(body = {}, currentActor = actor, afterSign = async () => {}, read = undefined) {
    const signed = [];
    const handler = sourceMedia.createCmsCreateSourceMediaReadHandler({ firestore: db, requirePrincipalFn: async () => currentActor,
      registryFn: () => new Map([[source.id, source]]), authorizeFn: async () => true, log: { error() {} },
      createReadFn: read ?? (async (_source, asset) => { signed.push(asset); await afterSign(); return { url: "https://signed.example.test/file" }; }) });
    const res = { statusCode: 200, set() {}, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } };
    await handler({ method: "POST", headers: { "content-type": "application/json" },
      body: { sourceId: source.id, assetId, action: "preview", replacementId: (await record()).sessionId, ...body } }, res);
    return { res, signed };
  }

  it.each(["file", "viewing_copy"])("keeps the current copy for readers until staff choose the new %s", async kind => {
    await wait(kind); await promote(providers.prepareCopy);
    const waiting = await record();
    expect(waiting).toMatchObject({ state: "review", leaseUntil: 0 });
    const asset = (await assetRef().get()).data();
    expect(versions.binary(asset)).toEqual(versions.binary(before));
    expect(sourceContract.parseSourceMediaAsset(assetId, asset).replacement).toMatchObject({ state: "review", requestedBy: "Editor" });
    expect(await publicRecord()).toMatchObject({ media: current });
    expect(providers.publicObjects.size).toBe(2);
    expect(await retiredCopies()).toEqual([]);
    expect(await status()).toMatchObject({ state: "review", scope: kind, candidate: { id: waiting.sessionId, originalName: waiting.candidate.originalName } });
    expect(await alerts()).toEqual([expect.objectContaining({ kind: "video_version", outcome: "review", scope: kind })]);
    // Another replacement or viewing copy waits for this choice.
    expect((await start()).statusCode).toBe(409);

    expect((await choose("use")).statusCode).toBe(200);
    expect((await choose("use")).statusCode).toBe(200);
    const promoted = await promote(providers.prepareCopy);
    expect(promoted.rendition.web).toEqual(waiting.candidate.rendition.web);
    expect((await publicRecord()).media.url).not.toBe(current.url);
    expect(await status()).toMatchObject({ state: "complete", candidate: null });
    expect(await alerts()).toEqual([expect.objectContaining({ outcome: "in_use" })]);
  });
  it("puts the new file of a private video into use at once", async () => {
    await db.doc(`cmsPublicVideos/${assetId}`).update({ revoked: true });
    await wait();
    expect(await record()).toMatchObject({ state: "complete" });
  });
  it("asks when the video becomes public while its new file is being put into use", async () => {
    await db.doc(`cmsPublicVideos/${assetId}`).delete();
    await upload(); await processPreview();
    await promote(async input => { await providers.seed(before); return providers.prepareCopy(input); });
    expect(await record()).toMatchObject({ state: "review" });
    expect(await publicRecord()).toMatchObject({ media: current });
    expect((await publicRecord()).operation).toBeUndefined();
    // The file that nobody chose was never copied to a public address.
    expect(providers.publicObjects.size).toBe(2);
    expect((await db.doc(`cmsPublicVideoWithdrawals/${assetId}`).get()).exists).toBe(false);
  });
  it("lets a colleague choose, checks their permission, and tells the person who asked", async () => {
    await wait();
    expect((await choose("use", viewer)).statusCode).toBe(403);
    expect((await choose("discard", viewer)).statusCode).toBe(403);
    const manager = { ...actor, principal: { id: actor.uid, grants: [{ role: "editor", sections: ["news"], registeredMediaSections: ["news"] }] } };
    await db.doc("cmsPosts/other-section").set({ type: "post", status: "scheduled", section: "sports", title: "Final score",
      blocks: [{ type: "video", visible: true, order: 0, data: { sourceId: source.id, assetId } }] });
    const refused = await choose("use", manager);
    expect(refused.statusCode).toBe(403);
    expect(await record()).toMatchObject({ state: "review" });
    expect((await choose("use", colleague)).statusCode).toBe(200);
    await promote(providers.prepareCopy);
    expect(await alerts()).toEqual([expect.objectContaining({ outcome: "in_use", actorUid: colleague.uid })]);
    expect(await alerts(colleague.uid)).toEqual([]);
    const audit = (await db.collection("admin_logs").where("action", "==", "media.video.replace").get()).docs;
    expect(audit.map(row => row.data().actorUid)).toEqual([colleague.uid]);
  });
  it.each(["file", "viewing_copy"])("discards a new %s, keeps its private file and frees the video for another one", async kind => {
    await wait(kind);
    const { sessionId, candidate } = await record();
    expect((await choose("discard", colleague)).statusCode).toBe(200);
    expect((await choose("discard", colleague)).statusCode).toBe(200);
    expect(await record()).toMatchObject({ state: "canceled" });
    expect(await record()).not.toHaveProperty("candidate");
    const asset = (await assetRef().get()).data();
    expect(asset).not.toHaveProperty("replacement");
    expect(versions.binary(asset)).toEqual(versions.binary(before));
    expect((await supersededVersions()).map(row => row.binary)).toEqual([candidate]);
    expect(await alerts()).toEqual([]);
    const action = kind === "file" ? "media.video.discard" : "media.video.viewing_copy.discard";
    expect((await db.collection("admin_logs").where("action", "==", action).get()).docs.map(row => row.data().actorUid)).toEqual([colleague.uid]);
    expect((await status()).history[0]).toMatchObject({ action: "discard", by: "Colleague" });
    expect((await choose("use", actor, { replacementId: sessionId })).statusCode).toBe(409);
    await promote(providers.prepareCopy);
    expect(await publicRecord()).toMatchObject({ media: current });
    expect((await start()).statusCode).toBe(200);
  });
  it("refuses a choice that names another file", async () => {
    await wait();
    expect((await choose("use", actor, { replacementId: randomUUID() })).statusCode).toBe(409);
    expect((await choose("keep")).statusCode).toBe(400);
    expect(await record()).toMatchObject({ state: "review" });
  });
  it("restores the previous file without another choice", async () => {
    await upload(); await processPreview(); await promoteChosen(providers.prepareCopy); clock++;
    expect((await call("rollback", { sourceId: source.id, assetId, expectedVersion: 2, confirmed: true }, colleague)).statusCode).toBe(200);
    expect(versions.binary(await promote(providers.prepareCopy))).toMatchObject({ objectKey: before.objectKey });
    expect(await alerts()).toEqual([expect.objectContaining({ outcome: "in_use", restores: false })]);
    expect(await alerts(colleague.uid)).toEqual([expect.objectContaining({ outcome: "in_use", restores: true })]);
  });
  it("signs a preview of the waiting file only for people who can replace it", async () => {
    await wait();
    const { candidate } = await record();
    const { res, signed } = await watch();
    expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
    expect(signed[0].rendition.web).toEqual(candidate.rendition.web);
    expect((await watch({ replacementId: undefined })).signed[0].rendition.web).toEqual(before.rendition.web);
    for (const refused of [await watch({}, viewer), await watch({ action: "download" }), await watch({ replacementId: randomUUID() })]) {
      expect([400, 403, 404]).toContain(refused.res.statusCode);
      expect(refused.signed).toEqual([]);
    }
    // Without its viewing copy, the waiting version never plays as its browser-ready original.
    const storage = missing => s3MediaSource.createS3MediaSourceReader({ renditionBucket: "fixture-derived", renditionExpectedBucketOwner: source.expectedBucketOwner, region: "us-east-2" }, {
      getSignedUrlFn: async (_client, command) => `https://signed.example.test/${command.input.Key}`,
      S3ClientCtor: class { async send({ input }) {
        if (missing && input.Key === candidate.rendition.web.objectKey) throw Object.assign(Error("missing"), { name: "NotFound", $metadata: { httpStatusCode: 404 } });
        return { VersionId: input.VersionId, ContentLength: video.length };
      } },
    });
    const play = async missing => (await watch({}, actor, undefined, storage(missing))).res;
    expect((await play(false)).body.access.url).toContain(candidate.rendition.web.objectKey);
    expect((await play(true)).statusCode).toBeGreaterThanOrEqual(400);
    // A choice during signing keeps the link back.
    expect((await watch({}, actor, () => choose("discard"))).res.statusCode).toBe(404);
  });
});
