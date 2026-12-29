import { isolatedFirestore } from "../helpers/emulator-firestore.js";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import contract from "../../functions/lib/video-transcript-contract.js";
import captionFiles from "../../functions/lib/transcript-captions.js";
import jobs from "../../functions/lib/video-transcript-job.js";
import processorModule from "../../functions/lib/video-transcript-processor.js";
import cueModule from "../../functions/lib/video-caption-cues.js";
import formats from "../../functions/lib/caption-broadcast-formats.js";
import handlers from "../../functions/video-transcripts.js";

const source = { id: "video-library", bucket: "originals", prefix: "", writable: true, access: "active_staff" };
const config = { source, bucket: "renditions", accountId: "123456789012", controlRoleArn: "role", dataRoleArn: "data-role", region: "us-east-2" };
const segments = [{ text: "Welcome to the program.", speaker: "spk_0", startSeconds: 1, endSeconds: 3 }];
let firestore, actor, identity, job, userRef, assetRef, jobRef, markRef, objects, processor;

beforeAll(() => {
  if (!/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? "")) {
    throw new Error("Caption approval tests require a loopback Firestore emulator");
  }
  firestore = isolatedFirestore("video-caption-approval.test.js");
});

beforeEach(async () => {
  const id = randomUUID();
  actor = { uid: `staff-${id}`, email: "staff@example.test", displayName: "Pat Editor",
    principal: { grants: [{ role: "contributor", tier: "contributor" }] } };
  identity = contract.parseTranscriptRequest({ sourceId: source.id, assetId: `asset-${id}` });
  const asset = { sourceId: source.id, objectKey: `objects/${id}.mp4`, objectVersionId: "original-v1", sizeBytes: 100,
    lifecycle: "active", name: "Video", originalName: "video.mp4", nameSort: "video", updatedAtSort: "2026-09-15T12:00:00Z",
    mimeType: "video/mp4", kind: "video", version: 1, preview: "download_only", rightsStatus: "complete", tags: [] };
  job = { id: contract.transcriptId(asset, source.bucket, identity), assetId: identity.assetId, sourceId: source.id,
    sourceBucket: source.bucket, sourceObjectKey: asset.objectKey, sourceObjectVersionId: asset.objectVersionId,
    sourceSizeBytes: asset.sizeBytes, languageCode: identity.languageCode, maxSpeakers: identity.maxSpeakers,
    phase: "ready", active: false, editRevision: 0, totalSegments: 1, speakerNames: { spk_0: "Host" },
    outputs: { "segments.json": "original-segments", txt: "original-txt", vtt: "original-vtt" } };
  userRef = firestore.collection("users").doc(actor.uid);
  assetRef = firestore.collection("mediaSourceAssets").doc(identity.assetId);
  jobRef = firestore.collection(jobs.TRANSCRIPT_JOBS).doc(job.id);
  markRef = firestore.collection("cmsPublicVideoCaptions").doc(identity.assetId);
  await Promise.all([userRef.set({ active: true, accessTier: "contributor" }), assetRef.set(asset), jobRef.set(job),
    firestore.doc("system/staffAccessActivation").set({ schema: 1, state: "active", cleanScan: true })]);
  objects = new Map([[`${processorModule.resultKey(job, "segments.json")}/original-segments`, JSON.stringify(segments)]]);
  let version = 0;
  const s3 = { send: async command => {
    const { Key, VersionId, Body } = command.input;
    if (command.constructor.name === "GetObjectCommand") {
      const body = objects.get(`${Key}/${VersionId}`);
      if (body === undefined) throw new Error("Stored transcript version not found");
      return { Body: Readable.from([body]), ContentLength: Buffer.byteLength(body) };
    }
    if (command.constructor.name !== "PutObjectCommand") throw new Error("Unexpected storage request");
    const saved = `v-${++version}`;
    objects.set(`${Key}/${saved}`, Body);
    return { VersionId: saved };
  } };
  processor = processorModule.createVideoTranscriptProcessor(config, { firestore, s3, credentials: async () => ({}),
    sign: async (_client, command) => `https://download.test/${command.input.Key}`,
    transcribe: { send: async () => { throw new Error("Unexpected paid transcription request"); } } });
});

