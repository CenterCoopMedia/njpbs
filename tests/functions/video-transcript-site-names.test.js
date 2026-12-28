import { beforeEach, describe, expect, it } from 'vitest';
import site from '../../functions/lib/video-transcript-site-names.js';
import { clearEmulatorFirestore, isolatedFirestore } from '../helpers/emulator-firestore.js';

const db = isolatedFirestore('transcript-site-names');
const entry = (text, tags = []) => ({ text, tags });
const story = (text) => ['story/one', entry(text)];
const video = (text, tags) => ['video/one', entry(text, tags)];
const close = (text, ...entries) =>
  site.closeNames([{ text }], entries, 'one').map(({ from, to }) => `${from} -> ${to}`);

describe('names of the site that are close to the words of a transcript', () => {
  const wrote = story('Then we met Gov. Ada Kellmer Jr. and Ben Sample near the bridge at Lower Pinedale.\nEverybody there said that the Oakton Hawks lost again.\nThe people from Oakton County and other Oakton Counties agree with that.\nThen we met Ben Dole.');
  it.each([
    ['a wrong last name', 'We met Ada Kellmar there.', ['Ada Kellmar -> Ada Kellmer']],
    ['a wrong first name, with a title and "Jr."', 'Then Gov. Adda Kellmer Jr. spoke.', ['Adda Kellmer -> Ada Kellmer']],
    ['the right name', 'We met Ada Kellmer there.', []],
    ['another person with a written name', 'We met Ada Sample there.', []],
    ['another team', 'We saw the Oakton Jawks and the Oakton Hawk.', []],
    ['a word that people wrote', 'We went to Oakton County and Oakton Counties.', []],
    ['a longer word', 'We drove to Lowermost Pinedale.', []],
    ['a last name without the whole name', 'We met Kellmar there.', []],
    ['a short last name', 'We met Ben Dole there. Everybody knew Dale.', []],
    ['a last name with the whole name', 'We met Ada Kellmer there. Everybody knew Kellmar.', ['Kellmar -> Kellmer']],
    ['a last name with a close whole name', 'We met Ada Kellmar there. Everybody knew Kellmar.', ['Ada Kellmar -> Ada Kellmer', 'Kellmar -> Kellmer']],
  ])('%s', (_, text, expected) => expect(close(text, wrote)).toEqual(expected));

  it('takes no name with an ordinary word', () => {
    expect(close('We met General McManger.', story('We met General Manager Ada Kellmer. The manager spoke.'))).toEqual([]);
  });

  it('takes the last name of a person in the text or the tags of the video', () => {
    expect(close('We met Kellmar there.', video('A walk with Ada Kellmer'))).toEqual(['Kellmar -> Kellmer']);
    expect(close('We met Kellmar there.', video('A walk', ['Ada Kellmer', 'kellmer']))).toEqual(['Kellmar -> Kellmer']);
  });

  it('names each spelling once, the longest first', () => {
    expect(close("We met Ada Kellmar. It is Ada Kellmar's idea. Everybody knew Kellmar.", wrote))
      .toEqual(['Ada Kellmar -> Ada Kellmer', 'Kellmar -> Kellmer']);
  });
});

const prose = (...content) => ({ type: 'prose', visible: true, data: { content: { type: 'doc', content: [{ type: 'paragraph', content }] } } });
const words = (text, ...marks) => ({ type: 'text', text, marks: marks.map((type) => ({ type })) });
// A part of the name has its own format, and readers do not see the second block.
const post = (name, publiclyVisible = true) => ({ publiclyVisible,
  published: { metadata: { title: 'A day at the river', credits: [{ name: 'Ben Sample' }] },
    blocks: [prose(words(`We met ${name.split(' ')[0]} `), words(name.split(' ')[1], 'bold'), words(' there.')),
      { ...prose(words('We met Gwen Hollister there.')), visible: false }] } });
const asset = (name, lifecycle = 'active') => ({ sourceId: 'video-library', objectKey: 'objects/one.mxf', objectVersionId: 'v1',
  sizeBytes: 100, lifecycle, name, originalName: 'one.mxf', nameSort: 'one', updatedAtSort: '2026-12-15T12:00:00Z',
  mimeType: 'application/mxf', kind: 'video', version: 1, preview: 'download_only', rightsStatus: 'complete', tags: [] });

describe('the list of the site', () => {
  beforeEach(() => clearEmulatorFirestore(
    `http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${db.projectId}/databases/(default)/documents`,
    { method: 'DELETE' }, db));
  /** Writes the document, and gives the change to the list as the trigger does. */
  async function write(kind, id, value) {
    const ref = db.doc(`${kind === 'story' ? 'cmsPosts' : 'mediaSourceAssets'}/${id}`);
    const before = await ref.get();
    await (value ? ref.set(value) : ref.delete());
    const event = { firestore: db, kind, before, after: await ref.get() };
    return { event, changed: await site.updateSiteNames(event) };
  }
  const names = async (text) =>
    (await site.readCloseNames({ firestore: db, assetId: 'other', segments: [{ text }] })).map(({ to }) => to).sort();

  it('is made from every published story and video at the first change', async () => {
    expect(await names('We met Ada Kellmar.')).toEqual([]);
    await Promise.all([db.doc('cmsPosts/old').set(post('Ada Kellmer')), db.doc('cmsPosts/draft').set(post('Cleo Marshfield', false)),
      db.doc('mediaSourceAssets/old').set(asset('A walk with Dora Winslow'))]);
    await write('story', 'new', post('Finn Tarrant'));
    expect(await names('We met Ada Kellmar, Dora Winslaw, Finn Tarrent, Ben Sampel, Gwen Hollistar and Cleo Marshfeld.'))
      .toEqual(['Ada Kellmer', 'Ben Sample', 'Dora Winslow', 'Finn Tarrant']);
  });

  it.each([
    ['withdrawn story', 'story', post('Ada Kellmer'), post('Ada Kellmer', false)],
    ['removed story', 'story', post('Ada Kellmer'), null],
    ['deleted video', 'video', asset('A walk with Ada Kellmer'), asset('A walk with Ada Kellmer', 'deleted')],
    ['changed title', 'video', asset('A walk with Ada Kellmer'), asset('A walk')],
  ])('loses the names of a %s, also when an old event comes late', async (_, kind, first, then) => {
    const { event } = await write(kind, 'one', first);
    expect(await names('We met Ada Kellmar.')).toEqual(['Ada Kellmer']);
    await write(kind, 'one', then);
    expect(await names('We met Ada Kellmar.')).toEqual([]);
    await site.updateSiteNames(event);
    expect(await names('We met Ada Kellmar.')).toEqual([]);
  });

  it('reads nothing for a write that changes no text', async () => {
    await write('story', 'one', post('Ada Kellmer'));
    expect((await write('story', 'one', { ...post('Ada Kellmer'), draft: 'New words' })).changed).toBe(false);
  });

  it('keeps both stories of two writers that make the list at once', async () => {
    await Promise.all([write('story', 'one', post('Ada Kellmer')), write('story', 'two', post('Dora Winslow'))]);
    expect(await names('We met Ada Kellmar and Dora Winslaw.')).toEqual(['Ada Kellmer', 'Dora Winslow']);
  });
});
