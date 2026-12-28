import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import check from '../../functions/lib/video-transcript-name-check.js';
import passages from '../../functions/lib/video-transcript-name-passages.js';
import contract from '../../functions/lib/video-transcript-contract.js';
import handlers from '../../functions/video-transcript-worker.js';
import worker from '../../functions/lib/video-transcript-worker.js';
import { updateSiteNames } from '../../functions/lib/video-transcript-site-names.js';
import { clearEmulatorFirestore, isolatedFirestore } from '../helpers/emulator-firestore.js';

const db = isolatedFirestore('transcript-name-check');
const now = 1_800_000_000_000;
const id = 'a'.repeat(64);
const source = { id: 'video-library', bucket: 'originals', prefix: '' };
const known = ['Ada Example', 'Ben Sample', 'Cleo McMarsh', 'WXYZ'];
const passage = (text, confidence = 0.99, start = 0) => ({ startSeconds: start, endSeconds: start + 10, speaker: 'spk_0', text,
  words: text.split(' ').map((word, index) => ({ startSeconds: start + index / 10, endSeconds: start + index / 10, text: word, confidence })) });

describe('the passages for the second run', () => {
  const chosen = segments => passages.passagesToCheck(segments, known).map(({ index }) => index);

  it('takes a word that is close to a known name, and an unsure name', () => {
    expect(chosen([
      passage('We met Ada Exampel here.'),
      passage('that is cleo mac marsh on a tuesday'),
      passage('We asked the VBZ about it.', 0.5),
      // Right names, words without a name, and a sure name that is not close.
      passage('We met Ada Example and Sample.'),
      passage('and we did not know about it.', 0.2),
      passage('We asked Dora Other about it.'),
    ])).toEqual([0, 1, 2]);
    expect(passages.passagesToCheck([passage('We met Ada Exampel here.')], [])).toEqual([]);
  });

  it('leaves out the people of a place, and a word near an acronym', () => {
    const near = text => passages.passagesToCheck([passage(text)], ['New Sample', 'WXYZ', 'Mirro']).length;
    expect(['many new samplers came.', 'Los samplanos, dicen.', 'We met Wxyza there.'].map(near)).toEqual([0, 0, 0]);
    expect(['many new sampels came.', 'We asked the WXYS.', 'We met Mirr there.'].map(near)).toEqual([1, 1, 1]);
  });

  it('gives the close names first and 15 names at most', () => {
    const many = [...Array.from({ length: 30 }, (_, index) => `Person ${String.fromCharCode(65 + index)}qqqq`), 'x'.repeat(81), 'Ada Example'];
    const [{ names, ...rest }] = passages.passagesToCheck([passage('We met Ada Exampel here.')], many);
    expect(rest).toEqual({ index: 0, startSeconds: 0, endSeconds: 10 });
    expect([names[0], names.length]).toEqual(['Ada Example', 15]);
  });

  it('takes a short last name alone near a word that stands there as a name', () => {
    const near = text => passages.passagesToCheck([passage(text)], ['Dora Pou', 'Tom Zean']).length;
    expect(['We asked Poe about it.', 'We asked Zane about it.', 'We asked Zeen about it.'].map(near)).toEqual([1, 1, 1]);
    expect(['We put it there.', 'Put it there.', 'We asked Pou about it.', 'We asked Kim about it.'].map(near)).toEqual([0, 0, 0, 0]);
  });

  it('takes 100 passages at most, those with a close name first', () => {
    const rows = Array.from({ length: 150 }, (_, index) => index < 120 ? passage('We asked the VBZ about it.', 0.5) : passage('We met Ada Exampel here.'));
    const indexes = chosen(rows);
    expect(indexes).toHaveLength(100);
    expect(indexes.filter(index => index >= 120)).toHaveLength(30);
  });
});

