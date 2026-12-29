// Functions test group: unit
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import sax from "sax";
import { fromParser } from "imsc/doc.js";
import { generateISD } from "imsc/isd.js";
import contract from "../../functions/lib/video-transcript-contract.js";
import captionFiles from "../../functions/lib/transcript-captions.js";
import cueModule from "../../functions/lib/video-caption-cues.js";
import formats from "../../functions/lib/caption-broadcast-formats.js";
import editModule from "../../functions/lib/caption-edits.js";
import clips from "../../functions/lib/clip-transcript-export.js";

// Owned fixtures. tests/captions/test_scc_reader.py reads the edited SCC file with pycaption.
const fixture = (name) => readFileSync(new URL(`../fixtures/captions/${name}`, import.meta.url), "utf8");
const segments = JSON.parse(fixture("broadcast-captions.segments.json"));
const patches = JSON.parse(fixture("edited-captions.patches.json"));
const names = { spk_0: "Pat Host", spk_1: "Ana Muñoz & Co." };
const label = (speaker) => names[speaker] ?? "Unknown speaker";
const identity = { sourceId: "video-library", assetId: "asset-1", transcriptId: "a".repeat(64) };
const job = { id: "a".repeat(64), editRevision: 0, durationSeconds: 60, speakerNames: names };
const edit = (captions, from = segments, target = job) =>
  contract.applyTranscriptEdit(
    target,
    from,
    contract.parseTranscriptEdit({ ...identity, revision: 0, captions }),
  ).segments;
const handler = { info: () => {}, warn: () => true, error: () => true, fatal: () => {} };
const numbered = (from) => cueModule.numberedCaptions(from);
const music = numbered(segments).find((caption) => caption.text.includes("Theme music"));

