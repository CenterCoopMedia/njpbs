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

describe('the same spelling in the rest of the draft', () => {
  // Each correction is { from, to, index } of a sure name, so its passage is always there.
  const plan = (texts, correctedNames, { video, ...job } = {}) =>
    sure.planNames({ job: { correctedNames, ...job }, asset: asset(video) }, texts.map((text, index) => passage(text, index * 10)));
  const textsAfter = (texts, correctedNames, options) =>
    corrected.correctSegments(texts.map((text, index) => passage(text, index * 10)), plan(texts, correctedNames, options).correctedNames).map(({ text }) => text);
  const first = 'We met Exampel here.';
  const one = [change('Exampel', 'Example', 0)];
  const two = [...one, change('Exampel', 'Example', 1)];
  const small = [...one, change('exampel', 'Example', 1)];

  it.each([
    ['a capital letter inside a sentence', one, [first], 'Then Exampel left.', 'Then Example left.'],
    ['the first word of a sentence with one correction', one, [first], 'He left. Exampel spoke.', null],
    ['the first word of a sentence with two', two, [first, first], 'He left. Exampel spoke.', 'He left. Example spoke.'],
    ['the first word of a passage', one, [first], 'Exampel spoke.', null],
    ['a title before the name', one, [first], 'We met Gov. Exampel and J. Exampel.', 'We met Gov. Example and J. Example.'],
    ['the first word in single quotes', one, [first], "He asked, 'Exampel will go?'", null],
    ['a possessive before the name', one, [first], "The Samples' Exampel left.", "The Samples' Example left."],
    ['two new names for one spelling', [change('Exampel', 'Ada Example', 0), change('Exampel', 'Ben Example', 1)], [first, first], 'We saw Exampel.', null],
    ['two people with one last name', [change('Ada Exampel', 'Ada Example', 0), change('Exampel', 'Ben Example', 1)], ['We met Ada Exampel here.', first], 'We saw Exampel.', null],
    ['the full and the last name of one person', [change('Ada Exampel', 'Ada Example', 0), change('Exampel', 'Example', 1)], ['We met Ada Exampel here.', first],
      'We saw Ada Exampel and Exampel.', 'We saw Ada Example and Example.'],
    ['a sentence that ends in "no"', one, [first], 'He said No. Exampel left.', null],
    ['lower case with one correction', [change('exampel', 'Example', 0)], ['We met exampel here.'], 'An exampel came.', null],
    ['lower case with two in capitals', two, [first, first], 'An exampel came.', null],
    ['lower case with one of two in lower case', small, [first, 'We met exampel here.'], 'An exampel came.', 'An Example came.'],
    ['a passage in capitals with one', one, [first], 'WE MET EXAMPEL.', null],
    ['a passage in capitals with two', two, [first, first], 'WE MET EXAMPEL.', 'WE MET EXAMPLE.'],
    ['a longer word and another spelling', two, [first, first], 'We met Exampelton and Exemple.', null],
    ['two mentions in one passage', one, [first], 'Exampel said that Exampel left.', 'Exampel said that Example left.'],
    ['a possessive', one, [first], "We saw Exampel's house.", "We saw Example's house."],
    ['more words beside another name', [change('Exampel', 'Ada Example', 0)], [first], 'Then Ada Exampel met Exampel.', 'Then Ada Exampel met Ada Example.'],
    ['two words', [change('mac Marsh', 'McMarsh', 0)], ['We met mac Marsh here.'], 'Then mac Marsh left.', 'Then McMarsh left.'],
  ])('%s', (_, corrections, before, text, expected) => {
    expect(textsAfter([...before, text], corrections).at(-1)).toBe(expected ?? text);
  });

  it.each([
    ['a correction', { correctedNames: [...two, change('Exampel', 'Sample', 2)] }],
    ['a close name', { closeNames: [change('Ada Exampel', 'Ada Sample')] }],
    ['a heard name', { heardNames: [change('Exampel', 'Sample', 2)] }],
    ['a known name', { knownNames: ['Ada Exampol'] }],
  ])('leaves a spelling that %s gives another last name', (_, { correctedNames = two, ...job }) => {
    const texts = [first, first, first, 'Then Exampel left.'];
    expect(textsAfter(texts, correctedNames, job).at(-1)).toBe(texts.at(-1));
  });

  it.each([
    ['the description', { video: { description: 'With Exampel Hall.' } }], ['a tag', { video: { tags: ['exampel hall'] } }], ['a known name', { knownNames: ['Exampel Hall'] }],
  ])('leaves a longer name from %s', (_, options) => {
    expect(textsAfter([first, "Then Exampel Hall's team met Exampel."], one, options).at(-1)).toBe("Then Exampel Hall's team met Example.");
  });

  it.each([
    ['the description', { video: { description: 'With Ben Exampel.' } }], ['the file name', { video: { originalName: 'ben_exampel-02.mxf' } }], ['a tag', { video: { tags: ['ben exampel'] } }], ['a known name', { knownNames: ['Ben Exampel'] }],
  ])('leaves a last name that is right for another person from %s', (_, options) => {
    const text = 'Then Ben Exampel met Exampel.';
    expect(textsAfter([first, first, text], two, options).at(-1)).toBe(text);
  });

  it.each([
    [{ video: { description: 'With Gov. Ada Exampel.' } }], [{ knownNames: ['Ada Exampel Jr.'] }],
  ])('leaves a full name that people wrote with a title or "Jr.": %j', options => {
    const text = 'Then Ada Exampel left.';
    expect(textsAfter(['We met Ada Exampel here.', text], [change('Ada Exampel', 'Ada Example', 0)], options).at(-1)).toBe(text);
  });

  it('leaves two words of another name together', () => {
    const texts = ['We met mac Marsh here.', 'Then mac Marsh Hall opened.'];
    expect(textsAfter(texts, [change('mac Marsh', 'McMarsh', 0)], { video: { tags: ['Mac Marsh Hall'] } }).at(-1)).toBe(texts.at(-1));
  });

  it('counts its own corrections for nothing, so the second time finds nothing', () => {
    const texts = [first, 'Then Exampel left.', 'He left. Exampel spoke.'];
    const { correctedNames, isDone } = plan(texts, one);
    expect([correctedNames, isDone]).toEqual([[...one, { ...change('Exampel', 'Example', 1), places: [0] }], false]);
    expect(plan(texts, correctedNames)).toMatchObject({ correctedNames, isDone: true });
  });
});

