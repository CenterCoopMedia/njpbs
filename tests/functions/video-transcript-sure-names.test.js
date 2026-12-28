import { beforeEach, describe, expect, it, vi } from 'vitest';
import sure from '../../functions/lib/video-transcript-sure-names.js';
import corrected from '../../functions/lib/video-transcript-corrected-names.js';
import contract from '../../functions/lib/video-transcript-contract.js';
import names from '../../functions/lib/video-transcript-names.js';
import passages from '../../functions/lib/video-transcript-name-passages.js';
import rerun from '../../functions/lib/video-transcript-rerun.js';
import nle from '../../functions/lib/video-transcript-nle.js';
import { argumentsFor, correctDrafts } from '../../scripts/correct-transcript-names.mjs';
import { clearEmulatorFirestore, isolatedFirestore } from '../helpers/emulator-firestore.js';

const db = isolatedFirestore('transcript-sure-names');
const id = 'a'.repeat(64);
const now = 1_800_000_000_000;
const jobRef = db.doc(`mediaSourceTranscriptJobs/${id}`);
const checkRef = db.doc(`${names.NAME_CHECKS}/${id}`);
const read = async ref => (await ref.get()).data();
const passage = (text, start = 0) => ({ startSeconds: start, endSeconds: start + 10, speaker: 'spk_0', text,
  words: text.split(' ').map((word, index) => ({ startSeconds: start + index, endSeconds: start + index + 0.5, text: word, confidence: 0.9 })) });
const asset = fields => ({ sourceId: 'video-library', lifecycle: 'active', kind: 'video', name: 'Interview', originalName: 'clip_01.mxf', nameSort: 'interview',
  updatedAtSort: new Date(now).toISOString(), mimeType: 'application/mxf', sizeBytes: 100, version: 1, preview: 'download_only', rightsStatus: 'complete',
  objectKey: 'objects/one.mxf', objectVersionId: 'v1', tags: [], ...fields });
const change = (from, to, index) => ({ from, to, ...(index === undefined ? {} : { index }) });

describe('the rule for a sure name', () => {
  const divide = (closeNames, heardNames, video = {}) => sure.divideNames({ closeNames, heardNames }, asset(video)).sure.map(({ to }) => to);
  const close = [change('Ada Exampel', 'Ada Example')];

  it.each([
    [{ name: 'Talk with Example' }], [{ originalName: 'ada_example-02.mxf' }], [{ description: "We met Example's team." }],
    [{ credit: 'Ada Example' }], [{ tags: ['example'] }],
  ])('takes a last name that a person wrote: %j', video => expect(divide(close, [], video)).toEqual(['Ada Example']));

  it('takes a last name that both methods give, and leaves one sign alone', () => {
    expect(divide(close, [change('Exampel', 'Example', 3)])).toEqual(['Ada Example', 'Example']);
    expect(divide(close, [change('Sampel', 'Sample', 3)])).toEqual([]);
    // An ordinary word is no name, and a longer word is another one.
    expect(divide(close, [], { description: 'This is an example. The Examples came.' })).toEqual([]);
    expect(divide([change('Ada Exampel Jr', 'Ada Example Jr')], [], { tags: ['example'] })).toEqual(['Ada Example Jr']);
  });

  it('compares the whole name of a place, and never puts in its last word alone', () => {
    const place = [change('Sampel County', 'Sample County')];
    expect(divide(place, [change('Exampel County', 'Example County', 0)], { description: 'In Other County.' })).toEqual([]);
    expect(divide(place, [], { description: 'In Sample County.' })).toEqual(['Sample County']);
    expect(divide([], [change('Country', 'County', 0)], { description: 'In Sample County.' })).toEqual([]);
  });

  it('leaves words that two suggestions give different last names', () => {
    const video = { tags: ['Example', 'Sample'] };
    expect(divide([change('Exampel', 'Example')], [change('Exampel', 'Sample', 2)], video)).toEqual([]);
    // The second run can hear another last name in a part of the same words.
    expect(divide([change('Ada Exampel', 'Ada Example')], [change('Exampel', 'Sample', 2)], video)).toEqual([]);
    expect(divide([change('Ada Exampel', 'Ada Example'), change('Ada Sampel', 'Ada Sample')], [], video)).toEqual(['Ada Example', 'Ada Sample']);
    expect(divide([], [change('Exampel', 'Example', 1), change('Exampel', 'Sample', 2)], video)).toEqual(['Example', 'Sample']);
  });
});

const timesOf = word => ({ ...word, text: null });

