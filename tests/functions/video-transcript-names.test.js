import { beforeEach, describe, expect, it } from 'vitest';
import names from '../../functions/lib/video-transcript-names.js';
import renditions from '../../functions/lib/source-media-rendition.js';
import { clearEmulatorFirestore, isolatedFirestore } from '../helpers/emulator-firestore.js';

const db = isolatedFirestore('transcript-names');
const text = value => ({ text: value });
const row = (fields, at = 1) => ({ speakers: [], names: [], removed: [], tags: [], at, ...fields });
function asset(id, fields = {}) {
  const value = { id, sourceId: 'video-library', objectKey: `objects/${id}.mxf`, objectVersionId: 'v1', sizeBytes: 100,
    lifecycle: 'active', name: 'A walk with Ada Example', originalName: 'walk.mxf', nameSort: 'walk',
    updatedAtSort: '2026-09-15T12:00:00Z', mimeType: 'application/mxf', kind: 'video', version: 1,
    preview: 'download_only', rightsStatus: 'complete', tags: [], ...fields };
  const prefix = `outputs/${renditions.sourceMediaRenditionId(value)}/attempt/`;
  value.rendition = { schemaVersion: 1, state: 'ready', sourceObjectKey: value.objectKey, sourceObjectVersionId: 'v1',
    sourceSizeBytes: 100, attemptId: 'attempt', updatedAt: '2026-09-15T12:00:00Z',
    web: { objectKey: `${prefix}preview.mp4`, objectVersionId: 'web1', sizeBytes: 50, mimeType: 'video/mp4', durationSeconds: 60 },
    poster: { objectKey: `${prefix}preview-poster.0000000.jpg`, objectVersionId: 'p1', sizeBytes: 5, mimeType: 'image/jpeg' } };
  return value;
}
const story = (title, date, fields = {}, publiclyVisible = true) => ({ publiclyVisible,
  published: { metadata: { title, date, tags: ['Rivers'], excerpt: '', summary: '', credits: [], ...fields } } });
const forJob = (id = 'one') => names.knownNamesFor({ firestore: db, job: { assetId: id } });

describe('names in a text', () => {
  it.each([
    ['Then Gov. Ada Example spoke in Sample Falls.', ['Gov. Ada Example', 'Sample Falls']],
    ['The river is high. Nobody knew. Example said so.', []],
    ['We met Ada Example, Ben Sample and the University of the Arts.', ['Ada Example', 'Ben Sample', 'University of the Arts']],
    ["It is Sample's idea on Monday, and I'm late on Route 9.", ['Sample', 'Route 9']],
    ['La doctora vive en Villa del Mar. Pero Ana Ejemplo no.', ['Villa del Mar', 'Ana Ejemplo']],
    [null, []],
  ])('%s', (value, expected) => expect(names.namesIn(value)).toEqual(expected));

  it('leaves out a headline, a file name and tags without a capital', () => {
    const own = (name, tags = []) => names.ownNames({ name, description: null, tags });
    expect(own('Governor Signs Sample River Cleanup Bill')).toEqual([]);
    expect(own('nj_river_0412_v3.mp4', ['b-roll', 'Sample Falls'])).toEqual(['Sample Falls']);
  });

  it.each([['Speaker 2', null], ['Male voice', null], ['narrator', null], [' Ada  Example ', 'Ada Example'], ['Reporter Ada Example', 'Reporter Ada Example']])(
    'a speaker with the name "%s"', (value, expected) => expect(names.speakerName(value)).toBe(expected));
});

describe('names that are close to a known name', () => {
  const known = ['Ada Example', 'Gov. Ada J. Example', 'Ben Sample', 'Cleo Marsh', 'New York'];
  it.each([
    ['We met Ada Exampel here.', [{ from: 'Ada Exampel', to: 'Ada Example' }]],
    ['Then the mayor, Sampel, spoke.', [{ from: 'Sampel', to: 'Sample' }]],
    ['Then Gov. Ada J. Exampel spoke.', [{ from: 'Gov. Ada J. Exampel', to: 'Gov. Ada J. Example' }]],
    // Right names, a part of a right name, another person and another place.
    ['We met Ada Example, and Sample of New York.', []],
    ['We met Ida Sandoval in Newark, with Cleo Banks.', []],
    // A first name alone says too little.
    ['We met Clea there.', []],
    // The people of a place, in English and Spanish.
    ['Many New Yorkers and New Yorker Ada Example came.', []],
    ['We saw Samplans, Samplians, Samples, Samplenses, Samplanos and Samplanas.', []],
    ['We asked Marshers, Marshans, Marshense and a Samplers.', []],
    ['We asked Marshe there.', [{ from: 'Marshe', to: 'Marsh' }]],
  ])('%s', (value, expected) => expect(names.nameSuggestions(value, known)).toEqual(expected));
});