afterEach(async () => {
  const audits = await approvalAudits();
  await Promise.all([userRef.delete(), assetRef.delete(), jobRef.delete(), markRef.delete(), ...audits.docs.map(doc => doc.ref.delete())]);
});

function approvalAudits() {
  return firestore.collection("admin_logs").where("target", "==", jobRef.path).get();
}

async function call(operation, body) {
  const handler = handlers.createTranscriptHandler(operation, { firestore, processor,
    registryFn: () => new Map([[source.id, source]]), configFn: () => config,
    verifyAppCheckFn: async () => {}, requirePrincipalFn: async () => actor });
  const response = { statusCode: 0, set() {}, status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; } };
  await handler({ method: "POST", headers: { "content-type": "application/json" }, body: { ...identity, ...body } }, response);
  return response;
}

const approve = version => call("edit", { revision: 0, approveCaptions: version });
const downloadApproved = () => call("download", { format: "vtt-approved" });

describe("caption approval", () => {
  it("approves the exact version the editor read and delivers only that file", async () => {
    const read = await call("get", {});
    const version = read.body.transcript.captionVersion;
    expect(version).toBe(captionFiles.captionVersion(segments, job.speakerNames));
    expect(read.body.transcript.captionApproval).toBeNull();

    const refused = await downloadApproved();
    expect(refused.statusCode).toBe(409);
    expect(refused.body.error).toBe("Approve the current captions before you download them");

    const approved = await approve(version);
    expect(approved.statusCode).toBe(200);
    expect(approved.body.transcript.captionApproval).toMatchObject({ contentHash: version, approvedBy: actor.uid });
    expect((await jobRef.get()).data()).toMatchObject({ editRevision: 0, captionApproval: { contentHash: version } });
    // The caption worker copies the file to the public site when the video is public.
    expect((await markRef.get()).data()).toMatchObject({ compare: true });

    const delivered = await downloadApproved();
    expect(delivered.statusCode).toBe(200);
    const stored = [...objects.entries()].find(([key]) => key.includes(`.captions-${version}.vtt/`));
    expect(stored?.[1]).toBe(captionFiles.transcriptVtt(segments, job.speakerNames));
  });

  it("delivers the approved version as SCC and Timed Text and refuses other caption formats", async () => {
    const broadcast = ["scc-approved", "ttml-approved"];
    for (const format of broadcast) expect((await call("download", { format })).statusCode).toBe(409);
    expect((await call("download", { format: "dfxp-approved" })).statusCode).toBe(400);

    const version = captionFiles.captionVersion(segments, job.speakerNames);
    await approve(version);
    for (const format of broadcast) expect((await call("download", { format })).statusCode).toBe(200);
    const stored = extension => [...objects.entries()].find(([key]) => key.includes(`.captions-${version}.${extension}/`))?.[1];
    const cues = cueModule.captionCues(segments);
    expect(stored("scc")).toBe(formats.captionScc(cues));
    expect(stored("ttml")).toBe(formats.captionTtml(cues, { label: () => "Host", languageCode: "en-US" }));
  });

  it("records one approval when the same version is approved repeatedly or at once", async () => {
    const version = captionFiles.captionVersion(segments, job.speakerNames);
    const results = await Promise.all([approve(version), approve(version)]);
    const again = await approve(version);
    expect([...results, again].map(result => result.statusCode)).toEqual([200, 200, 200]);
    const audits = (await approvalAudits()).docs.map(doc => doc.data());
    expect(audits).toHaveLength(1);
    expect(audits[0].action).toBe("media.transcript.captions.approve");
  });

  it("refuses a version that is not the saved one", async () => {
    const stale = captionFiles.captionVersion([{ ...segments[0], text: "Older text." }], job.speakerNames);
    const result = await approve(stale);
    expect(result.statusCode).toBe(409);
    expect((await jobRef.get()).data().captionApproval).toBeUndefined();
    expect((await markRef.get()).exists).toBe(false);
    expect((await approvalAudits()).size).toBe(0);
  });

  it("drops the approval when a correction is saved and refuses delivery until the new version is approved", async () => {
    await approve(captionFiles.captionVersion(segments, job.speakerNames));
    const edited = await call("edit", { revision: 0, segments: [{ index: 0, text: "Welcome back." }] });
    expect(edited.statusCode).toBe(200);
    expect(edited.body.transcript.captionApproval).toBeNull();
    expect((await jobRef.get()).data().captionApproval).toBeNull();
    expect((await downloadApproved()).statusCode).toBe(409);

    const version = edited.body.transcript.captionVersion;
    expect(version).toBe(captionFiles.captionVersion([{ ...segments[0], text: "Welcome back." }], job.speakerNames));
    expect((await call("edit", { revision: 1, approveCaptions: version })).statusCode).toBe(200);
    expect((await downloadApproved()).statusCode).toBe(200);
  });

  it("drops the approval and keeps the transcript review when a caption moves", async () => {
    await call("edit", { revision: 0, reviewed: true });
    const version = captionFiles.captionVersion(segments, job.speakerNames);
    await call("edit", { revision: 1, approveCaptions: version });
    const moved = await call("edit", { revision: 1, captions: [{ index: 0, cue: 0, position: "top-center" }] });
    expect(moved.statusCode).toBe(200);
    expect(moved.body.transcript).toMatchObject({ editRevision: 2, reviewedRevision: 2, reviewedBy: actor.uid,
      captionApproval: null, captions: [{ index: 0, cue: 0, number: 1, position: "top-center" }] });
    expect((await downloadApproved()).statusCode).toBe(409);

    const next = moved.body.transcript.captionVersion;
    expect((await call("edit", { revision: 2, approveCaptions: next })).statusCode).toBe(200);
    expect((await downloadApproved()).statusCode).toBe(200);
    const stored = [...objects.entries()].find(([key]) => key.includes(`.captions-${next}.vtt/`));
    expect(stored?.[1]).toContain("00:00:01.000 --> 00:00:03.000 line:10%");
    const audits = (await approvalAudits()).docs.map(doc => doc.data()).filter(entry => entry.after.captionEdits);
    expect(audits).toHaveLength(1);
  });

  it("marks no transcript as reviewed when a caption changes before a review", async () => {
    const moved = await call("edit", { revision: 0, captions: [{ index: 0, cue: 0, sound: true }] });
    expect(moved.body.transcript).toMatchObject({ editRevision: 1, reviewedRevision: null });
    expect((await call("edit", { revision: 0, captions: [{ index: 0, cue: 0 }] })).statusCode).toBe(409);
  });

  it("keeps the approval when a review record changes nothing in the captions", async () => {
    const version = captionFiles.captionVersion(segments, job.speakerNames);
    await approve(version);
    expect((await call("edit", { revision: 0, reviewed: true })).statusCode).toBe(200);
    expect((await jobRef.get()).data()).toMatchObject({ editRevision: 1, captionApproval: { contentHash: version } });
    expect((await downloadApproved()).statusCode).toBe(200);
  });

  it("refuses a later page when the captions changed under the same revision", () => {
    const passages = Array.from({ length: 150 }, (_, index) =>
      ({ text: `Passage ${index}.`, speaker: "spk_0", startSeconds: index * 2, endSeconds: index * 2 + 1 }));
    const first = contract.transcriptPage(job, passages);
    expect(first.nextCursor.length).toBeLessThanOrEqual(256);
    expect(contract.transcriptPage(job, passages, first.nextCursor).segments).toHaveLength(50);
    const retimed = passages.map(passage => ({ ...passage, endSeconds: passage.endSeconds + 0.5 }));
    expect(() => contract.transcriptPage(job, retimed, first.nextCursor)).toThrow(expect.objectContaining({ status: 409 }));
  });
});
