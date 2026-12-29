import { isolatedFirestore } from "../helpers/emulator-firestore.js";
import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import captionsModule from "../../functions/lib/public-video-captions.js";
import captionFiles from "../../functions/lib/transcript-captions.js";
import jobs from "../../functions/lib/video-transcript-job.js";
import renditions from "../../functions/lib/source-media-rendition.js";
import withdrawal from "../../functions/lib/public-video-withdrawal.js";
import publicVideo from "../../functions/lib/public-video.js";

const { CAPTION_MARKS, markCaptions, createPublicCaptionHandler } = captionsModule;
const firestore = isolatedFirestore("public-video-captions.test.js");
const ORIGIN = "https://media.njpbs.org";
const HASH = /^https:\/\/media\.njpbs\.org\/cms-media\/video\/[^/]+\/[0-9a-f]{64}\.vtt$/;
const passages = text => [{ text, speaker: "spk_0", startSeconds: 1, endSeconds: 3 }];
let assetId, asset, media, objects, transcripts, log, migrate, r2;

const ref = collection => firestore.collection(collection).doc(assetId);
const publicRecord = async () => (await ref("cmsPublicVideos").get()).data();
const mark = async () => (await ref(CAPTION_MARKS).get()).data();
const withdrawn = async () => (await ref(withdrawal.REQUEST_COLLECTION).get()).data()?.urls ?? [];
const setMark = () => firestore.runTransaction(async transaction => markCaptions({ firestore, transaction, assetId }));
const jobRef = id => firestore.collection(jobs.TRANSCRIPT_JOBS).doc(`${id}-${assetId}`);

/** Stores one approved transcript as the approval endpoint does, with its mark. */
async function approve(text, { id = "english", languageCode = "en-US", approvedAt = new Date().toISOString(), ...job } = {}) {
  const segments = passages(text);
  transcripts.set(`${id}-${assetId}`, segments);
  await jobRef(id).set({ assetId, sourceId: asset.sourceId, sourceObjectKey: asset.objectKey,
    sourceObjectVersionId: asset.objectVersionId, sourceSizeBytes: asset.sizeBytes, languageCode, phase: "ready",
    captionApproval: { contentHash: captionFiles.captionVersion(segments, {}), approvedAt, approvedBy: "staff" }, ...job });
  await setMark();
}

const work = async (options = {}, { revision, previous } = {}) => {
  const next = revision ?? (await mark())?.revision;
  return createPublicCaptionHandler({ firestore, log, publicOrigin: ORIGIN, r2, migrate,
    readTranscript: async job => transcripts.get(job.id), ...options })({
    params: { assetId },
    data: { before: { data: () => ({ revision: previous }) }, after: { data: () => ({ revision: next }) } },
  });
};

beforeEach(async () => {
  for (const { ref: old } of (await firestore.collection(CAPTION_MARKS).get()).docs) await old.delete();
  const id = randomUUID();
  assetId = `asset-${id}`;
  asset = { sourceId: "video-library", lifecycle: "active", name: "Meeting.mov", originalName: "Meeting.mov",
    nameSort: "meeting.mov", updatedAtSort: "2026-10-08T12:00:00.000Z", kind: "video", mimeType: "video/quicktime",
    sizeBytes: 128, objectKey: `objects/${id}.mov`, objectVersionId: "original-v1", preview: "download_only",
    rightsStatus: "complete", license: "Station owned", credit: "NJ PBS", tags: [], version: 1 };
  const prefix = renditions.sourceMediaRenditionOutputPrefix({ id: assetId, ...asset }, "attempt-1");
  asset.rendition = { schemaVersion: 1, state: "ready", attemptId: "attempt-1", sourceObjectKey: asset.objectKey,
    sourceObjectVersionId: asset.objectVersionId, sourceSizeBytes: asset.sizeBytes, updatedAt: "2026-10-08T12:00:00.000Z",
    web: { objectKey: `${prefix}preview.mp4`, objectVersionId: "web-v1", sizeBytes: 16, mimeType: "video/mp4",
      width: 1280, height: 720, durationSeconds: 1 },
    poster: { objectKey: `${prefix}preview-poster.0000000.jpg`, objectVersionId: "poster-v1", sizeBytes: 8,
      mimeType: "image/jpeg" } };
  const keys = publicVideo.publicVideoKeys(assetId, asset.rendition.web, asset.rendition.poster);
  media = { url: `${ORIGIN}/${keys.video}`, posterUrl: `${ORIGIN}/${keys.poster}`,
    mimeType: "video/mp4", width: 1280, height: 720, durationSeconds: 1 };
  await ref("mediaSourceAssets").set(asset);
  await ref("cmsPublicVideos").set({ media, publishedBy: "staff" });
  objects = new Map();
  transcripts = new Map();
  log = { warn: vi.fn(), error: vi.fn() };
  migrate = vi.fn(async () => ({ pending: false, deferred: false, changed: 0, failedOwners: [] }));
  r2 = vi.fn(() => ({ bucket: "public", client: { send: async ({ input }) => {
    // The cleanup owns the address before its first public byte.
    expect(await withdrawn()).toContain(`${ORIGIN}/${input.Key}`);
    objects.set(`${ORIGIN}/${input.Key}`, input);
  } } }));
});