describe('the names that the second run heard', () => {
  it.each([
    ['We met Ada Exampel, here.', 'We met Ada Example, here.', [{ from: 'Exampel', to: 'Example' }]],
    ['that is cleo mac marsh on a tuesday', 'That is Cleo McMarsh on a Tuesday.', [{ from: 'mac marsh', to: 'McMarsh' }]],
    ["We asked the VBZ's lawyer.", "We asked the WXYZ's lawyer.", [{ from: 'VBZ', to: 'WXYZ' }]],
    ["this is um that's that's uh cleo mac marsh on a tuesday", "This is that's Cleo McMarsh on a Tuesday.", [{ from: 'mac marsh', to: 'McMarsh' }]],
    // The second run lost the word beside the name.
    ['We met Ada Exampel here.', 'We met Ada Example.', [{ from: 'Exampel', to: 'Example' }]],
    // A name that is not close replaces the whole other name, and small words beside it stay.
    ['We met Dora Other here.', 'We met Ada Example here.', [{ from: 'Dora Other', to: 'Ada Example' }]],
    ['We asked the VBZ.', 'We asked WXYZ.', [{ from: 'VBZ', to: 'WXYZ' }]],
    // Lost words, a new name where nobody was named, other words, and a change of more than four words.
    ['We met Ben Sample and his brother at the river.', 'We met Ben Sample.', []],
    ['We met here.', 'We met Ada Example here.', []],
    ['We met Dora Other here.', 'We met Dora Mother here.', []],
    ['We saw one two three four five here.', 'We saw Ada Example here.', []],
    ['We met him here.', 'We met with Ada Example here.', []],
    ['', 'Ada Example', []],
    ['We asked the WXYZS.', 'We asked the WXYZ.', [{ from: 'WXYZS', to: 'WXYZ' }]],
    // A short word also counts, because the model heard the name.
    ['We met Samp there.', 'We met Sample there.', [{ from: 'Samp', to: 'Sample' }]],
    // The people of a place, and a word in place of an acronym.
    ['We met many Samplers, here.', 'We met many Sample, here.', []],
    ['los samplanos dicen que no', 'los Sample que no', []],
    ['We asked Wendy about it.', 'We asked WXYZ about it.', []],
  ])('%s', (text, heard, expected) => expect(check.heardNames(text, heard, known)).toEqual(expected));
});

it('hears a short last name alone in place of a name, and not of an ordinary word', () => {
  const heard = (text, again) => check.heardNames(text, again, ['Dora Pou', 'Tom Zean']);
  expect(heard('We asked Poe about it.', 'We asked Pou about it.')).toEqual([{ from: 'Poe', to: 'Pou' }]);
  expect(heard('We asked Zane about it.', 'We asked Zean about it.')).toEqual([{ from: 'Zane', to: 'Zean' }]);
  expect(heard('We put it there.', 'We Pou it there.')).toEqual([]);
  expect(heard('They are zen about it.', 'They are Zean about it.')).toEqual([]);
});

const asset = { sourceId: source.id, lifecycle: 'active', objectKey: 'original.mp4', objectVersionId: 'v1', sizeBytes: 100,
  rendition: { state: 'ready', web: { objectKey: 'outputs/asset/web.mp4', objectVersionId: 'web1', sizeBytes: 50 } } };
const transcript = fields => ({ id, assetId: 'one', sourceId: source.id, sourceBucket: source.bucket, sourceObjectKey: 'original.mp4',
  sourceObjectVersionId: 'v1', sourceSizeBytes: 100, input: asset.rendition.web, durationSeconds: 60, languageCode: 'en-US',
  provider: 'local', phase: 'ready', active: false, knownNames: known, ...fields });
const jobRef = db.doc(`${check.NAME_CHECKS}/${id}`);
const read = async ref => (await ref.get()).data();
const me = { id: worker.WORKER_ID, rank: 0 };
const slot = () => read(db.doc(`${worker.WORKERS}/${me.id}`));

let processor;
const queued = { transcriptId: id, active: true, phase: 'queued', attempt: 0, leaseToken: null, leaseUntil: 0, createdAt: now - 1 };
const args = (request, fields = {}) => ({ firestore: db, source, worker: me, processor, now, log: { warn: vi.fn() }, assertBillingEnabled: async () => {}, request, ...fields });
const claim = fields => check.claimNameCheck(args(undefined, fields));
const waiting = () => db.doc(`${worker.JOBS}/${'b'.repeat(64)}`).set({ provider: 'local', active: true });