describe('the corrected text', () => {
  const correct = (segment, ...changes) => corrected.correctSegments([segment], changes)[0];

  it('changes the whole name only, keeps the times, and says which names it changed', () => {
    const before = passage("Example, Exampel's and Exampelton.");
    const after = correct(before, change('Exampel', 'Example'));
    expect(after.text).toBe("Example, Example's and Exampelton.");
    expect(after.correctedNames).toEqual([{ from: 'Exampel', to: 'Example', places: [1] }]);
    expect(after.words.map(timesOf)).toEqual(before.words.map(timesOf));
    expect(nle.alignedWords(after)).toBe(true);
  });

  it.each([
    ['We met mac marsh, here.', 'mac marsh', 'McMarsh', 'We met McMarsh, here.', [[2, 3.5]]],
    ['We met Exampel, here.', 'Exampel', 'Ada Example', 'We met Ada Example, here.', [[2, 2.5]]],
  ])('keeps the time of a name with another number of words: %s', (text, from, to, expected, times) => {
    const after = correct(passage(text), change(from, to));
    expect(after.text).toBe(expected);
    expect(nle.alignedWords(after)).toBe(true);
    expect(after.words.filter(word => to.includes(word.text.replace(',', ''))).map(word => [word.startSeconds, word.endSeconds])).toEqual(times);
  });

  it('keeps the other marks when the old words of one come back', () => {
    const after = correct(passage('Exampel met Example and Exemple there.'), change('Exampel', 'Example'), change('Exemple', 'Example'));
    expect(after.correctedNames.map(({ places }) => places)).toEqual([[0], [2]]);
    const kept = text => corrected.keptMarks(after, after.text, text);
    expect(kept('Exampel met Example and Example there.')).toEqual([{ from: 'Exemple', to: 'Example', places: [1] }]);
    expect(kept('Example met Example and Exemple here, Example.')).toEqual([{ from: 'Exampel', to: 'Example', places: [0] }]);
    expect(kept('Nobody met.')).toEqual([]);
  });

  it('writes capitals in a passage in capitals, and changes only the named passage', () => {
    expect(correct(passage('WE MET ADA EXAMPEL.'), change('ADA EXAMPEL', 'Ada Example')).text).toBe('WE MET ADA EXAMPLE.');
    const rows = [passage('We met Exampel.'), passage('Then Exampel left.', 10)];
    expect(corrected.correctSegments(rows, [change('Exampel', 'Example', 1)]).map(row => row.text)).toEqual(['We met Exampel.', 'Then Example left.']);
  });
});

let processor;
const original = [passage('We met Ada Exampel here.'), passage('Then Sampel spoke.', 10)];
const draft = fields => ({ id, assetId: 'one', sourceId: 'video-library', sourceObjectKey: 'objects/one.mxf', sourceObjectVersionId: 'v1', automatic: true,
  provider: 'local', phase: 'ready', active: false, totalSegments: 2, durationSeconds: 60, languageCode: 'en-US', knownNames: ['Ada Example', 'Ben Sample'],
  outputs: { 'segments.json': 'first' }, closeNames: [change('Ada Exampel', 'Ada Example')], heardNames: [change('Sampel', 'Sample', 1)], ...fields });
const step = () => sure.correctNames({ firestore: db, id, processor, assertBillingEnabled: async () => {} });
const page = (job, segments) => contract.transcriptPage(job, segments).segments;

