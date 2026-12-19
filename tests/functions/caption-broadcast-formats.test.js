// Functions test group: unit
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import sax from "sax";
import { fromParser } from "imsc/doc.js";
import { generateISD } from "imsc/isd.js";
import cueModule from "../../functions/lib/video-caption-cues.js";
import formats from "../../functions/lib/caption-broadcast-formats.js";

// Owned fixtures. tests/captions/test_scc_reader.py reads the same SCC file with
// pycaption. After an intended writer change, rewrite the .cues.json, .scc and .ttml
// files from the segments with captionCues, captionScc and captionTtml.
const fixture = (name) =>
  readFileSync(new URL(`../fixtures/captions/broadcast-captions.${name}`, import.meta.url), "utf8");
const segments = JSON.parse(fixture("segments.json"));
const cues = cueModule.captionCues(segments);
const names = { spk_0: "Pat Host", spk_1: "Ana Muñoz & Co." };
const label = (speaker) => names[speaker] ?? "Unknown speaker";

// imscJS is the IMSC reference parser. A handler that returns true makes it stop and
// throw on the first profile or syntax fault, including warnings.
const handler = { info: () => {}, warn: () => true, error: () => true, fatal: () => {} };
const readImsc = (ttml) => fromParser(ttml, handler, null, sax.parser(true, { xmlns: true }));

function shownText(isd) {
  const lines = [];
  const walk = (node) => {
    if (node.kind === "br") lines.push("\n");
    if (typeof node.text === "string") lines.push(node.text);
    node.contents?.forEach(walk);
  };
  walk(isd);
  return lines.join("");
}

describe("broadcast caption formats", () => {
  it("builds the fixture files from the owned caption cues", () => {
    expect(JSON.parse(fixture("cues.json"))).toEqual(cues);
    expect(formats.captionScc(cues)).toBe(fixture("scc"));
    expect(formats.captionTtml(cues, { label, languageCode: "en-US" })).toBe(fixture("ttml"));
  });

  it("writes Timed Text that the IMSC reference parser reads without a fault, cue by cue", () => {
    const doc = readImsc(fixture("ttml"));
    const changes = new Set(cues.flatMap((cue) => [cue.startSeconds, cue.endSeconds]));
    expect(doc.getMediaTimeEvents()).toEqual([0, ...[...changes].sort((a, b) => a - b)]);
    for (const cue of cues) {
      const time = (cue.startSeconds + cue.endSeconds) / 2;
      // Timed Text shows overlapping speakers together, in cue order.
      const active = cues.filter((other) => other.startSeconds <= time && time < other.endSeconds);
      expect(shownText(generateISD(doc, time, handler))).toBe(active.map((other) => other.text).join(""));
    }
    expect(fixture("ttml")).toContain('<ttm:name type="full">Ana Muñoz &amp; Co.</ttm:name>');
  });

  it("keeps every approved word and time in Timed Text for overlapping, coincident and nested cues", () => {
    // Seeded cue lists with the same patterns as tests/captions/test_scc_reader.py.
    let seed = 314;
    const random = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    const pick = (values) => values[Math.floor(random() * values.length)];
    const vocabulary = "the vote in Trenton is on Tuesday ¿qué tal? señor Muñoz ♪ “quoted” © ½ — 5% $12 & <b>".split(
      " ",
    );
    for (let caseNumber = 0; caseNumber < 60; caseNumber++) {
      const generated = [];
      let time = 0;
      for (let count = 2 + Math.floor(random() * 7); count > 0; count--) {
        const previous = generated.at(-1);
        const pattern = previous ? pick(["after", "after", "overlap", "coincident", "nested"]) : "after";
        let [start, end] = [0, 0];
        if (pattern === "after") {
          start = time + pick([0, 0, 0.5, 2]);
          end = start + 1.5 + random() * 4.5;
        } else if (pattern === "coincident") [start, end] = [previous.startSeconds, previous.endSeconds];
        else if (pattern === "nested") {
          start = previous.startSeconds + 0.5;
          end = Math.max(start + 0.5, previous.endSeconds - 0.5);
        } else {
          start = (previous.startSeconds + previous.endSeconds) / 2;
          end = previous.endSeconds + 1 + random() * 3;
        }
        const text = Array.from({ length: 1 + Math.floor(random() * 9) }, () => pick(vocabulary)).join(" ");
        generated.push({
          speaker: `spk_${Math.floor(random() * 3)}`,
          startSeconds: +start.toFixed(3),
          endSeconds: +end.toFixed(3),
          text,
        });
        time = Math.max(time, end);
      }
      const ordered = generated.toSorted((first, second) => first.startSeconds - second.startSeconds);
      const paragraphs = [];
      const walk = (node) => (node.kind === "p" ? paragraphs.push(node) : node.contents?.forEach(walk));
      walk(readImsc(formats.captionTtml(ordered, { label })).body);
      expect(paragraphs.map((node) => [node.begin, node.end, shownText(node)])).toEqual(
        ordered.map((cue) => [cue.startSeconds, cue.endSeconds, cue.text]),
      );
    }
  });

  it("reports a malformed Timed Text file, so the parser check can fail", () => {
    const broken = fixture("ttml").replace('begin="00:00:01.000"', 'begin="one second"');
    expect(() => readImsc(broken)).toThrow("Malformed begin value");
  });

  it("refuses captions that SCC cannot show instead of changing them", () => {
    const cue = { speaker: "spk_0", startSeconds: 1, endSeconds: 2, text: "Hello." };
    expect(() => formats.captionScc([cue, { ...cue, startSeconds: 2, endSeconds: 3, text: "Great news 🎉" }])).toThrow(
      expect.objectContaining({ status: 409, message: expect.stringContaining('Cue 2 has "🎉"') }),
    );
    const long = Array.from({ length: 5 }, (_, index) => `${index}`.repeat(20)).join(" ");
    expect(() => formats.captionScc([{ ...cue, text: long }])).toThrow(
      expect.objectContaining({ status: 409, message: expect.stringContaining("Cue 1 is too long") }),
    );
  });
});