describe("caption edits", () => {
  it("keeps moved, retimed and sound captions in the VTT, SCC and Timed Text fixture files", () => {
    const edited = edit(patches);
    const cues = cueModule.captionCues(edited);
    expect(captionFiles.transcriptVtt(edited, names)).toBe(fixture("edited-captions.vtt"));
    expect(formats.captionScc(cues)).toBe(fixture("edited-captions.scc"));
    expect(formats.captionTtml(cues, { label, languageCode: "en-US" })).toBe(fixture("edited-captions.ttml"));
  });

  it.each(editModule.CAPTION_POSITIONS)("shows a caption at %s in Timed Text", (position) => {
    const [height, side] = position.split("-");
    const cue = { speaker: "spk_0", startSeconds: 1, endSeconds: 2, text: "Hello.", position };
    const other = { speaker: "spk_1", startSeconds: 3, endSeconds: 4, text: "Hi." };
    const doc = fromParser(formats.captionTtml([cue, other], { label }), handler, null, sax.parser(true, { xmlns: true }));
    const shown = (time) => {
      const found = [];
      const walk = (node, region) => {
        if (node.kind === "p") found.push([region, node.styleAttrs["http://www.w3.org/ns/ttml#styling textAlign"]]);
        node.contents?.forEach((child) => walk(child, region));
      };
      generateISD(doc, time, handler).contents.forEach((region) => walk(region, region.id));
      return found;
    };
    expect(shown(1.5)).toEqual([[height, { left: "start", center: "center", right: "end" }[side]]]);
    expect(shown(3.5)).toEqual([["bottom", "center"]]);
  });

  it("changes the caption version, and gives the first version again when the caption is put back", () => {
    const first = captionFiles.captionVersion(segments, names);
    const target = { index: music.index, cue: music.cue };
    for (const change of [{ position: "top-center" }, { sound: true }, { startMs: 15100, endMs: 16900 }]) {
      const edited = edit([{ ...target, ...change }]);
      expect(captionFiles.captionVersion(edited, names)).not.toBe(first);
      expect(edit([target], edited)).toEqual(segments);
      expect(captionFiles.captionVersion(edit([target], edited), names)).toBe(first);
    }
    expect(() => edit([{ ...target, position: "bottom-center", sound: false, startMs: 15000, endMs: 17000 }])).toThrow(
      "Transcript edit has no changes",
    );
  });

  it("puts brackets around a sound that has none, and no speaker", () => {
    const [cough] = edit([{ index: 0, cue: 0, sound: true }], [
      { speaker: "spk_0", startSeconds: 1, endSeconds: 2, text: "door slams" },
    ]);
    expect(captionFiles.transcriptVtt([cough], names)).toContain("\n<c.sound>[door slams]</c>\n");
    expect(contract.transcriptSrt([cough])).toContain("\n[door slams]\n");
    const ttml = formats.captionTtml(cueModule.captionCues([cough]), { label });
    expect(ttml).toContain(' ttm:role="sound"');
    expect(ttml).not.toContain("ttm:agent=");
  });

  it("numbers captions in file order after a caption moves in time", () => {
    const passages = [1, 3, 5].map((startSeconds, index) => ({
      speaker: "spk_0", startSeconds, endSeconds: startSeconds + 1, text: `Line ${index}.`,
    }));
    const edited = edit([{ index: 0, cue: 0, startMs: 6000, endMs: 7000 }], passages);
    expect(numbered(edited).map(({ number, index, transcriptStartSeconds }) => [number, index, transcriptStartSeconds])).toEqual(
      [[1, 1, 3], [2, 2, 5], [3, 0, 1]],
    );
    expect(contract.transcriptPage(job, edited).captions).toEqual(numbered(edited));
  });

  it("ends the caption changes of a passage when its words change, and keeps them with a new speaker", () => {
    const edited = edit([{ index: 0, cue: 0, position: "top-left" }]);
    const change = (patch) =>
      contract.applyTranscriptEdit(job, edited, { segments: [{ index: 0, ...patch }], speakerNames: {} }).segments[0];
    expect(change({ text: "Good evening." }).captionEdits).toBeUndefined();
    expect(change({ speaker: "spk_1" }).captionEdits).toEqual(edited[0].captionEdits);
  });

  it("drops a change whose caption has other words after new word timing", () => {
    const passage = { speaker: "spk_0", startSeconds: 0, endSeconds: 6, text: "One two three four" };
    const [edited] = edit([{ index: 0, cue: 0, position: "top-left" }], [passage]);
    const word = (text, startSeconds, endSeconds) => ({ text, startSeconds, endSeconds });
    const close = [word("One", 0, 1), word("two", 1, 2), word("three", 2, 3), word("four", 3, 4)];
    const apart = [word("One", 0, 1), word("two", 1, 2), word("three", 4, 5), word("four", 5, 6)];
    expect(cueModule.keepCurrentCaptionEdits({ ...edited, words: close }).captionEdits).toHaveLength(1);
    expect(cueModule.keepCurrentCaptionEdits({ ...edited, words: apart }).captionEdits).toBeUndefined();
  });

  it.each([
    ["an empty list", []],
    ["a start without an end", [{ index: 0, cue: 0, startMs: 1 }]],
    ["an end before the start", [{ index: 0, cue: 0, startMs: 5, endMs: 5 }]],
    ["an unknown place", [{ index: 0, cue: 0, position: "left" }]],
    ["an unknown field", [{ index: 0, cue: 0, text: "New words" }]],
    ["the same caption twice", [{ index: 0, cue: 0, sound: true }, { index: 0, cue: 0 }]],
  ])("refuses %s", (_name, captions) => {
    expect(() => contract.parseTranscriptEdit({ ...identity, revision: 0, captions })).toThrow(
      expect.objectContaining({ status: 400 }),
    );
  });

  it("refuses caption changes together with words, and a caption that is not there or ends after the video", () => {
    const captions = [{ index: 0, cue: 0, sound: true }];
    for (const extra of [{ segments: [{ index: 0, text: "x" }] }, { reviewed: true }, { approveCaptions: "b".repeat(64) }]) {
      expect(() => contract.parseTranscriptEdit({ ...identity, revision: 0, captions, ...extra })).toThrow(
        "Transcript edit is invalid",
      );
    }
    expect(() => edit([{ index: 0, cue: 40, sound: true }])).toThrow(expect.objectContaining({ status: 409 }));
    expect(() => edit([{ index: 0, cue: 0, startMs: 1, endMs: 60_001 }])).toThrow("before the video ends");
  });

  it("refuses SRT and names the caption that it cannot place", () => {
    const edited = edit([{ index: music.index, cue: music.cue, position: "top-center" }]);
    expect(() => contract.transcriptSrt(edited)).toThrow(
      expect.objectContaining({
        status: 409,
        message: `Caption ${music.number} at 00:00:15.000 was moved, and SRT cannot keep a position. Download VTT instead.`,
      }),
    );
  });

  it("shows overlapping captions at two heights together, and takes turns for two sides of one height", () => {
    const cue = { speaker: "spk_0", startSeconds: 10, endSeconds: 14, text: "Down here.", position: undefined };
    const second = { ...cue, speaker: "spk_1", text: "Up here." };
    const shows = (scc) => scc.split("942f 942f").length - 1;
    expect(shows(formats.captionScc([cue, { ...second, position: "top-center" }]))).toBe(1);
    expect(shows(formats.captionScc([{ ...cue, position: "top-left" }, { ...second, position: "top-right" }]))).toBe(2);
  });

  it("moves changed captions to the time of a clip, and refuses a clip that cuts one", () => {
    const passages = [
      { speaker: "spk_0", startSeconds: 10, endSeconds: 12, text: "First." },
      { speaker: "spk_0", startSeconds: 12, endSeconds: 14, text: "Second." },
    ];
    const clipJob = { ...job, durationSeconds: 60 };
    const clip = (inMs, outMs) => ({ id: "clip", inMs, outMs, output: { frameDurationSeconds: 0.04 } });
    const file = (from, format, range = clip(10_000, 14_000)) =>
      clips.clipTranscriptExport(from, clipJob, range, { id: "asset-1", name: "Clip" }, format).body;
    const inside = edit([{ index: 1, cue: 0, startMs: 12_500, endMs: 13_500, position: "top-left" }], passages);
    expect(file(inside, "vtt")).toContain("00:00:02.500 --> 00:00:03.500 line:10% position:10% align:start");
    const early = edit([{ index: 1, cue: 0, startMs: 9_000, endMs: 11_000 }], passages);
    expect(() => file(early, "vtt")).toThrow(expect.objectContaining({ status: 409, message: expect.stringMatching(/^Caption 1 was changed/) }));
    expect(() => file(early, "vtt", clip(10_000, 12_000))).toThrow("this clip cuts it");
    expect(file(early, "txt")).toContain("Second.");
  });

  it("keeps a change in a clip whose shifted word times would join two captions", () => {
    const words = [["First", 1.001, 1.501], ["second", 2.501, 3.001]].map(([text, startSeconds, endSeconds]) => ({
      text, startSeconds, endSeconds,
    }));
    const passage = { speaker: "spk_0", startSeconds: 1.001, endSeconds: 3.001, text: "First second", words };
    const clip = { id: "clip", inMs: 501, outMs: 4000, output: { sourceStartSeconds: 0.5005, sourceFrameDurationSeconds: 1001 / 30000 } };
    const file = (captions, format) =>
      clips.clipTranscriptExport(edit(captions, [passage]), job, clip, { id: "asset-1", name: "Clip" }, format).body;
    const vtt = file([{ index: 0, cue: 0, position: "top-left" }], "vtt");
    expect(vtt.split(" --> ")).toHaveLength(3);
    expect(vtt).toContain("line:10% position:10% align:start\n<v Pat Host>First</v>");
    expect(() => file([{ index: 0, cue: 0, position: "top-left" }], "srt")).toThrow("SRT cannot keep a position");
    expect(file([{ index: 0, cue: 1, sound: true }], "srt")).toContain("[second]");
  });
});
