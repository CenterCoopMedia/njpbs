import { clearEmulatorFirestore, isolatedFirestore } from "../helpers/emulator-firestore.js";
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import admin from '../helpers/firebase-admin.js';
import previews from '../../functions/video-previews.js';
import jobs from '../../functions/lib/video-preview-job.js';
import processors from '../../functions/lib/video-preview-processor.js';

const PROJECT = 'demo-njpbs';
const config = { source: { prefix: '' }, workflowArn: 'arn:aws:states:us-east-2:123456789012:stateMachine:preview' };
let db;

beforeAll(() => {
  if (!admin.apps.length) admin.initializeApp({ projectId: PROJECT });
  db = isolatedFirestore("video-preview-tick.test.js");
});
beforeEach(async () => {
  await clearEmulatorFirestore(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' }, db);
});
afterAll(async () => {
  await Promise.all(admin.apps.map(app => app.delete()));
});

async function seed(count = 2) {
  const entries = Array.from({ length: count }, (_, index) => {
    const asset = { id: `asset-${index}`, sourceId: 'video-library', objectKey: `objects/${index}.mov`,
      objectVersionId: 'original-v1', sizeBytes: 123, lifecycle: 'active' };
    const job = { ...jobs.pendingPreview(asset), phase: 'running' };
    job.executionArn = processors.executionArn(config.workflowArn, job);
    return { asset, job };
  }).sort((a, b) => a.job.id.localeCompare(b.job.id));
  await Promise.all(entries.flatMap(({ asset, job }) => [
    db.collection('mediaSourceAssets').doc(asset.id).set(asset),
    db.collection(jobs.PREVIEW_JOBS).doc(job.id).set(job),
  ]));
  return entries;
}

function succeeded(job) {
  const prefix = `outputs/${job.id}/${job.attemptId}/`;
  return { status: 'SUCCEEDED', output: JSON.stringify({ id: job.id, attemptId: job.attemptId,
    web: { objectKey: `${prefix}preview.mp4`, objectVersionId: 'web-v1', sizeBytes: 50, mimeType: 'video/mp4' },
    poster: { objectKey: `${prefix}preview-poster.0000000.jpg`, objectVersionId: 'poster-v1', sizeBytes: 5, mimeType: 'image/jpeg' } }) };
}

it('finalizes a finished job behind a still-running job in the same tick', async () => {
  const [running, finished] = await seed();
  const processor = processors.createVideoPreviewProcessor(config, { client: { send: async command =>
    command.input.executionArn === running.job.executionArn ? { status: 'RUNNING' } : succeeded(finished.job) } });
  await previews.processPreviewTick({ firestore: db, config, processor });
  expect((await db.collection(jobs.PREVIEW_JOBS).doc(running.job.id).get()).data()).toMatchObject({ active: true, phase: 'running' });
  expect((await db.collection(jobs.PREVIEW_JOBS).doc(finished.job.id).get()).data()).toMatchObject({ active: false, phase: 'ready' });
  expect((await db.collection('mediaSourceAssets').doc(finished.asset.id).get()).data().rendition).toMatchObject({ state: 'ready', attemptId: finished.job.attemptId });
});

it('continues to the next job after a provider failure', async () => {
  const [failed, finished] = await seed();
  const processor = processors.createVideoPreviewProcessor(config, { client: { send: async command => {
    if (command.input.executionArn === failed.job.executionArn) throw Error('Provider unavailable');
    return succeeded(finished.job);
  } } });
  await previews.processPreviewTick({ firestore: db, config, processor });
  expect((await db.collection(jobs.PREVIEW_JOBS).doc(failed.job.id).get()).data()).toMatchObject({ active: true, failures: 1 });
  expect((await db.collection('mediaSourceAssets').doc(finished.asset.id).get()).data().rendition.state).toBe('ready');
});

it('finds the finished viewing copy after an hour without an answer from the provider', async () => {
  const [{ asset, job }] = await seed(1);
  let away = true;
  const processor = processors.createVideoPreviewProcessor(config, { client: { send: async () => {
    if (away) throw Object.assign(new Error('connect ETIMEDOUT'), { name: 'TimeoutError' });
    return succeeded(job);
  } } });
  const start = Date.now();
  const tick = minute => previews.processPreviewTick({ firestore: db, config, processor, now: () => start + minute * 60_000 });
  const rendition = async () => (await db.collection('mediaSourceAssets').doc(asset.id).get()).data().rendition;
  for (let minute = 0; minute < 60; minute++) await tick(minute);
  expect(await rendition()).toBeUndefined();
  away = false;
  await tick(60);
  expect(await rendition()).toMatchObject({ state: 'ready', attemptId: job.attemptId });
});

it.each([
  ['the workflow does not know the conversion', () => { throw Object.assign(new Error('gone'), { name: 'ExecutionDoesNotExist' }); }, 'conversion_failed'],
  ['the provider refuses the check', () => { throw Object.assign(new Error('denied'), { name: 'AccessDeniedException', $metadata: { httpStatusCode: 403 } }); }, 'processing_failed'],
  ['the output cannot be read', () => ({ status: 'SUCCEEDED', output: '{' }), 'processing_failed'],
  ['the output names another attempt', job => succeeded({ ...job, attemptId: 'other' }), 'processing_failed'],
])('ends the job at once when %s', async (_name, answer, errorCode) => {
  const [{ asset, job }] = await seed(1);
  const processor = processors.createVideoPreviewProcessor(config, { client: { send: async () => answer(job) } });
  await previews.processPreviewTick({ firestore: db, config, processor });
  expect((await db.collection(jobs.PREVIEW_JOBS).doc(job.id).get()).data()).toMatchObject({ active: false, phase: 'failed' });
  expect((await db.collection('mediaSourceAssets').doc(asset.id).get()).data().rendition).toMatchObject({ state: 'failed', errorCode });
});

it.each([
  ['ThrottlingException', 400],
  ['RequestTimeout', 400],
  ['TooManyRequestsException', 429],
  ['ServiceUnavailable', 503],
])('keeps the same attempt after a %s response', async (name, httpStatusCode) => {
  const [{ job }] = await seed(1);
  const processor = processors.createVideoPreviewProcessor(config, { client: { send: async () => {
    throw Object.assign(new Error('check unanswered'), { name, $metadata: { httpStatusCode } });
  } } });
  await previews.processPreviewTick({ firestore: db, config, processor });
  expect((await db.collection(jobs.PREVIEW_JOBS).doc(job.id).get()).data()).toMatchObject({
    active: true, phase: 'running', attemptId: job.attemptId, failures: 1,
  });
});

it('ends a job whose original is gone from storage', async () => {
  const [{ asset, job }] = await seed(1);
  await db.collection(jobs.PREVIEW_JOBS).doc(job.id).update({ phase: 'pending' });
  const processor = processors.createVideoPreviewProcessor(config, {
    s3: { send: async () => { throw Object.assign(new Error('missing'), { name: 'NotFound', $metadata: { httpStatusCode: 404 } }); } },
    client: { send: async () => { throw new Error('must not start'); } },
  });
  await previews.processPreviewTick({ firestore: db, config, processor });
  expect((await db.collection('mediaSourceAssets').doc(asset.id).get()).data().rendition).toMatchObject({ state: 'failed', errorCode: 'source_unavailable' });
});

it('gives a sixth video its turn while five longer ones run', async () => {
  const entries = await seed(6);
  const sixth = entries[5];
  const processor = processors.createVideoPreviewProcessor(config, { client: { send: async command =>
    command.input.executionArn === sixth.job.executionArn ? succeeded(sixth.job) : { status: 'RUNNING' } } });
  const start = Date.now();
  for (let minute = 0; minute < 2; minute++)
    await previews.processPreviewTick({ firestore: db, config, processor, now: () => start + minute * 60_000 });
  expect((await db.collection('mediaSourceAssets').doc(sixth.asset.id).get()).data().rendition?.state).toBe('ready');
});

it('uses all five batch slots for eligible jobs, including a lease expiring now', async () => {
  const entries = await seed(7);
  const now = Date.now();
  await Promise.all(entries.map(({ job }, index) => db.collection(jobs.PREVIEW_JOBS).doc(job.id)
    .update({ leaseUntil: index === 0 ? now + 300_000 : now })));
  const checked = [];
  await previews.processPreviewTick({ firestore: db, config, now: () => now, processor: async job => { checked.push(job.id); } });
  expect(checked).toEqual(entries.slice(1, 6).map(({ job }) => job.id));
});

it('leaves upload admission holds untouched while checking active jobs', async () => {
  const entries = await seed();
  const hold = { active: true, phase: 'reserved', actorUid: 'uploading-editor' };
  const holds = Array.from({ length: 5 }, (_, index) => db.collection(jobs.PREVIEW_JOBS).doc(`00-upload-hold-${index}`));
  await Promise.all(holds.map(ref => ref.set(hold)));
  const processor = processors.createVideoPreviewProcessor(config, { client: { send: async () => ({ status: 'RUNNING' }) } });
  const result = await previews.processPreviewTick({ firestore: db, config, processor });
  expect(result.jobs.map(job => job.jobId)).toEqual(entries.map(({ job }) => job.id));
  expect((await Promise.all(holds.map(ref => ref.get()))).map(snapshot => snapshot.data())).toEqual(holds.map(() => hold));
});