it('takes an acronym only for an acronym, and no short word alone', () => {
  const suggested = value => names.nameSuggestions(value, ['WXYZ', 'QRS', 'Mirro', 'Lobb']);
  expect(suggested('We asked the WXYS about it.')).toEqual([{ from: 'WXYS', to: 'WXYZ' }]);
  expect(suggested('We asked the QRZ about it.')).toEqual([{ from: 'QRZ', to: 'QRS' }]);
  expect(suggested('We asked the WXYZS about it.')).toEqual([{ from: 'WXYZS', to: 'WXYZ' }]);
  expect(suggested('We met WXYZers, Wxyza, Qrz, Mirr and Loba there.')).toEqual([]);
  expect(suggested('We met Mirru there.')).toEqual([{ from: 'Mirru', to: 'Mirro' }]);
});

describe('a change that can correct a name', () => {
  const known = ['Gov. Cleo Marsh', 'Gov. Marsh', 'Aja Example', 'Benjamin Sample', 'Michael Lobb', 'Secaurus', 'Sam Lington', 'New Jersey', 'Nov',
    'Mayor Interview', 'River Relief Fund', 'Sample News', 'Government', 'Senator', 'WXYZ', 'Dec', 'Democrats', 'Congress', 'April Mirro',
    'Ada Nguyen', 'Maria Mirro', 'Gov. Phil Robins', 'Gov. Williams', 'Will Lu',
    'Cory Lobb', 'Mikie Lobb', 'Chris Lobb', 'Gabriela Lobb', 'Mark Johnson Jr.'];
  const all = 'The funding for a new building came from the relief fund. We saw asia at the caucus.';
  const fits = (from, to) => names.fittingNames([{ from, to }], known, [text(all)]).length === 1;

  it.each([
    ['Governor Marche', 'Gov. Marsh'], ['Marche', 'Marsh'], ['asia', 'Aja'], ['Asia', 'Aja'], ['the caucus', 'Secaurus'], ['Lin Ton', 'Lington'],
    ['Dora Other', 'Cleo Marsh'], ['Samlington', 'Sam Lington'], ['Gov. J. Marche', 'Gov. Cleo Marsh'], ['VBZ', 'WXYZ'], ['WXYZS', 'WXYZ'],
    ['Avril', 'April'], ['Samp', 'Sample'], ['when', 'Nguyen'], ['Marie', 'Maria'], ['Robin', 'Robins'], ['William', 'Williams'],
    ['Will Li', 'Will Lu'], ['Mirroing', 'Mirro'],
    ['Corey', 'Cory'], ['Mikey', 'Mikie'], ['Kris', 'Chris'], ['Corey Lobb', 'Cory Lobb'], ['Mike Lob', 'Michael Lobb'],
    ['Mark John Jr.', 'Mark Johnson Jr.'], ['John Jr.', 'Johnson Jr.'],
  ])('keeps "%s" to "%s"', (from, to) => expect(fits(from, to)).toBe(true));

  it.each([
    ['only a title', 'Governor', 'Gov'], ['only a title', 'Gov', 'Senator'],
    ['a date', 'DEP', 'Dec'], ['words of two names', 'Jerseyans', 'Jersey, Nov'], ['words of two names', 'Dora Other', 'Marsh Example'],
    ['a longer name that sounds different', 'Atlantic', 'Mayor Interview'], ['a longer name that sounds different', 'people', 'Cleo Marsh'],
    ['an ordinary word that sounds different', 'building', 'Government'], ['an ordinary word of the transcript', 'found', 'Fund'],
    ['another form of the word', 'new', 'News'], ['another form of the word', 'funding', 'Fund'],
    ['another form of the word', 'Congressman', 'Congress'], ['the people of a place', 'Jerseyans', 'Jersey'], ['a word that sounds different', 'The building', 'Government'],
    ['another form of the word', 'Democrat', 'Democrats'],
    ['the end of a sentence', 'Marche. Thank you, Aja', 'Marsh'],
    ['a short first name', 'Ben', 'Benjamin'], ['a short first name', 'Mike', 'Michael'], ['a short first name', 'Gabby', 'Gabriela'],
    ['a short first name before the last name', 'Mike Lobb', 'Michael Lobb'],
  ])('drops %s: "%s" to "%s"', (_, from, to) => expect(fits(from, to)).toBe(false));

  it('takes a last name of one word, such as a tag, as a name', () => {
    const one = (from, to) => names.fittingNames([{ from, to }], [to], [text(all)]).length === 1;
    expect(one('William', 'Williams')).toBe(true);
    expect(one('Democrat', 'Democrats')).toBe(false);
  });

  it('takes no title, date, person of a body or other form as the spelling of a name', () => {
    const suggested = value => names.nameSuggestions(value, known);
    expect(suggested('We asked the DEP, a Congressman, a Democrat and Senater there.')).toEqual([]);
    expect(suggested('We met Will Li and Maria Mirroing there.')).toEqual([{ from: 'Will Li', to: 'Will Lu' }, { from: 'Maria Mirroing', to: 'Maria Mirro' }]);
    expect(suggested('We asked Gov. Marsch there.')).toEqual([{ from: 'Gov. Marsch', to: 'Gov. Marsh' }]);
  });
});