async function startCheck() {
  await clearEmulatorFirestore(
  `http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${db.projectId}/databases/(default)/documents`,
  { method: 'DELETE' }, db);
  processor = {
    readOriginal: vi.fn(async () => [passage('Nothing here.'), passage('We met Ada Exampel here.', 0.9, 10)]),
    signInput: vi.fn(async () => ({ url: 'signed' })),
    cleanupAudio: vi.fn(async () => {}),
    prepareLocalInputs: vi.fn(async () => {}),
  };
  await Promise.all([db.doc('mediaSourceAssets/one').set(asset), db.doc(`${worker.JOBS}/${id}`).set(transcript()), jobRef.set(queued)]);
}

describe('the second run as a job', () => {
  beforeEach(startCheck);

  it('gives the passages to the worker and keeps the names, not the text', async () => {
    const job = await claim();
    expect(job).toMatchObject({ kind: 'names', id, languageCode: 'en-US', durationSeconds: 60, input: { url: 'signed' },
      passages: [{ index: 1, startSeconds: 10, endSeconds: 20 }] });
    expect(processor.signInput).toHaveBeenCalledWith(expect.objectContaining({ id }), { collection: check.NAME_CHECKS, id });
    expect(await slot()).toMatchObject({ kind: 'names', jobId: id });
    const held = { jobId: id, leaseToken: job.leaseToken };
    expect(await check.heartbeatNameCheck(args(held, { now: now + 30_000 }))).toEqual({ leaseUntil: now + 150_000 });
    await check.completeNameCheck(args({ ...held, passages: [{ index: 0, text: 'Ada Example' }, { index: 1, text: 'We met Ada Example.' }] }));
    const saved = await read(db.doc(`${worker.JOBS}/${id}`));
    expect(saved.heardNames).toEqual([{ index: 1, from: 'Exampel', to: 'Example' }]);
    expect(await read(jobRef)).toMatchObject({ active: false, phase: 'complete', found: 1, passages: 1 });
    expect(await slot()).toMatchObject({ kind: null, jobId: null });
    expect(await read(db.doc(`mediaTranscriptNames/month-${new Date(now).toISOString().slice(0, 7)}`))).toEqual({ checked: 1, heard: 1 });
    await expect(check.completeNameCheck(args({ ...held, passages: [] }))).rejects.toMatchObject({ status: 409 });
  });

  it.each([
    ['delete the video', () => db.doc('mediaSourceAssets/one').update({ lifecycle: 'deleted' })],
    ['replace the video', () => db.doc('mediaSourceAssets/one').update({ objectVersionId: 'v2' })],
    ['review the transcript', () => db.doc(`${worker.JOBS}/${id}`).update({ reviewedRevision: 0 })],
  ])('ends at the next heartbeat when staff %s', async (_, change) => {
    const { leaseToken } = await claim();
    await change();
    await expect(check.heartbeatNameCheck(args({ jobId: id, leaseToken }))).rejects.toMatchObject({ status: 409 });
    expect(await read(jobRef)).toMatchObject({ active: false, phase: 'unavailable', leaseToken: null });
    expect(await slot()).toMatchObject({ kind: null, jobId: null });
  });

  it('keeps no names of a video that staff delete while the result is read', async () => {
    const { leaseToken } = await claim();
    processor.readOriginal.mockImplementation(async () => {
      await db.doc('mediaSourceAssets/one').update({ lifecycle: 'deleted' });
      return [passage('Nothing here.'), passage('We met Ada Exampel here.')];
    });
    await check.completeNameCheck(args({ jobId: id, leaseToken, passages: [{ index: 1, text: 'We met Ada Example here.' }] }));
    expect(await read(jobRef)).toMatchObject({ active: false, phase: 'unavailable' });
    expect(await read(db.doc(`${worker.JOBS}/${id}`))).not.toHaveProperty('heardNames');
  });

  it('never takes the slot from the transcription that the worker does now', async () => {
    const { leaseToken } = await claim();
    const transcription = { kind: 'transcription', jobId: 'b'.repeat(64), leaseUntil: now + 90_000, lastSeenAt: now, rank: 0 };
    const slotRef = db.doc(`${worker.WORKERS}/${me.id}`);
    await slotRef.set(transcription);
    const old = { jobId: id, leaseToken };
    for (const late of [
      () => check.heartbeatNameCheck(args(old)),
      () => check.failNameCheck(args({ ...old, errorCode: 'names_processing_failed' })),
      () => check.failNameCheck(args({ ...old, errorCode: 'worker_busy' })),
      () => check.completeNameCheck(args({ ...old, passages: [] })),
    ]) await expect(late()).rejects.toMatchObject({ status: 409 });
    // A late claim does not take it either.
    expect(await claim()).toBeNull();
    expect(await slot()).toEqual(transcription);
    expect(await read(jobRef)).toMatchObject({ active: true, phase: 'running' });
  });

  it('keeps nothing when the worker loses the job during the storage read', async () => {
    const { leaseToken } = await claim();
    processor.readOriginal.mockImplementation(async () => {
      await check.failNameCheck(args({ jobId: id, leaseToken, errorCode: 'worker_busy' }));
      return [passage('Nothing here.'), passage('We met Ada Exampel here.')];
    });
    await expect(check.completeNameCheck(args({ jobId: id, leaseToken, passages: [{ index: 1, text: 'We met Ada Example here.' }] })))
      .rejects.toMatchObject({ status: 409 });
    expect(await read(jobRef)).toMatchObject({ active: true, phase: 'queued' });
    expect(await read(db.doc(`${worker.JOBS}/${id}`))).not.toHaveProperty('heardNames');
  });

  it('gives no audio of a video that staff delete during the signing, or while spending is stopped', async () => {
    await expect(claim({ assertBillingEnabled: async () => { throw new Error('stopped'); } })).rejects.toThrow('stopped');
    expect(processor.signInput).not.toHaveBeenCalled();
    processor.signInput.mockImplementation(async () => {
      await db.doc('mediaSourceAssets/one').update({ lifecycle: 'deleted' });
      return { url: 'signed' };
    });
    expect(await claim()).toBeNull();
    expect((await read(jobRef)).leaseToken).toBeNull();
  });

  it('marks its audio for the cleanup when it ends', async () => {
    const use = db.doc('mediaTranscriptAudioUses/one');
    await use.set({ state: 'active', owners: [{ collection: check.NAME_CHECKS, id }] });
    const { leaseToken } = await claim();
    expect(await read(use)).not.toHaveProperty('cleanupPendingAt');
    await check.completeNameCheck(args({ jobId: id, leaseToken, passages: [] }));
    expect(await read(use)).toMatchObject({ cleanupPendingAt: now });
  });

  it('goes back when other work opens, without a lost attempt', async () => {
    const { leaseToken } = await claim();
    await waiting();
    await expect(check.heartbeatNameCheck(args({ jobId: id, leaseToken }))).rejects.toMatchObject({ status: 409 });
    expect(await read(jobRef)).toMatchObject({ active: true, phase: 'queued', attempt: 0, leaseUntil: 0 });
    expect(await slot()).toMatchObject({ kind: null, jobId: null });
  });

  it('ends after three attempts, and a busy computer does not count', async () => {
    const attempt = async errorCode => check.failNameCheck(args({ jobId: id, leaseToken: (await claim()).leaseToken, errorCode }));
    await attempt('worker_busy');
    expect(await slot()).toMatchObject({ busy: true });
    for (let count = 0; count < 3; count++) await attempt('names_processing_failed');
    expect(await claim()).toBeNull();
    expect(await read(jobRef)).toMatchObject({ active: false, phase: 'unavailable', attempt: 3 });
  });

  it('gives a lost lease to the next claim, and only a main worker gets a job', async () => {
    const first = await claim();
    expect(await claim({ worker: { id: 'other', rank: 0 } })).toBeNull();
    expect(await claim({ worker: { id: 'other', rank: 1 }, now: now + 200_000 })).toBeNull();
    const second = await claim({ worker: { id: 'other', rank: 0 }, now: now + 200_000 });
    expect(second.leaseToken).not.toBe(first.leaseToken);
    await expect(check.heartbeatNameCheck(args({ jobId: id, leaseToken: first.leaseToken }))).rejects.toMatchObject({ status: 409 });
  });

  it.each([
    ['is reviewed', { reviewedRevision: 0 }],
    ['has no known names', { knownNames: [] }],
    ['is for another original', { sourceObjectVersionId: 'v0' }],
  ])('ends when the transcript %s', async (_, fields) => {
    await db.doc(`${worker.JOBS}/${id}`).set(transcript(fields));
    expect(await claim()).toBeNull();
    expect(await read(jobRef)).toMatchObject({ active: false, phase: 'unavailable' });
    expect(processor.signInput).not.toHaveBeenCalled();
  });

  it('gives the next check at once when one ends without a passage', async () => {
    const newer = 'c'.repeat(64);
    await Promise.all([db.doc(`${worker.JOBS}/${newer}`).set(transcript({ id: newer })),
      db.doc(`${check.NAME_CHECKS}/${newer}`).set({ ...queued, transcriptId: newer, createdAt: now })]);
    processor.readOriginal.mockResolvedValueOnce([passage('Nothing here.')]);
    expect(await claim()).toMatchObject({ id });
    expect(await read(db.doc(`${check.NAME_CHECKS}/${newer}`))).toMatchObject({ active: false, phase: 'complete', passages: 0 });
  });

  it('prepares no audio when no passage can have a wrong name', async () => {
    processor.readOriginal.mockResolvedValue([passage('Nothing here.')]);
    expect(await claim()).toBeNull();
    expect(await read(jobRef)).toMatchObject({ active: false, phase: 'complete' });
    expect(processor.signInput).not.toHaveBeenCalled();
  });

  it.each([
    ['audio_preparation_waiting', { active: true, attempt: 0 }],
    ['audio_preparation_failed', { active: false, phase: 'unavailable' }],
    ['audio_input_changed', { active: true, attempt: 1 }],
  ])('answers %s from the audio', async (code, expected) => {
    processor.signInput.mockRejectedValue(Object.assign(new Error(code), { code }));
    expect(await claim()).toBeNull();
    expect(await read(jobRef)).toMatchObject(expected);
  });

  it('reaches only an idle worker that can check names', async () => {
    const token = 'A'.repeat(48);
    const auth = { enabled: true, workerId: me.id, tokenSha256: createHash('sha256').update(token).digest('hex') };
    const post = async (operation, body) => {
      const res = { set: vi.fn(), status: vi.fn(() => res), json: vi.fn(() => res) };
      await handlers.createWorkerHandler(operation, { firestore: db, processor, readAuth: async () => auth, clock: () => now,
        configFn: () => ({ enabled: true, localEnabled: true, source }), assertBillingEnabledFn: async () => {} })(
        { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body }, res);
      return { status: res.status.mock.calls[0][0], body: res.json.mock.calls[0][0] };
    };
    for (const body of [{}, { busy: true, names: true }]) expect((await post('claim', body)).body).toEqual({ success: true, job: null, retryAfterSeconds: 30 });
    for (const sounds of ['a', ['a'], Array(101).fill(id)]) expect((await post('claim', { sounds })).status).toBe(400);
    const full = Array.from({ length: worker.MAX_SOUNDS }, (_, index) => String(index).padStart(64, '0'));
    expect((await post('claim', { busy: true, sounds: full })).status).toBe(200);
    await waiting();
    // Also a worker with other work hears which sounds it can delete.
    for (const body of [{ busy: true }, { names: true }])
      expect((await post('claim', { ...body, sounds: [id, 'c'.repeat(64)] })).body).toMatchObject({ job: null, sounds: { [id]: true, ['c'.repeat(64)]: false } });
    expect((await post('claim', { names: true })).body.job).toBeNull();
    await db.doc(`${worker.JOBS}/${'b'.repeat(64)}`).delete();
    const { job } = (await post('claim', { names: true })).body;
    const held = { kind: 'names', jobId: id, leaseToken: job.leaseToken };
    expect((await post('heartbeat', { ...held, stage: 'transcribing' })).body).toEqual({ success: true, leaseUntil: now + 120_000 });
    expect((await post('heartbeat', { ...held, stage: 'aligning' })).status).toBe(400);
    expect((await post('complete', { ...held, passages: [{ index: 1 }] })).status).toBe(400);
    expect((await post('complete', { ...held, passages: [{ index: 1, text: 'We met Ada Example here.' }] })).body).toEqual({ success: true, completed: true });
    expect(processor.cleanupAudio).toHaveBeenCalledTimes(1);
  });

  it('gives the same lease again when the answer to a claim got lost', async () => {
    const first = await claim();
    for (let count = 0; count < 4; count++)
      expect(await claim({ now: now + 1000 })).toMatchObject({ leaseToken: first.leaseToken, leaseUntil: first.leaseUntil });
    expect(await read(jobRef)).toMatchObject({ active: true, attempt: 1 });
    // After the lease ends, it is a new attempt.
    expect((await claim({ now: now + 200_000 })).leaseToken).not.toBe(first.leaseToken);
    expect(await read(jobRef)).toMatchObject({ attempt: 2 });
  });
});