describe('Undo of a repeated name', () => {
  const rows = [passage('We met Exampel and exampel.'), passage('Then Exampel met exampel.', 10), passage('Exampel said that Exampel left.', 20)];
  const sureNames = [change('Exampel', 'Example', 0), change('exampel', 'Example', 0), change('exampel', 'Example', 1)];
  const { correctedNames } = sure.planNames({ job: { correctedNames: sureNames }, asset: asset() }, rows);
  const segments = corrected.correctSegments(rows, correctedNames);
  const job = { correctedNames, speakerNames: {} };
  const marks = index => segments[index].correctedNames;

  it('starts with one mark for each spelling in a passage', () => {
    expect(segments.map(({ text }) => text)).toEqual(['We met Example and Example.', 'Then Example met Example.', 'Example said that Example left.']);
    expect(marks(1)).toEqual([{ from: 'Exampel', to: 'Example', places: [0] }, { from: 'exampel', to: 'Example', places: [1] }]);
    expect(marks(2)).toEqual([{ from: 'Exampel', to: 'Example', places: [0, 1] }]);
  });

  it.each([
    ['the repeated name', 1, 'Then Exampel met Example.', [{ from: 'exampel', to: 'Example', places: [0] }]],
    ['the sure name beside it', 1, 'Then Example met exampel.', [{ from: 'Exampel', to: 'Example', places: [0] }]],
    ['the only mark of a passage', 2, 'Exampel said that Exampel left.', undefined],
  ])('gives back %s and keeps all others', (_, index, text, left) => {
    const undo = contract.applyTranscriptEdit(job, segments, { segments: [{ index, text }], speakerNames: {} }).segments;
    expect(undo[index]).toMatchObject({ text });
    expect(undo[index].correctedNames).toEqual(left);
    expect(undo.filter((_row, place) => place !== index)).toEqual(segments.filter((_row, place) => place !== index));
  });
});