it('counts how the transcript spells the names of the title and the description', () => {
  const video = { name: 'A walk with Ada Example', description: 'With Ben Sample, Cleo Marsh and Dan Story.' };
  const spelled = value => names.spelledNames(video, [text(value)]);
  expect(spelled('We met Ada Example, and later Sample. Then Cleo Marsch spoke.')).toEqual({ right: 2, close: 1, absent: 1 });
  expect(names.spelledNames({ name: 'The river at Sample Falls' }, [text('We went to Sampel Falls.')])).toEqual({ right: 0, close: 1, absent: 0 });
  expect(names.spelledNames({ name: 'video.mp4' }, [])).toEqual({ right: 0, close: 0, absent: 0 });
});

describe('what a save teaches', () => {
  const taught = (before, after, speakerNames = {}) =>
    names.taughtNames({ before: before.map(text), after: after.map(text), speakerNames });

  it('keeps names that a person wrote, and the spelling that the person replaced', () => {
    expect(taught(['Now with Ada Exampel here.'], ['Now with Ada Example here.'], { spk_0: 'Ben Sample', spk_1: 'Speaker 2' }))
      .toEqual({ speakers: ['Ben Sample'], names: ['Ada Example'], removed: ['Ada Exampel'] });
  });
  it('never takes a name that only the machine wrote', () => {
    const nothing = { speakers: [], names: [], removed: [] };
    expect(taught(['We met Ada Exampel.'], ['We met Ada Exampel.'])).toEqual(nothing);
    // Another part of the passage changed, or a full stop moved.
    expect(taught(['We met Ada Exampel on a boat.'], ['We met Ada Exampel on the boat.'])).toEqual(nothing);
    expect(taught(['He left. Exampel stayed.'], ['He left, Exampel stayed.'])).toEqual(nothing);
  });
  it('does not call a name wrong because its sentence was cut', () => {
    expect(taught(['We met Ada Example and Ben Sample.'], ['We met Ben Sample.']).removed).toEqual([]);
  });
});

describe('the list', () => {
  const listed = (videos, id = 'one', tags = ['Rivers']) => names.listedNames(videos, { id, tags });

  it('puts related videos first, then names of several videos, and leaves out the others', () => {
    expect(listed({
      a: row({ speakers: ['Often Seen'] }), b: row({ speakers: ['Often Seen'] }), c: row({ speakers: ['Seen Once'] }),
      d: row({ speakers: ['River Person'], tags: ['rivers'] }), one: row({ speakers: ['Own Person'] }),
    })).toEqual(['Own Person', 'River Person', 'Often Seen']);
  });
  it('drops a name that staff replaced, until a later save brings it back', () => {
    const videos = { a: row({ names: ['Ada Exampel'], tags: ['Rivers'] }, 1), b: row({ removed: ['Ada Exampel'] }, 2) };
    expect(listed(videos)).toEqual([]);
    expect(listed({ ...videos, c: row({ names: ['Ada Exampel'], tags: ['Rivers'] }, 3) })).toEqual(['Ada Exampel']);
  });
});

