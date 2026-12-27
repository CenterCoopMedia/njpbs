import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { isolatedFirestore, clearEmulatorFirestore } from '../helpers/emulator-firestore.js';
import drafts from '../../functions/lib/video-transcript-drafts.js';
import jobs from '../../functions/lib/video-transcript-job.js';
import worker from '../../functions/lib/video-transcript-worker.js';
import contract from '../../functions/lib/video-transcript-contract.js';
import localQueue from '../../functions/lib/video-transcript-local-queue.js';
import byok from '../../functions/video-transcript-byok.js';
import credentials from '../../functions/lib/video-transcription-credentials.js';
import renditions from '../../functions/lib/source-media-rendition.js';
import feedback from '../../functions/lib/media-feedback.js';
import { argumentsFor, markAgain, markWaiting } from '../../scripts/queue-transcript-drafts.mjs';

const firestore = isolatedFirestore('transcript-drafts');
const source = { id: 'video-library', bucket: 'originals', prefix: '', writable: true, access: 'active_staff' };
const now = Date.parse('2026-12-26T12:00:00Z');
const actor = { uid: 'staff', authTime: 100 };
const halo = { id: 'halo', rank: 0 }, halo2 = { id: 'halo-2', rank: 0 }, legion = { id: 'legion', rank: 1 };
const context = { firestore, source, localEnabled: true, now };
const collection = name => firestore.collection(name);
const jobRef = id => collection(jobs.TRANSCRIPT_JOBS).doc(id);
const jobOf = async id => (await collection(jobs.TRANSCRIPT_JOBS).where('assetId', '==', id).get()).docs.map(row => row.data());
const waiting = async () => (await collection(drafts.DRAFT_QUEUE).get()).docs.map(row => row.id).sort();
const turn = (enabled, atOnce) => firestore.doc(drafts.DRAFT_SWITCH).set({ enabled, ...(atOnce === undefined ? {} : { atOnce }) });
const openDrafts = async () => (await collection(jobs.TRANSCRIPT_JOBS).where('active', '==', true).get()).docs.map(row => row.data()).filter(job => job.automatic);

function asset(id, changes = {}) {
  const video = { id, sourceId: source.id, objectKey: `objects/${id}.mxf`, objectVersionId: 'original-v1', sizeBytes: 100,
    lifecycle: 'active', name: 'Video', originalName: `${id}.mxf`, nameSort: 'video', updatedAtSort: new Date(now).toISOString(),
    createdAt: new Date(now).toISOString(), mimeType: 'application/mxf', kind: 'video', version: 1, preview: 'download_only',
    rightsStatus: 'complete', tags: [], ...changes };
  const prefix = `outputs/${renditions.sourceMediaRenditionId(video)}/attempt/`;
  video.rendition = { schemaVersion: 1, state: 'ready', sourceObjectKey: video.objectKey, sourceObjectVersionId: video.objectVersionId,
    sourceSizeBytes: 100, attemptId: 'attempt', updatedAt: new Date(now).toISOString(),
    web: { objectKey: `${prefix}preview.mp4`, objectVersionId: 'web-v1', sizeBytes: 50, mimeType: 'video/mp4', durationSeconds: 60 },
    poster: { objectKey: `${prefix}preview-poster.0000000.jpg`, objectVersionId: 'poster-v1', sizeBytes: 5, mimeType: 'image/jpeg' } };
  return video;
}
/** Writes the video and runs its trigger. */
async function upload(id, changes) {
  const ref = collection('mediaSourceAssets').doc(id);
  const before = await ref.get();
  await ref.set(asset(id, changes));
  return drafts.draftOnVideoWrite({ ...context, before, after: await ref.get() });
}
const request = (assetId, changes) => ({ sourceId: source.id, assetId, languageCode: 'en-US', maxSpeakers: 10, ...changes });
const ask = (id, changes = {}, more = {}) => jobs.requestTranscript({ firestore, source, actor, audit: value => value,
  request: request(id, changes), now, localEnabled: true, paidFallbackEnabled: true, ...more });
/** A new video with a staff request. */
async function staffJob(id, at = now) {
  await collection('mediaSourceAssets').doc(id).set(asset(id));
  return (await ask(id, {}, { now: at })).job;
}
const claim = (by = halo, at = now + 1000) => worker.claimLocalJob({ firestore, source, worker: by, now: at });
const read = id => jobs.getTranscriptJob({ firestore, source, request: request(id) });
const segment = { startSeconds: 0, endSeconds: 2, speaker: 'spk_0', text: 'Hola.',
  words: [{ startSeconds: 0, endSeconds: 1, text: 'Hola.', confidence: 0.9 }] };