describe('the buttons of a passage with a repeated name', () => {
  const rows = [passage('We met Exampel here.'), passage('Exampel said that Exampel left.', 10)];
  const { correctedNames } = sure.planNames({ job: { correctedNames: [change('Exampel', 'Example', 0)] }, asset: asset() }, rows);
  const suggestionsIn = segments => contract.transcriptPage({ id, totalSegments: 2, correctedNames, knownNames: ['Ada Example'] }, segments).segments[1].nameSuggestions;

  it('keeps the button for a mention that stays wrong, until a person takes the old words back', () => {
    const segments = corrected.correctSegments(rows, correctedNames);
    expect(segments[1].text).toBe('Exampel said that Example left.');
    // One word at the start of a sentence gives no close name by itself.
    const more = segments.map(segment => ({ ...segment, text: segment.text.replace('Exampel said', 'Ada Exampel said') }));
    expect(suggestionsIn(more)).toEqual([{ from: 'Ada Exampel', to: 'Ada Example' }]);
    const undone = contract.applyTranscriptEdit({ correctedNames, speakerNames: {} }, segments, { segments: [{ index: 1, text: rows[1].text }], speakerNames: {} }).segments;
    expect(suggestionsIn(undone)).toBeUndefined();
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

  const other = passage('Then Ada Exampel left.', 10);
  const partly = () => draft({ closeNames: [], heardNames: [], editRevision: 1, correctedRevision: 1, editedOutputs: { 'segments.json': 'edit0' },
    correctedNames: [change('Ada Exampel', 'Ada Example', 0)] });

  it('corrects the same spelling in the same step, and finds a draft that is corrected in part', async () => {
    processor.readOriginal.mockResolvedValue([original[0], other]);
    await jobRef.set(draft({ closeNames: [], heardNames: [change('Ada Exampel', 'Ada Example', 0)] }));
    expect(await step()).toBe(true);
    expect(processor.edit).toHaveBeenCalledTimes(1);
    expect(processor.edit.mock.calls[0][1].map(({ text }) => text)).toEqual(['We met Ada Example here.', 'Then Ada Example left.']);

    await jobRef.set(partly());
    await checkRef.set({ active: false });
    const counts = { draftsWithNames: 0, names: 0, toCorrect: 0, draftsToCorrect: 0, draftsToRepeat: 1, mentions: 0 };
    expect(await correctDrafts({ firestore: db })).toMatchObject(counts);
    expect(await read(checkRef)).toEqual({ active: false });
    expect(await correctDrafts({ firestore: db, apply: true, now })).toMatchObject(counts);
    expect(await read(checkRef)).toMatchObject({ correctAt: now });
    expect(await step()).toBe(true);
    expect(await read(jobRef)).toMatchObject({ editRevision: 2, correctedRevision: 2 });
    expect(await read(checkRef)).toMatchObject({ mentions: 1, correctAt: now });
    const job = await read(jobRef);
    expect(await correctDrafts({ firestore: db, apply: true, now: now + 1 })).toMatchObject({ draftsToCorrect: 0, draftsToRepeat: 0, mentions: 1 });
    expect(await read(checkRef)).toMatchObject({ correctAt: now });
    expect(await step()).toBe(false);
    expect(await read(jobRef)).toEqual(job);
    expect(processor.edit).toHaveBeenCalledTimes(2);
  });

  it('marks a corrected draft without another mention as done, and never one that a person edited', async () => {
    await jobRef.set(partly());
    expect(await step()).toBe(false);
    expect(await read(checkRef)).toEqual({ mentions: 0 });
    expect(await read(jobRef)).toEqual(partly());
    expect(await correctDrafts({ firestore: db })).toMatchObject({ draftsToRepeat: 0, mentions: 0 });
    await Promise.all([checkRef.delete(), jobRef.update({ editRevision: 2 })]);
    expect(await step()).toBe(false);
    expect(await read(checkRef)).toBeUndefined();
    expect(await correctDrafts({ firestore: db })).toMatchObject({ draftsToRepeat: 0 });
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
    const counts = { draftsWithNames: 1, waiting: 0, draftsToCorrect: 1, names: 2, toCorrect: 1, toLeave: 1, draftsToRepeat: 0, mentions: 0 };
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