describe('with the database', () => {
  beforeEach(() => clearEmulatorFirestore(
    `http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${db.projectId}/databases/(default)/documents`,
    { method: 'DELETE' }, db));
  const list = async () => (await db.doc(names.NAMES).get()).data()?.videos;
  const save = (speakerNames, editRevision, before = [], after = [], id = 'first', now = 9) => names.learnNames({ firestore: db,
    job: { id, assetId: 'one', editRevision, speakerNames }, before: before.map(text), after: after.map(text), now });
  const learned = (revision, fields = {}, transcriptId = 'first') => ({ one: row({ tags: ['Rivers'], transcriptId, revision, ...fields }, 9) });

  it('replaces the row of the video at each save', async () => {
    await db.doc('mediaSourceAssets/one').set(asset('one', { tags: ['Rivers'] }));
    await save({ spk_0: 'Ada Example' }, 1, ['We asked Ben Sampel.'], ['We asked Ben Sample.']);
    expect(await list()).toEqual(learned(1, { speakers: ['Ada Example'], names: ['Ben Sample'], removed: ['Ben Sampel'] }));
    // Staff take the correction and the speaker back.
    await save({}, 2, ['We asked Ben Sampel.'], ['We asked Ben Sampel.']);
    expect(await list()).toEqual(learned(2));
  });

  it('keeps the time of the names when a save changes other words', async () => {
    await db.doc('mediaSourceAssets/one').set(asset('one', { tags: ['Rivers'] }));
    for (const [revision, now] of [[1, 9], [2, 20]]) await save({ spk_0: 'Ada Example' }, revision, [], [], 'first', now);
    expect(await list()).toEqual(learned(2, { speakers: ['Ada Example'] }));
  });

  it('keeps the newest save when an older one finishes later', async () => {
    await db.doc('mediaSourceAssets/one').set(asset('one', { tags: ['Rivers'] }));
    await save({}, 3);
    expect(await save({ spk_0: 'Ada Example' }, 2)).toBe(false);
    expect(await list()).toEqual(learned(3));
    // A new transcript of the video starts at revision 0 again.
    await save({ spk_0: 'Ada Example' }, 1, [], [], 'second');
    expect(await list()).toEqual(learned(1, { speakers: ['Ada Example'] }, 'second'));
  });

  it('knows the names of the video, the related published stories and the list, in that order', async () => {
    await db.doc('mediaSourceAssets/one').set(asset('one', { tags: ['Rivers'], description: 'Filmed in Sample Falls with the Mayor in Nov. 2026.' }));
    await Promise.all([
      db.doc('cmsPosts/new').set(story('A day with Cleo Story', '2026-12-02', { credits: [{ kind: 'registered', authorId: 'a', displayName: 'Dan Author' }] })),
      db.doc('cmsPosts/hidden').set(story('A day with Withdrawn Person', '2026-12-03', {}, false)),
      db.doc('cmsPosts/other').set(story('A day with Unrelated Person', '2026-12-04', { tags: ['Music'] })),
      db.doc(names.NAMES).set({ videos: { two: row({ speakers: ['Eve Speaker'], tags: ['Rivers'] }) } }),
    ]);
    expect(await forJob()).toEqual(['Ada Example', 'Sample Falls', 'Rivers', 'Dan Author', 'Cleo Story', 'Eve Speaker']);
  });

  // The stories cannot be read, for example while their index is not ready.
  const withoutStories = { doc: path => db.doc(path), collection: name => {
    if (name !== 'cmsPosts') return db.collection(name);
    const query = { get: async () => { throw new Error('private'); } };
    for (const step of ['where', 'orderBy', 'limit', 'select']) query[step] = () => query;
    return query;
  } };

  it('keeps the other names when the stories cannot be read, and reads stories for many tags', async () => {
    const tags = Array.from({ length: 30 }, (_, index) => `tag ${index}`);
    await db.doc('mediaSourceAssets/one').set(asset('one', { tags }));
    await db.doc('cmsPosts/last').set(story('A day with Cleo Story', '2026-12-02', { tags: ['tag 29'] }));
    expect(await forJob()).toEqual(['Ada Example', 'Cleo Story']);
    const warnings = [];
    expect(await names.knownNamesFor({ firestore: withoutStories, job: { assetId: 'one' }, log: { warn: (...line) => warnings.push(line) } }))
      .toEqual(['Ada Example']);
    expect(warnings).toEqual([['Known names of one source were not read', { source: 'stories', code: null }]]);
  });

  it('knows at most 200 names, and none for a video that is gone', async () => {
    const speakers = Array.from({ length: 26 * 9 }, (_, index) =>
      `Person ${String.fromCharCode(65 + index % 26)}${String.fromCharCode(97 + Math.floor(index / 26))}lm`);
    await db.doc('mediaSourceAssets/one').set(asset('one'));
    await db.doc(names.NAMES).set({ videos: { one: row({ speakers }) } });
    expect(await forJob()).toHaveLength(200);
    expect(await forJob('missing')).toEqual([]);
  });

  it('adds each transcript to the numbers of its month', async () => {
    for (const counts of [{ right: 2, close: 1, absent: 0 }, { right: 0, close: 0, absent: 0 }])
      await db.runTransaction(async tx => names.countMonth(tx, db, counts, Date.parse('2026-12-31T23:59:00Z')));
    expect((await db.doc('mediaTranscriptNames/month-2026-12').get()).data())
      .toEqual({ transcripts: 2, withNames: 1, right: 2, close: 1, absent: 0 });
  });

  it('drops the oldest rows before the list is too large for the database', async () => {
    const speakers = Array.from({ length: 60 }, (_, index) => `${'Ä'.repeat(70)} ${index}`);
    const videos = Object.fromEntries(Array.from({ length: 200 }, (_, index) => [`v${index}`, row({ speakers }, index)]));
    const kept = Object.keys(names.newestRows(videos));
    expect(kept[0]).toBe('v199');
    expect(kept.length).toBeLessThan(200);
    await db.doc(names.NAMES).set({ videos: names.newestRows(videos) });
  });
});