describe('the answer of the second run', () => {
  beforeEach(startCheck);

  it('keeps no heard words that are not the name', async () => {
    await db.doc(`${worker.JOBS}/${id}`).update({ knownNames: ['Gov. Example', 'Benjamin Sample'] });
    processor.readOriginal.mockResolvedValue([passage('We met Governor Example and Ben Sampel.', 0.5)]);
    const { leaseToken } = await claim();
    await check.completeNameCheck(args({ jobId: id, leaseToken, passages: [{ index: 0, text: 'We met Gov. Example and Benjamin Sample.' }] }));
    expect((await read(db.doc(`${worker.JOBS}/${id}`))).heardNames).toEqual([{ index: 0, from: 'Ben Sampel', to: 'Benjamin Sample' }]);
  });
});

describe('with the sound that the worker still has', () => {
  beforeEach(startCheck);
  const sha256 = 'f'.repeat(64);
  const audioInput = { receipt: { output: { sha256, sizeBytes: 7 } } };
  const withSound = fields => db.doc(`${worker.JOBS}/${id}`).set(transcript({ audioInput, ...fields }));

  it('prepares no audio, and else prepares it again', async () => {
    await withSound();
    expect((await claim({ request: { sounds: ['b'.repeat(64), id] } })).input).toEqual({ storage: 'worker', sha256, sizeBytes: 7 });
    expect(processor.signInput).not.toHaveBeenCalled();
    // The file was not the right one, so the worker deleted it.
    const { leaseToken } = await read(jobRef);
    await check.failNameCheck(args({ jobId: id, leaseToken, errorCode: 'names_input_failed' }));
    expect((await claim({ request: { sounds: ['b'.repeat(64)] } })).input).toEqual({ url: 'signed' });
    expect(processor.signInput).toHaveBeenCalledTimes(1);
  });

  it('never uses the video file of a transcript from before the prepared audio', async () => {
    expect((await claim({ request: { sounds: [id] } })).input).toEqual({ url: 'signed' });
  });

  it.each([
    ['waits', () => {}, true],
    ['is complete', () => jobRef.update({ active: false }), false],
    ['was never opened', () => jobRef.delete(), false],
    ['is for a deleted video', () => db.doc('mediaSourceAssets/one').update({ lifecycle: 'deleted' }), false],
    ['is for a video without a record', () => db.doc('mediaSourceAssets/one').delete(), false],
    ['is for a reviewed transcript', () => withSound({ reviewedRevision: 0 }), false],
  ])('tells the worker whether to keep it when the check %s', async (_, change, needed) => {
    await change();
    expect(await check.neededSounds(args({ sounds: [id] }))).toEqual({ [id]: needed });
  });

  it('answers for the first sounds of a long list only', async () => {
    const ids = [...'abcde'].map(letter => letter.repeat(64));
    expect(Object.keys(await check.neededSounds(args({ sounds: ids })))).toEqual(ids.slice(0, 3));
  });

  it.each([
    ['a name that can be wrong', 'We met Ada Exampel here.', {}, true, true],
    ['no such name', 'We met Ada Example here.', {}, false, false],
    ['no words', null, {}, false, false],
    ['no known names', 'We met Ada Exampel here.', { knownNames: [] }, false, false],
    ['only a video file as its input', 'We met Ada Exampel here.', { audioInput: null }, true, false],
    ['a worker that checks no names', 'We met Ada Exampel here.', {}, true, false, { id: 'other', rank: 1 }],
  ])('opens a check and keeps the sound only when it has a use: %s', async (_, text, fields, opened, keepSound, by = me) => {
    const leaseToken = '12345678-1234-4234-8234-123456789abc';
    await Promise.all([jobRef.delete(),
      withSound({ phase: 'running', active: true, workerId: by.id, localLeaseToken: leaseToken, localLeaseUntil: now + 1000, maxSpeakers: 2, ...fields }),
      db.doc(`${worker.WORKERS}/${by.id}`).set({ kind: 'transcription', jobId: id, leaseUntil: now + 1000, rank: by.rank })]);
    const complete = () => worker.completeLocalJob(args({ jobId: id, leaseToken, engineRevision: worker.LOCAL_ENGINE,
      segments: text ? [passage(text)] : [] }, { worker: by, writeExports: async () => ({ 'segments.json': 'v1' }) }));
    expect(await complete()).toEqual({ completed: true, keepSound });
    expect((await jobRef.get()).exists).toBe(opened);
    // The first answer can get lost.
    expect(await complete()).toEqual({ completed: true, keepSound });
  });
});