describe("captions of a public video", () => {
  it("copies an approval, records it, and refreshes the published pages", async () => {
    await approve("Welcome to the program.");
    await work();
    const record = await publicRecord();
    expect(record).toMatchObject({ media, publishedBy: "staff",
      captionSources: { originalVersionId: "original-v1", languages: { "en-US": { transcriptId: `english-${assetId}` } } } });
    expect(record.operation).toBeUndefined();
    expect(record.media.captions).toEqual([{ url: expect.stringMatching(HASH), language: "en-US" }]);
    expect(objects.get(record.media.captions[0].url)).toMatchObject({ ContentType: "text/vtt; charset=utf-8",
      Body: captionFiles.transcriptVtt(passages("Welcome to the program."), {}) });
    expect(migrate).toHaveBeenCalledWith({ firestore, assetId, media: record.media });
    expect(await withdrawn()).toEqual([]);
    expect(await mark()).toBeUndefined();
    expect(log.warn).not.toHaveBeenCalled();
  });

  it("opens no storage for a deleted mark or a delivery of the same revision", async () => {
    await work();
    await approve("Welcome.");
    const { revision } = await mark();
    await work({}, { revision, previous: revision });
    expect(r2).not.toHaveBeenCalled();
    expect(migrate).not.toHaveBeenCalled();
  });

  it("keeps the last approved file while a correction waits for its approval", async () => {
    await approve("Welcome.");
    await work();
    const before = await publicRecord();
    await jobRef("english").update({ captionApproval: null });
    await setMark();
    await work();
    expect(await publicRecord()).toEqual(before);
    expect(await withdrawn()).toEqual([]);
    expect(await mark()).toBeUndefined();
  });

  it("replaces the file at the next approval and hands the old address to the withdrawal", async () => {
    await approve("Welcome.", { approvedAt: "2026-10-08T12:00:00.000Z" });
    await work();
    const [old] = (await publicRecord()).media.captions;
    await approve("Welcome back.", { approvedAt: "2026-10-08T13:00:00.000Z" });
    await work();
    const { captions } = (await publicRecord()).media;
    expect(captions).toHaveLength(1);
    expect(captions[0].url).not.toBe(old.url);
    expect(objects.get(captions[0].url).Body).toContain("Welcome back.");
    expect(await withdrawn()).toEqual([old.url]);
  });

  it("gives the same text a new address at each approval", async () => {
    await approve("Welcome.", { approvedAt: "2026-10-08T12:00:00.000Z" });
    await work();
    await approve("Welcome.", { approvedAt: "2026-10-08T13:00:00.000Z" });
    await work();
    expect(objects.size).toBe(2);
  });

  it("holds one file for each language, English first", async () => {
    await approve("Bienvenidos.", { id: "spanish", languageCode: "es-US" });
    await work();
    await approve("Welcome.");
    await work();
    const { captions } = (await publicRecord()).media;
    expect(captions.map(({ language }) => language)).toEqual(["en-US", "es-US"]);
    expect(await withdrawn()).toEqual([]);
  });

  it("publishes no text that differs from the approved one, and tries again", async () => {
    await approve("Welcome.");
    transcripts.set(`english-${assetId}`, passages("Something else."));
    await expect(work()).rejects.toThrow("caption_delivery_retry");
    expect(objects.size).toBe(0);
    expect(await publicRecord()).toEqual({ media, publishedBy: "staff" });
    expect(await mark()).toMatchObject({ compare: true });
    expect(log.error).toHaveBeenCalledOnce();
    transcripts.set(`english-${assetId}`, passages("Welcome."));
    await work();
    expect((await publicRecord()).media.captions).toHaveLength(1);
  });

  it("leaves the cleanup with its address when storage fails, and recovers on redelivery", async () => {
    await approve("Welcome.");
    await expect(work({ r2: () => ({ bucket: "public", client: { send: async () => { throw new Error("private detail"); } } }) }))
      .rejects.toThrow("caption_delivery_retry");
    expect(await publicRecord()).toEqual({ media, publishedBy: "staff" });
    expect(await withdrawn()).toEqual([expect.stringMatching(HASH)]);
    expect(log.error).toHaveBeenCalledWith("Public caption event will retry", { assetId });
    expect(log.warn).not.toHaveBeenCalled();
    await work();
    expect((await publicRecord()).media.captions).toHaveLength(1);
    expect(await withdrawn()).toEqual([]);
  });

  it.each([
    ["the captions of another original", () => approve("Old file.", { sourceObjectVersionId: "original-v0" })],
    ["a transcript that is not approved", () => approve("Draft.", { captionApproval: null })],
    ["a transcript that is not ready", () => approve("Draft.", { phase: "review_required" })],
  ])("never publishes %s", async (_label, prepare) => {
    await prepare();
    await work();
    expect(objects.size).toBe(0);
    expect((await publicRecord()).media.captions).toBeUndefined();
    expect(await mark()).toBeUndefined();
  });

  it.each([
    ["was never public", () => ref("cmsPublicVideos").delete()],
    ["is no longer public", () => ref("cmsPublicVideos").update({ revoked: true })],
    ["is in the recycle bin", () => ref("mediaSourceAssets").update({ lifecycle: "deleted" })],
  ])("copies nothing for a video that %s", async (_label, change) => {
    await approve("Welcome.");
    await change();
    await work();
    expect(objects.size).toBe(0);
    expect(await mark()).toBeUndefined();
  });

  it("does not lose an approval that arrives while the file is copied", async () => {
    await approve("Welcome.", { approvedAt: "2026-10-08T12:00:00.000Z" });
    const first = r2;
    await work({ r2: () => {
      const { client, bucket } = first();
      return { bucket, client: { send: async command => {
        await client.send(command);
        if (objects.size === 1) await approve("Welcome back.", { approvedAt: "2026-10-08T13:00:00.000Z" });
      } } };
    } });
    expect(await mark()).toMatchObject({ compare: true, refresh: true });
    await work();
    const { captions } = (await publicRecord()).media;
    expect(objects.get(captions[0].url).Body).toContain("Welcome back.");
    expect(await mark()).toBeUndefined();
  });

  it("waits while another owner copies or withdraws the video", async () => {
    await approve("Welcome.");
    await ref("cmsPublicVideos").update({ operation: { id: "other", kind: "copy", expiresAt: Date.now() + 60_000 } });
    await expect(work()).rejects.toThrow("caption_delivery_retry");
    expect(objects.size).toBe(0);
    expect(await mark()).toMatchObject({ compare: true });
    expect(log.warn).toHaveBeenCalledWith("Public caption event will retry", { assetId, reason: "caption_public_copy_busy" });
    expect(log.error).not.toHaveBeenCalled();
  });

  it("retries until the refresh of every affected page has an owner", async () => {
    await approve("Welcome.");
    migrate.mockResolvedValueOnce({ pending: true, deferred: true, changed: 1, failedOwners: ["cmsPosts/one"] });
    await expect(work()).rejects.toThrow("caption_delivery_retry");
    expect(await mark()).toMatchObject({ compare: false, refresh: true });
    expect(log.warn).toHaveBeenCalledWith("Captions wait for a publication that needs repair", {
      assetId, owners: ["cmsPosts/one"], reason: "caption_publication_needs_repair",
    });
    expect(log.warn).toHaveBeenCalledWith("Public caption event will retry", { assetId, reason: "caption_publication_deferred" });
    expect(log.error).not.toHaveBeenCalled();
    migrate.mockResolvedValueOnce({ pending: true, deferred: false, changed: 1, failedOwners: [] });
    await work();
    expect(objects.size).toBe(1);
    expect(await mark()).toBeUndefined();
  });
});