/** Finishes a claimed job and runs the trigger of the job. */
async function finish(job, result = {}, by = halo, at = now + 2000) {
  await worker.completeLocalJob({ firestore, source, worker: by, now: at, clock: () => at,
    request: { jobId: job.id, leaseToken: job.localLeaseToken, engineRevision: worker.LOCAL_ENGINE, segments: [segment],
      spokenLanguage: 'en-US', missedSpeechSeconds: 0, ...result },
    assertBillingEnabled: async () => {}, writeExports: async () => ({ 'segments.json': 'v1' }) });
  const after = (await jobRef(job.id).get()).data();
  return { after, next: await drafts.draftOnJobWrite({ ...context, before: job, after }) };
}

const reset = async () => {
  await clearEmulatorFirestore(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${firestore.projectId}/databases/(default)/documents`, { method: 'DELETE' }, firestore);
  await Promise.all([collection('users').doc(actor.uid).set({ active: true, accessTier: 'contributor' }),
    firestore.doc('system/staffAccessActivation').set({ schema: 1, state: 'active', cleanScan: true }), turn(true)]);
};
beforeAll(reset, 60_000);
beforeEach(reset);

describe('automatic draft transcripts', () => {
  it('drafts a new upload with the local provider only, then the next video, one at a time by default', async () => {
    const [first] = await upload('first');
    expect(await upload('older', { createdAt: '2026-01-01T00:00:00.000Z' })).toEqual([]);
    expect(await upload('newer')).toEqual([]);
    expect(await waiting()).toEqual(['newer', 'older']);
    const [job] = await jobOf('first');
    expect(job).toMatchObject({ id: first, automatic: true, provider: 'local', requestedProvider: 'local', processingPolicy: 'local-first-v1' });
    expect(job).not.toHaveProperty('requestedBy');
    // A repeated trigger starts nothing.
    expect(await drafts.startDrafts(context)).toEqual([]);
    const { after, next } = await finish(await claim());
    expect(after).toMatchObject({ phase: 'ready', languageCode: 'en-US', doubtful: false });
    expect(next).toEqual([(await jobOf('newer'))[0].id]);
    expect(await waiting()).toEqual(['older']);
    expect((await collection('adminLogs').get()).size).toBe(0);
  });

  it('starts one draft when triggers run at the same time', async () => {
    await turn(false);
    await Promise.all(['a', 'b', 'c'].map(id => upload(id)));
    await turn(true);
    await Promise.all([1, 2, 3].map(() => drafts.startDrafts(context)));
    expect((await collection(jobs.TRANSCRIPT_JOBS).get()).size).toBe(1);
    expect(await waiting()).toHaveLength(2);
  });

  it('starts nothing while the switch is off or missing, and staff requests still work', async () => {
    await turn(false);
    expect(await upload('video')).toEqual([]);
    await firestore.doc(drafts.DRAFT_SWITCH).delete();
    expect(await drafts.startDrafts(context)).toEqual([]);
    expect((await ask('video')).job.automatic).toBeUndefined();
    await turn(true);
    expect(await drafts.startDrafts({ ...context, localEnabled: false })).toEqual([]);
  });

  it('never drafts a video that has a request, a deleted video or one without a usable viewing copy', async () => {
    await turn(false);
    for (const id of ['failed', 'deleted', 'long', 'good']) await upload(id, id === 'good' ? { createdAt: '2026-01-01T00:00:00.000Z' } : {});
    const { job } = await ask('failed');
    await jobRef(job.id).update({ active: false, phase: 'failed', outputs: { txt: 'kept' } });
    await collection('mediaSourceAssets').doc('deleted').update({ lifecycle: 'deleted' });
    await collection('mediaSourceAssets').doc('long').update({ 'rendition.web.durationSeconds': 7201 });
    await turn(true);
    const [id] = await drafts.startDrafts(context);
    expect((await jobOf('good'))[0].id).toBe(id);
    expect(await jobOf('failed')).toEqual([{ ...job, active: false, phase: 'failed', outputs: { txt: 'kept' } }]);
    expect(await waiting()).toEqual([]);
    // A later write of a video with a transcript changes nothing.
    await collection('mediaSourceAssets').doc('failed').update({ 'rendition.web.objectVersionId': 'web-v2' });
    const after = await collection('mediaSourceAssets').doc('failed').get();
    expect(await drafts.draftOnVideoWrite({ ...context, before: undefined, after })).toEqual([]);
    expect(await waiting()).toEqual([]);
  });

  it('claims a later staff request before the waiting draft', async () => {
    await upload('draft');
    await collection('mediaSourceAssets').doc('staff').set(asset('staff'));
    const { job } = await ask('staff', {}, { now: now + 500 });
    expect((await claim()).id).toBe(job.id);
  });

  it('gives staff the worker of a running draft at once, also when another computer is free', async () => {
    await upload('draft');
    const draft = await claim(halo);
    await claim(legion);
    const one = await staffJob('one');
    await drafts.draftOnJobWrite({ ...context, after: one, now: now + 1500 });
    expect((await jobRef(draft.id).get()).data()).toMatchObject({ active: true, phase: 'pending', localLeaseToken: null });
    await expect(worker.heartbeatLocalJob({ firestore, source, worker: halo, now: now + 1600,
      request: { jobId: draft.id, leaseToken: draft.localLeaseToken, stage: 'transcribing' } })).rejects.toMatchObject({ status: 409 });
    expect(await claim(legion, now + 1700)).toBeNull();
    const first = await claim(halo, now + 1700);
    expect(first.id).toBe(one.id);
    // The next staff request waits behind the first, and the draft waits behind both.
    const two = await staffJob('two', now + 1);
    await drafts.draftOnJobWrite({ ...context, after: two, now: now + 1800 });
    expect(await claim(legion, now + 1900)).toBeNull();
    expect((await jobRef(one.id).get()).data().localLeaseToken).toBe(first.localLeaseToken);
    await finish(first);
    const second = await claim(halo, now + 2100);
    expect(second.id).toBe(two.id);
    await finish(second);
    expect((await claim(halo, now + 2200)).id).toBe(draft.id);
  });

  it('fills the open places, and starts one draft for each end, also when two end together', async () => {
    await turn(false);
    for (const id of ['a', 'b', 'c', 'd', 'e', 'f']) await upload(id);
    await turn(true, 3);
    // Triggers that run together never pass the number.
    await Promise.all([1, 2, 3].map(() => drafts.startDrafts(context)));
    expect(await openDrafts()).toHaveLength(3);
    const one = await claim(halo), two = await claim(halo2);
    expect(one.id).not.toBe(two.id);
    const ends = await Promise.all([finish(one, {}, halo), finish(two, {}, halo2)]);
    expect(ends.flatMap(end => end.next)).toHaveLength(2);
    expect(await openDrafts()).toHaveLength(3);
    expect(await waiting()).toHaveLength(1);
    // A lower number ends nothing. The next end starts no draft.
    await turn(true, 1);
    expect((await finish(await claim())).next).toEqual([]);
    expect(await openDrafts()).toHaveLength(2);
    // An unusable number counts as 1.
    for (const value of [0, -1, 1.5, '3', null]) {
      await turn(true, value);
      expect(await drafts.startDrafts(context)).toEqual([]);
    }
    await turn(true, 3);
    expect(await drafts.startDrafts(context)).toHaveLength(1);
  });

  it('lets another computer help only when no rank 0 worker has been here for five minutes', async () => {
    await claim(halo);
    await upload('draft');
    const job = await staffJob('staff');
    const last = now + 1000 + worker.WORKER_AWAY_MS;
    expect(await claim(legion, last - 1)).toBeNull();
    expect((await claim(legion, last)).id).toBe(job.id);
    // It never makes a draft.
    await finish(await claim(legion, last), {}, legion, last);
    expect(await claim(legion, last)).toBeNull();
  });

  it('lets another computer take a job that failed on every rank 0 worker, also behind a long line', async () => {
    for (const by of [halo, halo2, legion]) await claim(by, now);
    const job = await staffJob('fails');
    for (const by of [halo, halo2]) {
      expect(await claim(legion)).toBeNull();
      await worker.failLocalJob({ firestore, source, worker: by, now: now + 1500, fallbackEnabled: true,
        request: { jobId: job.id, leaseToken: (await claim(by)).localLeaseToken, errorCode: 'local_processing_failed' } });
    }
    for (let index = 0; index < 11; index++) await staffJob(`before-${index}`, now - 60_000 + index);
    expect((await claim(legion)).id).toBe(job.id);
  });

  it('gives a word alignment the worker of a running draft when its audio is ready', async () => {
    await upload('draft');
    const draft = await claim(halo);
    await claim(legion);
    const ref = collection('mediaSourceTranscriptAlignmentJobs').doc('words');
    const write = async (after, before) => { await ref.set(after); await drafts.draftOnAlignmentWrite({ ...context, audioRequired: true, before, after, now: now + 1500 }); };
    const token = async () => (await jobRef(draft.id).get()).data().localLeaseToken;
    const queued = { active: true, phase: 'queued' };
    await write(queued);
    expect(await token()).toBe(draft.localLeaseToken);
    await write({ ...queued, audioInput: { state: 'ready' } }, queued);
    expect(await token()).toBeNull();
  });

  it('stops a draft when the free rank 0 worker already failed the staff request', async () => {
    const job = await staffJob('fails');
    const failed = await claim(halo);
    await upload('draft');
    const draft = await claim(halo2);
    await worker.failLocalJob({ firestore, source, worker: halo, now: now + 1500, fallbackEnabled: true,
      request: { jobId: job.id, leaseToken: failed.localLeaseToken, errorCode: 'local_processing_failed' } });
    await drafts.draftOnJobWrite({ ...context, before: failed, after: (await jobRef(job.id).get()).data(), now: now + 1600 });
    expect((await jobRef(draft.id).get()).data().localLeaseToken).toBeNull();
    expect((await claim(halo2, now + 1700)).id).toBe(job.id);
  });

  it('stops the draft whose worker can still try the staff request', async () => {
    await turn(true, 2);
    const job = await staffJob('fails');
    const failed = await claim(halo);
    await upload('a');
    const other = await claim(halo2);
    await upload('b');
    await worker.failLocalJob({ firestore, source, worker: halo, now: now + 1500, fallbackEnabled: true,
      request: { jobId: job.id, leaseToken: failed.localLeaseToken, errorCode: 'local_processing_failed' } });
    const kept = await claim(halo, now + 1550);
    // The draft that comes first in the list is the wrong one.
    expect(kept.automatic && kept.id < other.id).toBe(true);
    await drafts.draftOnJobWrite({ ...context, before: failed, after: (await jobRef(job.id).get()).data(), now: now + 1600 });
    const token = async ({ id }) => (await jobRef(id).get()).data().localLeaseToken;
    expect([await token(kept), await token(other)]).toEqual([kept.localLeaseToken, null]);
    expect((await claim(halo2, now + 1700)).id).toBe(job.id);
  });

  it('keeps a draft running until the audio of a staff request is ready', async () => {
    await upload('draft');
    const draft = await claim(halo);
    const before = await staffJob('staff');
    const token = async () => (await jobRef(draft.id).get()).data().localLeaseToken;
    await drafts.draftOnJobWrite({ ...context, audioRequired: true, after: before, now: now + 1500 });
    expect(await token()).toBe(draft.localLeaseToken);
    await jobRef(before.id).update({ audioInput: { prepared: true } });
    await drafts.draftOnJobWrite({ ...context, audioRequired: true, before, after: (await jobRef(before.id).get()).data(), now: now + 1600 });
    expect(await token()).toBeNull();
  });

  it('takes a job back from a busy rank 0 worker without a failure, and lets another computer take a staff request', async () => {
    const back = (job, by = halo) => worker.failLocalJob({ firestore, source, worker: by, now: now + 1500, fallbackEnabled: true,
      request: { jobId: job.id, leaseToken: job.localLeaseToken, errorCode: worker.WORKER_BUSY } });
    await claim(halo, now);
    const job = await staffJob('staff');
    expect(await claim(legion)).toBeNull();
    expect(await back(await claim(halo))).toEqual({ fallback: false, retry: true });
    expect((await jobRef(job.id).get()).data()).toMatchObject({ active: true, provider: 'local', phase: 'pending', localLeaseToken: null });
    expect((await jobRef(job.id).get()).data()).not.toHaveProperty('localFailureCount');
    expect((await claim(legion, now + 1600)).id).toBe(job.id);
    // A draft waits for rank 0, and the same worker takes it when its GPU is free.
    await upload('draft');
    const draft = await claim(halo, now + 1700);
    await back(draft);
    expect(await claim({ id: 'node-other', rank: 2 }, now + 1800)).toBeNull();
    expect((await claim(halo, now + 1900)).id).toBe(draft.id);
  });

  it('keeps a draft running when only another computer can still try the staff request', async () => {
    await claim(legion);
    const job = await staffJob('fails');
    const failed = await claim(halo);
    await worker.failLocalJob({ firestore, source, worker: halo, now: now + 1500, fallbackEnabled: true,
      request: { jobId: job.id, leaseToken: failed.localLeaseToken, errorCode: 'local_processing_failed' } });
    await upload('draft');
    const draft = await claim(halo, now + 1600);
    const after = (await jobRef(job.id).get()).data();
    await drafts.draftOnJobWrite({ ...context, before: failed, after, now: now + 1700 });
    expect((await jobRef(draft.id).get()).data().localLeaseToken).toBe(draft.localLeaseToken);
  });

  it('stops one draft for one staff request, also when its trigger runs twice', async () => {
    await turn(true, 3);
    for (const id of ['a', 'b', 'c']) await upload(id);
    await claim(halo);
    await claim(halo2);
    const running = async () => (await openDrafts()).filter(draft => draft.localLeaseToken);
    const staff = async id => {
      await collection('mediaSourceAssets').doc(id).set(asset(id));
      const { job } = await ask(id);
      for (let run = 0; run < 2; run++) await drafts.draftOnJobWrite({ ...context, after: job, now: now + 1500 });
      return job;
    };
    const first = await staff('first');
    expect(await running()).toHaveLength(1);
    const second = await staff('second');
    expect(await running()).toHaveLength(0);
    expect([(await claim(halo, now + 1700)).id, (await claim(halo2, now + 1700)).id].sort()).toEqual([first.id, second.id].sort());
    // The stopped drafts keep their places.
    expect(await openDrafts()).toHaveLength(3);
  });

  it('starts another draft when staff take one over', async () => {
    const [id] = await upload('video');
    await upload('next');
    const before = (await jobRef(id).get()).data();
    await ask('video');
    const after = (await jobRef(id).get()).data();
    expect(await drafts.draftOnJobWrite({ ...context, before, after })).toEqual([(await jobOf('next'))[0].id]);
  });

  it('hides an unfinished draft, and a staff request takes it over', async () => {
    const [id] = await upload('video');
    expect(await read('video')).toBeNull();
    const { job, cached } = await ask('video');
    expect({ id: job.id, cached }).toEqual({ id, cached: true });
    expect(await read('video')).toMatchObject({ id, automatic: false, requestedBy: actor.uid });
  });

  it('ends an unfinished draft when staff choose a paid service', async () => {
    const [id] = await upload('video');
    const { job } = await ask('video', {}, { localEnabled: false });
    expect(job).toMatchObject({ provider: 'amazon-transcribe', active: true });
    expect((await jobRef(id).get()).data()).toMatchObject({ active: false, phase: 'cancelled' });
    expect((await collection(jobs.TRANSCRIPT_LIMITS).doc('local-outstanding').get()).data().activeIds).toEqual([]);
  });

  it('ends an unfinished draft when staff send the video to ElevenLabs, and lists only the paid request', async () => {
    const [id] = await upload('video');
    const key = credentials.credentialIdentity(actor, { scope: 'organization', provider: 'elevenlabs' });
    await collection(credentials.CREDENTIAL_COLLECTION).doc(key.id).set({ ...key, enabled: true, revision: 1 });
    const settings = { enabled: true, bucket: 'renditions', accountId: '123456789012' };
    const { job } = await byok.admit({ firestore, source, actor, settings, now, audit: value => value,
      request: request('video', { credentialScope: 'organization', credentialRevision: 1 }) });
    expect(job).toMatchObject({ provider: 'elevenlabs', active: true });
    expect((await jobRef(id).get()).data()).toMatchObject({ active: false, phase: 'cancelled' });
    const { transcripts } = await byok.listFor({ firestore, source, request: request('video'), settings });
    expect(transcripts.map(row => row.id)).toEqual([job.id]);
  });

  it('saves a Spanish draft as Spanish and finds it from the default read', async () => {
    const [id] = await upload('video');
    const { after } = await finish(await claim(), { spokenLanguage: 'es-US' });
    expect(after).toMatchObject({ languageCode: 'es-US', requestedLanguageCode: 'en-US' });
    expect((await read('video')).id).toBe(id);
    expect(contract.transcriptSummary(after)).toMatchObject({ languageCode: 'es-US' });
    expect((await ask('video', { languageCode: 'es-US', provider: 'local' })).job.id).toBe(id);
  });

  it('refuses a draft whose worker did not listen for the language', async () => {
    await upload('video');
    await expect(finish(await claim(), { spokenLanguage: undefined })).rejects.toMatchObject({ status: 400 });
  });

  it('ends a draft in another language without another try or a paid service', async () => {
    const [id] = await upload('video');
    await upload('next');
    const job = await claim();
    await claim(legion);
    await worker.failLocalJob({ firestore, source, worker: halo, now: now + 1500, fallbackEnabled: true,
      request: { jobId: id, leaseToken: job.localLeaseToken, errorCode: 'language_unsupported' } });
    const after = (await jobRef(id).get()).data();
    expect(after).toMatchObject({ provider: 'local', active: false, phase: 'failed' });
    expect(await read('video')).toBeNull();
    expect(await drafts.draftOnJobWrite({ ...context, before: job, after })).toEqual([(await jobOf('next'))[0].id]);
  });

  it('keeps a draft that fails on every draft worker away from paid services, and away from Legion', async () => {
    // Both workers are alive before the draft starts.
    for (const by of [halo, halo2, legion]) await claim(by, now);
    const [id] = await upload('video');
    for (const by of [halo, halo2]) {
      expect(await claim(legion)).toBeNull();
      const job = await claim(by);
      expect(job.id).toBe(id);
      await worker.failLocalJob({ firestore, source, worker: by, now: now + 1500, fallbackEnabled: true,
        request: { jobId: id, leaseToken: job.localLeaseToken, errorCode: 'local_processing_failed' } });
    }
    expect((await jobRef(id).get()).data()).toMatchObject({ provider: 'local', active: false, phase: 'needs_reconciliation' });
    expect(await read('video')).toBeNull();
  });

  it('drafts a new viewing copy after the draft of the old one ended, and staff take over the new draft', async () => {
    const [id] = await upload('video');
    await claim();
    const ref = collection('mediaSourceAssets').doc('video');
    const before = await ref.get();
    const open = (await jobRef(id).get()).data();
    // Another conversion of the same original has its own attempt folder.
    const copy = JSON.parse(JSON.stringify(before.data().rendition).replaceAll('attempt/', 'second/').replace('"attemptId":"attempt"', '"attemptId":"second"'));
    copy.web.objectVersionId = 'web-v2';
    await firestore.runTransaction(async tx => {
      tx.update(ref, { rendition: copy });
      localQueue.cancelDraft(tx, firestore, open, now);
    });
    const [next] = await drafts.draftOnVideoWrite({ ...context, before, after: await ref.get() });
    expect((await jobRef(next).get()).data()).toMatchObject({ automatic: true, active: true, attemptGeneration: 1,
      previousTranscriptId: id, input: { objectVersionId: 'web-v2' } });
    expect((await ask('video', { provider: 'local' })).job).toMatchObject({ id: next, automatic: false, requestedBy: actor.uid });
  });

  it('starts the next draft while a job is open at a paid service', async () => {
    await turn(false);
    await upload('waits');
    await collection('mediaSourceAssets').doc('paid').set(asset('paid'));
    const { job } = await ask('paid', {}, { localEnabled: false });
    expect(job).toMatchObject({ provider: 'amazon-transcribe', active: true });
    await turn(true);
    expect(await drafts.startDrafts(context)).toEqual([(await jobOf('waits'))[0].id]);
  });

  it('gives staff a new request after a draft that ended without a transcript', async () => {
    const [id] = await upload('video');
    const claimed = await claim();
    await claim(legion);
    await worker.failLocalJob({ firestore, source, worker: halo, now: now + 1500, fallbackEnabled: true,
      request: { jobId: id, leaseToken: claimed.localLeaseToken, errorCode: 'language_unsupported' } });
    const draft = (await jobRef(id).get()).data();
    const { job, cached } = await ask('video', { provider: 'local' });
    expect(cached).toBe(false);
    expect(job).toMatchObject({ active: true, requestedBy: actor.uid, previousTranscriptId: id, attemptGeneration: 1 });
    expect(await ask('video', { provider: 'local' })).toMatchObject({ job: { id: job.id }, cached: true });
    expect((await jobRef(id).get()).data()).toEqual(draft);
  });

  it('marks a doubtful draft until a person has checked it', async () => {
    await upload('missed');
    const missed = (await finish(await claim(), { missedSpeechSeconds: 10 })).after;
    expect(contract.transcriptSummary(missed).doubtful).toBe(true);
    expect(contract.transcriptSummary({ ...missed, editRevision: 1, reviewedRevision: 1 })).not.toHaveProperty('doubtful');
    const words = low => Array.from({ length: 20 }, (_, index) =>
      ({ startSeconds: index / 10, endSeconds: index / 10, text: 'word', confidence: index < low ? 0.49 : 0.5 }));
    for (const [low, doubtful] of [[3, false], [4, true]]) {
      await upload(`low-${low}`);
      const { after } = await finish(await claim(), { segments: [{ ...segment, words: words(low) }], missedSpeechSeconds: 9.9 });
      expect(after).toMatchObject({ doubtful, lowConfidenceShare: low / 20, missedSpeechSeconds: 9.9 });
    }
  });
});

describe('a new run of an older draft', () => {
  const later = now + 3_600_000;
  const again = (more = {}) => markAgain({ firestore, source, before: now + 60_000, apply: true, now, ...more });
  const start = () => drafts.startDrafts({ ...context, now: later });
  const shown = async id => (await jobOf(id)).filter(job => job.phase === 'ready').map(job => job.id);
  /** A video with a finished draft of the old worker. */
  async function oldDraft(id) {
    await upload(id);
    return (await finish(await claim())).after;
  }
  const rerun = (result, at = later + 1000) => claim(halo, at).then(job => finish(job, result, halo, at + 1000));

  it('shows the old draft until the new one takes its place, and a second run marks nothing', async () => {
    const old = await oldDraft('video');
    expect(await again({ apply: false })).toEqual({ drafts: 1, newer: 0, touched: 0, waitingOrRunning: 0, videoChanged: 0, toMark: 1, hours: 0, apply: false });
    expect(await waiting()).toEqual([]);
    expect(await again()).toMatchObject({ toMark: 1 });
    expect(await again()).toMatchObject({ toMark: 0, waitingOrRunning: 1 });
    const [id] = await start();
    expect(await waiting()).toEqual([]);
    expect((await jobRef(id).get()).data()).toMatchObject({ automatic: true, requestedProvider: 'local', attemptGeneration: 1, replacesTranscriptId: old.id });
    expect(await again()).toMatchObject({ toMark: 0, waitingOrRunning: 1 });
    expect((await read('video')).id).toBe(old.id);
    expect((await rerun()).after).toMatchObject({ id, phase: 'ready' });
    expect(await shown('video')).toEqual([id]);
    expect((await read('video')).id).toBe(id);
    expect((await jobRef(old.id).get()).data()).toMatchObject({ phase: 'stale', active: false, replacedByTranscriptId: id });
    // A staff request finds the new draft, and the new draft is not from before the update.
    expect((await ask('video', { provider: 'local' })).job.id).toBe(id);
    expect(await again()).toMatchObject({ drafts: 1, newer: 1, toMark: 0 });
  });

  it('takes the old text away when the new run hears no speech', async () => {
    await oldDraft('video');
    await again();
    const [id] = await start();
    await rerun({ segments: [] });
    expect(await read('video')).toMatchObject({ id, totalSegments: 0 });
    expect(await shown('video')).toEqual([id]);
  });

  it('shows the new draft in the default read when the new run hears another language', async () => {
    const old = await oldDraft('video');
    expect(old.languageCode).toBe('en-US');
    await again();
    const [id] = await start();
    await rerun({ spokenLanguage: 'es-US' });
    expect(await read('video')).toMatchObject({ id, phase: 'ready', languageCode: 'es-US' });
    // Also when an earlier staff request failed.
    const first = { ...old };
    delete first.requestedProvider;
    delete first.attemptGeneration;
    const failed = contract.transcriptId(asset('video'), source.bucket, request('video'));
    await jobRef(failed).set({ ...first, id: failed, automatic: false, phase: 'failed' });
    expect((await read('video')).id).toBe(id);
  });

  it('goes behind a new video and a staff request', async () => {
    await oldDraft('video');
    await again();
    await turn(false);
    await upload('newer', { createdAt: '2020-01-01T00:00:00.000Z' });
    await turn(true);
    expect(await start()).toEqual([(await jobOf('newer'))[0].id]);
    expect(await waiting()).toEqual(['video']);
    const { next } = await rerun();
    expect((await jobRef(next[0]).get()).data()).toMatchObject({ assetId: 'video' });
    const staff = await staffJob('asked', later + 5000);
    expect((await claim(halo, later + 6000)).id).toBe(staff.id);
  });

  const comment = old => feedback.mediaComments(firestore, { backend: 's3', sourceId: source.id, id: 'video' }).doc('one')
    .set({ passage: { transcriptId: old.id, revision: 0, index: 0, quote: 'Hola.' } });
  const touches = [
    ['edited', old => jobRef(old.id).update({ editRevision: 1 })],
    ['reviewed', old => jobRef(old.id).update({ reviewedRevision: 0 })],
    ['approved', old => jobRef(old.id).update({ captionApproval: { contentHash: 'x' } })],
    ['saved now', old => jobRef(old.id).update({ exportWriteLeases: { save: later + 60_000 } })],
    ['commented', comment],
  ];
  it.each(touches)('keeps a draft that is %s, before the mark, in the queue and during the run', async (_name, touch) => {
    const old = await oldDraft('video');
    await touch(old);
    expect(await again()).toMatchObject({ touched: 1, toMark: 0 });
    await jobRef(old.id).set(old);
    await clearComments();
    await again();
    await touch(old);
    expect(await start()).toEqual([]);
    expect(await waiting()).toEqual([]);
    await jobRef(old.id).set(old);
    await clearComments();
    await again();
    const [id] = await start();
    await touch(old);
    const kept = (await jobRef(old.id).get()).data();
    expect((await rerun()).after).toMatchObject({ id, phase: 'cancelled', active: false });
    expect((await jobRef(old.id).get()).data()).toEqual(kept);
    expect(await shown('video')).toEqual([old.id]);
    expect((await firestore.doc('mediaSourceTranscriptLimits/local-outstanding').get()).data().activeIds).toEqual([]);
    expect((await worker.slotRef(firestore, halo.id).get()).data()).toMatchObject({ jobId: null });
  });
  const clearComments = () => feedback.mediaComments(firestore, { backend: 's3', sourceId: source.id, id: 'video' }).doc('one').delete();

  it('keeps the old draft when the new run fails, and a later run tries it again', async () => {
    const old = await oldDraft('video');
    await again();
    const [id] = await start();
    await jobRef(id).update({ active: false, phase: 'failed' });
    expect((await read('video')).id).toBe(old.id);
    expect(await again()).toMatchObject({ toMark: 1 });
    const [next] = await start();
    expect((await jobRef(next).get()).data()).toMatchObject({ attemptGeneration: 2, previousTranscriptId: id, replacesTranscriptId: old.id });
  });

  it('keeps both transcripts when staff take the new run over', async () => {
    const old = await oldDraft('video');
    await again();
    const [id] = await start();
    expect((await ask('video', { provider: 'local', newAttemptOf: old.id })).job).toMatchObject({ id, automatic: false });
    await rerun();
    expect((await shown('video')).sort()).toEqual([old.id, id].sort());
  });

  it('leaves out a video whose file changed or that is gone', async () => {
    await oldDraft('video');
    await collection('mediaSourceAssets').doc('video').update({ lifecycle: 'deleted' });
    expect(await again()).toMatchObject({ videoChanged: 1, toMark: 0 });
  });
});

describe('queue-transcript-drafts command', () => {
  it('counts without a write, marks each video once and leaves transcripts alone', async () => {
    await turn(false);
    for (const id of ['asked', 'one', 'two']) await collection('mediaSourceAssets').doc(id).set(asset(id));
    await collection('mediaSourceAssets').doc('pending').set({ ...asset('pending'), rendition: null });
    await ask('asked');
    const counts = { videos: 4, cannotHaveDraft: 1, hasRequest: 1, alreadyWaiting: 0, toMark: 2, hours: 0 };
    expect(await markWaiting({ firestore, source })).toEqual({ ...counts, apply: false });
    expect(await waiting()).toEqual([]);
    expect(await markWaiting({ firestore, source, apply: true })).toEqual({ ...counts, apply: true });
    expect(await waiting()).toEqual(['one', 'two']);
    // The write of the switch wakes the queue and leaves the switch as it was.
    expect((await firestore.doc(drafts.DRAFT_SWITCH).get()).data()).toEqual({ enabled: false, markedAt: expect.any(String) });
    expect(await markWaiting({ firestore, source, apply: true })).toMatchObject({ alreadyWaiting: 2, toMark: 0 });
  });

  it('refuses unknown projects and options', () => {
    expect(argumentsFor(['--project', 'njpbs-site'])).toEqual({ project: 'njpbs-site', apply: false });
    expect(argumentsFor(['--project', 'njpbs-site-dev', '--switch', 'off'])).toEqual({ project: 'njpbs-site-dev', apply: false, settings: { enabled: false } });
    expect(argumentsFor(['--project', 'njpbs-site', '--at-once', '3'])).toEqual({ project: 'njpbs-site', apply: false, settings: { atOnce: 3 } });
    const again = ['--project', 'njpbs-site', '--again-before', '2026-12-26T11:00:00Z'];
    const before = Date.parse('2026-12-26T11:00:00Z');
    expect(argumentsFor(again, now)).toEqual({ project: 'njpbs-site', before, apply: false });
    expect(argumentsFor([...again, '--apply'], now)).toEqual({ project: 'njpbs-site', before, apply: true });
    for (const args of [again.slice(0, 3), [...again.slice(0, 3), '2026-12-26T13:00:00Z'], [...again.slice(0, 3), '2026-12-26T11:00:00'], [...again, 'x'], ['--project', 'njpbs-site', '--switch', 'on', '--apply']])
      expect(() => argumentsFor(args, now)).toThrow('Use --project');
    for (const args of [[], ['--apply'], ['--project', 'other'], ['--project', 'njpbs-site', '--switch', 'maybe'],
      ['--project', 'njpbs-site', '--at-once', '0'], ['--project', 'njpbs-site', '--at-once', '6'], ['--project', 'njpbs-site', '--at-once'], ['--project', 'njpbs-site', '--apply', 'x']])
      expect(() => argumentsFor(args)).toThrow('Use --project');
  });
});

describe('commands that load the Functions modules', () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
  const start = (script, args, input) => spawnSync(process.execPath,
    [fileURLToPath(new URL(`../../scripts/${script}`, import.meta.url)), ...args], { input, encoding: 'utf8' });

  it('start as a process, and a failure names its class without the credential', () => {
    const credential = JSON.stringify({ project_id: 'njpbs-site', client_email: 'operator@example.org', private_key: privateKey });
    for (const [script, args] of [['queue-transcript-drafts.mjs', ['--project', 'njpbs-site']], ['backfill-video-previews.mjs', []]]) {
      const run = start(script, args, credential);
      expect(run.status, `${script}: ${run.stderr}`).toBe(0);
      expect(JSON.parse(run.stdout)).toMatchObject({ apply: false });
    }
    const failed = start('queue-transcript-drafts.mjs', ['--project', 'njpbs-site'], 'private text');
    expect(failed.status).toBe(1);
    expect(failed.stderr.trim()).toBe('The draft queue command failed: SyntaxError');
  });
});
