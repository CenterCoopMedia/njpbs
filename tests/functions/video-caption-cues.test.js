// Functions test group: unit
import { describe, it, expect } from 'vitest';
import captions from '../../functions/lib/video-caption-cues.js';
import contract from '../../functions/lib/video-transcript-contract.js';
import captionFiles from '../../functions/lib/transcript-captions.js';
import clips from '../../functions/lib/clip-transcript-export.js';

// Paragraph-shaped provider output reproduces the caption shown in Jules's report.
const paragraph = 'Yeah. I mean, if you cover immigration or criminal justice long enough, you will find that these processes are not explained by anyone. You know, the judges involved often don\'t know what the rules are. And so very often these people are, when they are released, are just sort of let out into the world. Sometimes they don\'t even have laces on their hands.';
const tokens = paragraph.split(' ');
const words = tokens.map((text, index) => ({ text, startSeconds: 10 + index * 0.4, endSeconds: 10.34 + index * 0.4 }));
const passage = { speaker: 'spk_0', text: paragraph, startSeconds: 10, endSeconds: words.at(-1).endSeconds, words };
const plainText = (cues) => cues.map(cue => cue.text).join(' ').replace(/\s+/g, ' ');

function checkCues(cues, source) {
  expect(cues.length).toBeGreaterThan(1);
  expect(plainText(cues)).toBe(source.text);
  for (const [index, cue] of cues.entries()) {
    expect(cue.text.split('\n').length).toBeLessThanOrEqual(2);
    expect(cue.text.split('\n').every(line => line.length <= 42)).toBe(true);
    expect(cue.endSeconds).toBeGreaterThan(cue.startSeconds);
    expect(cue.endSeconds - cue.startSeconds).toBeLessThanOrEqual(7);
    expect(cue.startSeconds).toBeGreaterThanOrEqual(source.startSeconds);
    expect(cue.endSeconds).toBeLessThanOrEqual(source.endSeconds);
    if (index) expect(cue.startSeconds).toBeGreaterThanOrEqual(cues[index - 1].endSeconds);
  }
}