describe('the step', () => {
  beforeEach(async () => {
    await clearEmulatorFirestore(
      `http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${db.projectId}/databases/(default)/documents`, { method: 'DELETE' }, db);
    let version = 0;
    processor = { readOriginal: vi.fn(async () => original), edit: vi.fn(async () => ({ 'segments.json': `edit${++version}` })), discardEdit: vi.fn(), retireEdit: vi.fn() };
    await Promise.all([jobRef.set(draft()), db.doc('mediaSourceAssets/one').set(asset({ description: 'Ada Example speaks.' }))]);
  });

  it('puts the sure name in, keeps the others as suggestions, and does nothing the second time', async () => {
    expect(await step()).toBe(true);
    const job = await read(jobRef);
    expect(job).toMatchObject({ editRevision: 1, correctedRevision: 1, editedOutputs: { 'segments.json': 'edit1' }, outputs: { 'segments.json': 'first' },
      closeNames: [], heardNames: [change('Sampel', 'Sample', 1)], correctedNames: [change('Ada Exampel', 'Ada Example')] });
    const [, segments] = processor.edit.mock.calls[0];
    expect(segments.map(({ text }) => text)).toEqual(['We met Ada Example here.', 'Then Sampel spoke.']);
    const [first, second] = page(job, segments);
    expect([first.nameSuggestions, first.correctedNames]).toEqual([undefined, [{ from: 'Ada Exampel', to: 'Ada Example', places: [0] }]]);
    expect(second.nameSuggestions).toEqual([{ from: 'Sampel', to: 'Sample' }]);
    // It is still a draft that nobody touched, so a new run can replace it.
    expect(rerun.isUntouched(job, now)).toBe(true);
    expect(await step()).toBe(false);
    expect(await read(jobRef)).toEqual(job);
    expect(processor.edit).toHaveBeenCalledTimes(1);
  });

  it('starts for every draft with a close name, because its passage is always one to hear', () => {
    // Too far from the name for the choice by letters, so only the close name chooses it.
    const closeNames = [change('Sampel', 'Sample')];
    expect(passages.passagesToCheck(original, ['Sample'], [])).toEqual([]);
    expect(passages.passagesToCheck(original, ['Sample'], closeNames).map(({ index }) => index)).toEqual([1]);
  });

  it('adds a later sure name to the first one', async () => {
    await step();
    await db.doc('mediaSourceAssets/one').update({ tags: ['sample'] });
    expect(await step()).toBe(true);
    expect(processor.edit.mock.calls[1][1].map(({ text }) => text)).toEqual(['We met Ada Example here.', 'Then Sample spoke.']);
    expect(await read(jobRef)).toMatchObject({ editRevision: 2, correctedRevision: 2, heardNames: [] });
    expect(processor.retireEdit).toHaveBeenCalledWith(expect.anything(), { 'segments.json': 'edit1' });
  });

  const touches = [
    ['edited', { editRevision: 1, editedBy: 'staff' }], ['reviewed', { editRevision: 1, reviewedRevision: 1 }], ['approved', { captionApproval: { contentHash: 'x' } }],
    ['aligned', { alignmentRequestId: 'x' }], ['took over', { automatic: false }],
  ];
  it.each(touches)('never changes a draft that a person %s', async (_, fields) => {
    await jobRef.update(fields);
    const before = await read(jobRef);
    expect(await step()).toBe(false);
    expect(processor.edit).not.toHaveBeenCalled();
    expect(await read(jobRef)).toEqual(before);
  });
  it.each(touches)('drops its text when a person %s the draft during the step', async (_, fields) => {
    processor.edit.mockImplementation(async () => {
      await jobRef.update(fields);
      return { 'segments.json': 'late' };
    });
    expect(await step()).toBe(false);
    expect((await read(jobRef)).editedOutputs).toBeUndefined();
    expect(processor.discardEdit).toHaveBeenCalledWith(expect.anything(), { 'segments.json': 'late' });
  });

  it('gives the old words back, does not suggest the name again, and teaches nothing', async () => {
    await step();
    const job = await read(jobRef);
    const [, segments] = processor.edit.mock.calls[0];
    const undo = contract.applyTranscriptEdit(job, segments, { segments: [{ index: 0, text: original[0].text }], speakerNames: {} });
    expect(undo.segments[0].correctedNames).toBeUndefined();
    const edited = { ...job, editRevision: 2, speakerNames: {} };
    expect(page(edited, undo.segments)[0]).toMatchObject({ text: original[0].text });
    expect(page(edited, undo.segments)[0].nameSuggestions).toBeUndefined();
    const before = corrected.machineText(original, job.correctedNames);
    expect(names.taughtNames({ before, after: undo.segments })).toEqual({ speakers: [], names: [], removed: [] });
    // Another change in the passage keeps the mark, and the corrected name still teaches nothing.
    const kept = contract.applyTranscriptEdit(job, segments, { segments: [{ index: 0, text: 'We met Ada Example there.' }], speakerNames: {} });
    expect(kept.segments[0].correctedNames).toEqual([{ from: 'Ada Exampel', to: 'Ada Example', places: [0] }]);
    expect(names.taughtNames({ before, after: kept.segments })).toEqual({ speakers: [], names: [], removed: [] });
  });

  it('starts at the end of a second run or at a new mark, and not at other writes', async () => {
    const start = (before, after) => sure.correctNamesOnCheckWrite({ before, after, firestore: db, id, processor, assertBillingEnabled: async () => {}, log: { warn: vi.fn() } });
    expect(await start({ active: true }, { active: true })).toBe(false);
    expect(await start({ active: false }, { active: false })).toBe(false);
    expect(await start({ active: true }, undefined)).toBe(false);
    processor.readOriginal.mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'ECONNRESET' }));
    await expect(start({ active: true }, { active: false })).rejects.toThrow('busy');
    processor.readOriginal.mockRejectedValueOnce(new Error('transcript_cache_missing'));
    expect(await start({ active: true }, { active: false })).toBe(false);
    expect(await start({ active: false }, { active: false, correctAt: now })).toBe(true);
  });

  it('counts first, and marks only the drafts to correct', async () => {
    const counts = { draftsWithNames: 1, waiting: 0, draftsToCorrect: 1, names: 2, toCorrect: 1, toLeave: 1 };
    expect(await correctDrafts({ firestore: db })).toEqual({ ...counts, apply: false });
    expect(await read(checkRef)).toBeUndefined();
    expect(await correctDrafts({ firestore: db, apply: true, now })).toEqual({ ...counts, apply: true });
    expect(await read(checkRef)).toEqual({ transcriptId: id, active: false, correctAt: now });
    await step();
    expect(await correctDrafts({ firestore: db })).toMatchObject({ draftsToCorrect: 0, toCorrect: 0, toLeave: 1 });
    await Promise.all([jobRef.set(draft()), checkRef.set({ active: true })]);
    expect(await correctDrafts({ firestore: db, apply: true })).toMatchObject({ waiting: 1, draftsToCorrect: 0 });
    expect(argumentsFor(['--project', 'njpbs-site', '--apply'])).toEqual({ project: 'njpbs-site', apply: true });
    expect(() => argumentsFor(['--project', 'other'])).toThrow('Use --project');
  });
});