it('hears and shows a name that only the site has', async () => {
  await startCheck();
  const leaseToken = '12345678-1234-4234-8234-123456789abc';
  await Promise.all([jobRef.delete(),
    db.doc(`${worker.JOBS}/${id}`).set(transcript({ phase: 'running', active: true, knownNames: [], workerId: me.id, localLeaseToken: leaseToken, localLeaseUntil: now + 1000, maxSpeakers: 2 })),
    db.doc(`${worker.WORKERS}/${me.id}`).set({ kind: 'transcription', jobId: id, leaseUntil: now + 1000, rank: 0 }),
    db.doc('cmsPosts/one').set({ publiclyVisible: true, published: { metadata: { title: 'We met Dora Kean' }, blocks: [] } })]);
  await updateSiteNames({ firestore: db, kind: 'story', after: await db.doc('cmsPosts/one').get() });
  // The last names are too far apart for the choice of passages by letters.
  const segments = [passage('Nothing here.'), passage("It is Dora Kane's idea. Everybody knew Kane.", 0.9, 10)];
  processor.readOriginal.mockResolvedValue(segments);
  await worker.completeLocalJob(args({ jobId: id, leaseToken, engineRevision: worker.LOCAL_ENGINE, segments }, { writeExports: async () => ({ 'segments.json': 'v1' }) }));
  const shown = async () => contract.transcriptPage({ createdAt: '2026-12-01', updatedAt: '2026-12-01', ...await read(db.doc(`${worker.JOBS}/${id}`)) }, segments).segments[1].nameSuggestions;
  expect(await shown()).toEqual([{ from: 'Dora Kane', to: 'Dora Kean' }]);
  const job = await claim();
  expect(job.passages).toEqual([{ index: 1, startSeconds: 10, endSeconds: 20, names: ['Dora Kean'] }]);
  await check.completeNameCheck(args({ jobId: id, leaseToken: job.leaseToken, passages: [{ index: 1, text: "It is Dora Kean's idea. Everybody knew Kean." }] }));
  expect((await read(db.doc(`${worker.JOBS}/${id}`))).heardNames).toHaveLength(2);
  expect(await shown()).toEqual([{ from: 'Dora Kane', to: 'Dora Kean' }]);
  // Staff correct the full name first.
  segments[1].text = "It is Dora Kean's idea. Everybody knew Kane.";
  expect(await shown()).toEqual([{ from: 'Kane', to: 'Kean' }]);
});

it('shows the heard names until staff change the words or review the transcript', () => {
  const shown = (text, fields) => contract.transcriptPage({ ...transcript(), createdAt: '2026-12-01', updatedAt: '2026-12-01', totalSegments: 1,
    heardNames: [{ index: 0, from: 'VBZ', to: 'WXYZ' }, { index: 0, from: 'Exampel', to: 'Example' }, { index: 1, from: 'We', to: 'WXYZ' }], ...fields },
  [passage(text)]).segments[0].nameSuggestions;
  expect(shown('We asked Ada Exampel at VBZ.')).toEqual([{ from: 'Ada Exampel', to: 'Ada Example' }, { from: 'VBZ', to: 'WXYZ' }]);
  expect(shown('We asked her at WXYZ.')).toBeUndefined();
  // A name that was stored before the rule for it.
  expect(shown('We met Governor Example.', { knownNames: ['Gov. Example'], heardNames: [{ index: 0, from: 'Governor', to: 'Gov' }] })).toBeUndefined();
  expect(shown('We asked Ada Exampel at VBZ.', { reviewedRevision: 0 })).toBeUndefined();
});