describe('distribution caption cues', () => {
  it('splits a real paragraph into short cues on the supplied word times without changing the passage', () => {
    const original = structuredClone(passage);
    const cues = captions.captionCues([passage]);
    checkCues(cues, passage);
    for (const cue of cues) {
      expect(words.some(word => word.startSeconds.toFixed(3) === cue.startSeconds.toFixed(3))).toBe(true);
      expect(words.some(word => word.endSeconds.toFixed(3) === cue.endSeconds.toFixed(3))).toBe(true);
    }
    expect(passage).toEqual(original);
    expect(contract.transcriptExports([passage]).txt).toContain(paragraph);
  });

  it('uses the same cue text and line breaks in SRT and escaped WebVTT', () => {
    const cues = captions.captionCues([passage]);
    const srt = contract.transcriptSrt([passage]);
    const vtt = contract.transcriptExports([passage], { spk_0: '<Editor & guest>' }).vtt;
    expect(srt.trim().split('\n\n')).toHaveLength(cues.length);
    expect(vtt.trim().split('\n\n').slice(1)).toHaveLength(cues.length);
    for (const cue of cues) {
      expect(srt).toContain(cue.text);
      expect(vtt).toContain(`<v &lt;Editor &amp; guest&gt;>${cue.text}</v>`);
    }
    expect(srt).not.toContain('Editor');
  });

  it('marks the applicable draft cues while preserving timed text and speaker annotations', () => {
    const segments = [
      { speaker: 'spk_0', startSeconds: 0, endSeconds: 5, text: 'First second', words: [
        { text: 'First', startSeconds: 0.25, endSeconds: 1, confidence: 0.74 },
        { text: 'second', startSeconds: 4, endSeconds: 4.75, confidence: 0.75 },
      ] },
      { speaker: 'unknown', startSeconds: 2, endSeconds: 3, text: '<Door closes>', overlappingSpeech: true },
    ];
    const names = { spk_0: 'Host & guest' };
    const draft = captionFiles.transcriptVtt(segments, names, { draft: true });
    expect(draft).toBe([
      'WEBVTT',
      'NOTE Draft captions. Review before publishing.',
      'NOTE Review cue 1: low-confidence wording.',
      '1\n00:00:00.250 --> 00:00:01.000\n<v Host &amp; guest>First</v>',
      'NOTE Review cue 2: speaker uncertain, overlapping speech, estimated timing.',
      '2\n00:00:02.000 --> 00:00:03.000\n<v Unknown speaker>&lt;Door closes&gt;</v>',
      '3\n00:00:04.000 --> 00:00:04.750\n<v Host &amp; guest>second</v>',
    ].join('\n\n') + '\n');
    expect(draft.replace(/^NOTE .+\n\n/gm, '')).toBe(contract.transcriptExports(segments, names).vtt);
    expect(() => captionFiles.transcriptVtt([], names, { draft: true })).toThrow(/no timed text/);
  });

  it('keeps corrected words with estimated cue times when alignment is missing or stale', () => {
    const corrected = { ...passage, text: paragraph.replace('criminal justice', 'local government') };
    const stale = captions.captionCues([corrected]);
    const missing = captions.captionCues([{ ...corrected, words: undefined }]);
    checkCues(stale, corrected);
    expect(stale).toEqual(missing);
  });

  it('splits on pauses and speaker turns, caps long holds, and omits empty intervals', () => {
    const segments = [
      { speaker: 'spk_0', startSeconds: 0, endSeconds: 5, text: 'First second', words: [
        { text: 'First', startSeconds: 0, endSeconds: 1 }, { text: 'second', startSeconds: 4, endSeconds: 5 },
      ] },
      { speaker: 'spk_1', startSeconds: 5, endSeconds: 25, text: 'Held' },
      { speaker: 'spk_0', startSeconds: 25, endSeconds: 25, text: 'point' },
      { speaker: 'spk_0', startSeconds: 25, endSeconds: 26, text: ' \n ' },
    ];
    expect(captions.captionCues(segments)).toEqual([
      { speaker: 'spk_0', startSeconds: 0, endSeconds: 1, text: 'First' },
      { speaker: 'spk_0', startSeconds: 4, endSeconds: 5, text: 'second' },
      { speaker: 'spk_1', startSeconds: 5, endSeconds: 12, text: 'Held' },
    ]);
  });

  it('keeps an unbroken URL intact in its own cue', () => {
    const url = 'https://example.org/' + 'long'.repeat(15);
    expect(captions.captionCues([{ ...passage, text: `See ${url} today`, words: undefined }]).map(cue => cue.text))
      .toEqual(['See', url, 'today']);
  });

  it('preserves text and permits saving a provider passage that collapses to a single millisecond', () => {
    const tiny = { ...passage, startSeconds: 99.999, endSeconds: 100, words: undefined };
    const cues = captions.captionCues([tiny]);
    expect(plainText(cues)).toBe(paragraph);
    expect(cues.length).toBeGreaterThan(1);
    for (const cue of cues) {
      expect(cue).toMatchObject({ startSeconds: 99.999, endSeconds: 100 });
      expect(cue.text.split('\n').length).toBeLessThanOrEqual(2);
      expect(cue.text.split('\n').every(line => line.length <= 42)).toBe(true);
    }
    expect(contract.transcriptExports([tiny]).txt).toContain(paragraph);
    expect(contract.transcriptExports([tiny]).vtt).toContain('00:01:39.999 --> 00:01:40.000');
    const fractional = captions.captionCues([{ ...tiny, startSeconds: 99.9991, endSeconds: 99.9992 }]);
    expect(plainText(fractional)).toBe(paragraph);
    expect(fractional.every(cue => cue.startSeconds === 99.999 && cue.endSeconds === 100)).toBe(true);
    const eof = captions.captionCues([{ ...tiny, startSeconds: 99.9996, endSeconds: 100 }]);
    expect(plainText(eof)).toBe(paragraph);
    expect(eof.every(cue => cue.startSeconds === 99.999 && cue.endSeconds === 100)).toBe(true);
  });

  it('orders overlapping speaker cues by start time without losing either speaker\'s words', () => {
    const guest = { speaker: 'spk_1', startSeconds: 13, endSeconds: 14, text: 'A second speaker.' };
    const cues = captions.captionCues([passage, guest]);
    expect(cues.map(cue => cue.startSeconds)).toEqual(cues.map(cue => cue.startSeconds).toSorted((a, b) => a - b));
    expect(plainText(cues.filter(cue => cue.speaker === passage.speaker))).toBe(paragraph);
    expect(plainText(cues.filter(cue => cue.speaker === guest.speaker))).toBe(guest.text);
    expect(cues[1].speaker).toBe('spk_1');
  });

  it('handles overlapping and zero-duration provider words without invalid cue intervals', () => {
    const overlapping = { ...passage, words: words.map((word, index) => ({ ...word, endSeconds: index < words.length - 1 ? word.endSeconds + 0.2 : word.endSeconds })) };
    checkCues(captions.captionCues([overlapping]), overlapping);
    const zero = { ...passage, words: words.map((word, index) => index === 2 ? { ...word, endSeconds: word.startSeconds } : word) };
    checkCues(captions.captionCues([zero]), zero);
  });

  describe('a short word without its own time', () => {
    const vote = [['All', 3.3, 3.5], ['in', 3.5, 3.7], ['favor?', 3.7, 4.1], ['Aye.', 6, 6.3], ['A', 8.2, 8.3], ['vote', 8.3, 8.7]];
    const segment = (entries, endSeconds = 15) => ({ speaker: 'spk_0', startSeconds: 0, endSeconds,
      text: entries.map(([text]) => text).join(' '),
      words: entries.map(([text, startSeconds, end, confidence]) => ({ text, startSeconds, endSeconds: end, ...(confidence === undefined ? {} : { confidence }) })) });
    const times = (value) => captions.captionCues([value]).map(cue => [cue.text, cue.startSeconds, cue.endSeconds]);
    const measured = [['All in favor?', 3.3, 4.1], ['Aye.', 6, 6.3], ['A vote', 8.2, 8.7]];

    it.each([
      ['no length', [8.2, 8.2], [8.3, 8.7]],
      ['no length, and the start of the next word', [8.2, 8.2], [8.2, 8.7]],
      ['the length that the worker adds, and the start of the next word', [8.2, 8.21], [8.2, 8.7]],
    ])('leaves the times of the other words alone: %s', (_, short, next) => {
      expect(times(segment(vote))).toEqual(measured);
      const changed = [...vote.slice(0, 4), ['A', ...short], ['vote', ...next]];
      expect(times(segment(changed))).toEqual(measured);
      expect(captions.captionCues([segment(changed)], { draft: true }).flatMap(cue => cue.reviewNotes)).toEqual([]);
    });

    it.each([
      ['with the word before it', [['vote', 8.3, 8.6], ['now', 8.7, 8.7]], 8.7, [['A vote now', 8.2, 8.7]]],
      ['with a word that fills the passage', [['vote', 8.3, 8.7], ['now', 8.7, 8.7]], 8.7, [['A vote now', 8.2, 8.7]]],
      ['after a long pause', [['vote', 8.3, 8.7], ['Yes', 13, 13], ['now', 13, 13]], 13, [['A vote', 8.2, 8.7], ['Yes now', 12.92, 13]]],
    ])('at the end of a passage is shown %s', (_, entries, end, expected) => {
      expect(times(segment([...vote.slice(0, 5), ...entries], end)).slice(2)).toEqual(expected);
    });

    it('is shown for a moment when it stands alone', () => {
      expect(times(segment([...vote.slice(0, 3), ['Aye.', 6, 6], ...vote.slice(4)]))[1]).toEqual(['Aye.', 6, 6.08]);
    });

    it('keeps its own low confidence', () => {
      const uncertain = segment([...vote.slice(0, 4), ['A', 8.2, 8.2, 0.4], ['vote', 8.2, 8.7, 0.9]]);
      expect(captions.captionCues([uncertain], { draft: true }).map(cue => cue.reviewNotes))
        .toEqual([[], [], ['low-confidence wording']]);
    });

    it('gives estimated times when four words share one place', () => {
      const lost = segment(vote.map(([text, start, end], index) => index < 4 ? [text, 3.3, 3.3] : [text, start, end]));
      expect(captions.captionCues([lost])).toEqual(captions.captionCues([{ ...lost, words: undefined }]));
      expect(captions.captionCues([lost], { draft: true })[0].reviewNotes).toEqual(['estimated timing']);
    });
  });

  it('rebases timed words before splitting a clip and preserves the source word alignment', () => {
    const clip = { inMs: 10000, outMs: 20000, output: { sourceStartSeconds: 10, sourceFrameDurationSeconds: 0.04 } };
    const selected = clips.clipTranscriptSegments([passage], clip);
    const cues = captions.captionCues(selected);
    expect(selected[0].words[0].startSeconds).toBe(0);
    expect(selected[0].words.at(-1).endSeconds).toBeLessThanOrEqual(10);
    expect(passage.words[0].startSeconds).toBe(10);
    checkCues(cues, selected[0]);
    expect(cues[0].startSeconds).toBe(0);
    for (const cue of cues) expect(selected[0].words.some(word => word.startSeconds.toFixed(3) === cue.startSeconds.toFixed(3))).toBe(true);
  });
});
