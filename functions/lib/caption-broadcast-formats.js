"use strict";

const { SourceMediaValidationError } = require("./source-media-contract");
const { DEFAULT_POSITION, captionPlace } = require("./caption-edits");

// SCC carries CEA-608 pop-on captions on channel 1 with 29.97 fps drop-frame timecode.
// A row holds 32 columns, and a pop-on caption uses at most four rows. They are at the bottom unless
// an editor moved the caption.
const COLUMNS = 32;
const MAX_ROWS = 4;
const LAST_ROW = 15;
// Longer than the 0.05 s floor that SCC readers accept for one caption.
const MIN_DISPLAY_FRAMES = 2;

function parity(byte) {
  let ones = 0;
  for (let rest = byte; rest; rest >>= 1) ones += rest & 1;
  return ones % 2 ? byte : byte | 0x80;
}
const word = (first, second) => [first, second].map((byte) => parity(byte).toString(16).padStart(2, "0")).join("");
// Control codes and two-byte characters are sent twice; decoders drop the repeat.
const twice = (first, second) => [word(first, second), word(first, second)];
const RCL = twice(0x14, 0x20);
const ENM = twice(0x14, 0x2e);
const EDM = twice(0x14, 0x2c);
const EOC = twice(0x14, 0x2f);
const PAC_BYTES = [
  null,
  [0x11, 0x40],
  [0x11, 0x60],
  [0x12, 0x40],
  [0x12, 0x60],
  [0x15, 0x40],
  [0x15, 0x60],
  [0x16, 0x40],
  [0x16, 0x60],
  [0x17, 0x40],
  [0x17, 0x60],
  [0x10, 0x40],
  [0x13, 0x40],
  [0x13, 0x60],
  [0x14, 0x40],
  [0x14, 0x60],
];

// The CEA-608 character sets. Nine ASCII positions show other characters.
const BASIC = new Map();
for (let code = 0x20; code < 0x7f; code++) BASIC.set(String.fromCharCode(code), code);
for (const ascii of "*\\^_`{|}~") BASIC.delete(ascii);
[..."á", "é", "í", "ó", "ú", "ç", "÷", "Ñ", "ñ"].forEach((character, index) =>
  BASIC.set(character, [0x2a, 0x5c, 0x5e, 0x5f, 0x60, 0x7b, 0x7c, 0x7d, 0x7e][index]),
);
const TWO_BYTE = new Map();
const addSet = (first, characters) =>
  [...characters].forEach((character, index) => {
    if (character !== "\0") TWO_BYTE.set(character, [first, 0x20 + index]);
  });
addSet(0x11, "\0".repeat(16) + "®°½¿™¢£♪à\0èâêîôû");
addSet(0x12, "ÁÉÓÚÜü‘¡*’—©℠•“”ÀÂÇÈÊËëÎÏïÔÙùÛ«»");
addSet(0x13, "ÃãÍÌìÒòÕõ{}\\^_¦~ÄäÖöß¥¤|ÅåØø┌┐└┘");
// Extended characters (second byte sets 0x12 and 0x13) replace the column before them,
// so a decoder without them still shows a close basic character.
const FALLBACK = { "‘": "'", "’": "'", "“": '"', "”": '"', "«": '"', "»": '"', "¡": "!" };
const fallback = (character) => {
  const base = character.normalize("NFD")[0];
  return FALLBACK[character] ?? (BASIC.has(base) ? base : "-");
};
// Typographic forms that have a plain equivalent in the character set.
const PLAIN = { "…": "...", "–": "-" };

function broadcastText(text, number) {
  const plain = text
    .normalize("NFC")
    .replace(/[…–]/g, (character) => PLAIN[character])
    .replace(/\s+/g, " ")
    .trim();
  const unsupported = [...plain].find((character) => !BASIC.has(character) && !TWO_BYTE.has(character));
  if (unsupported) {
    throw new SourceMediaValidationError(
      `Cue ${number} has "${unsupported}", which broadcast captions cannot show. Correct it and approve again.`,
      409,
    );
  }
  return plain;
}

function rows(text) {
  const lines = [];
  let line = "";
  // A speaker change marker stays on the row of the word it marks.
  for (let piece of text.split(/(?<!^>>|\s>>) /)) {
    if (line && line.length + 1 + piece.length > COLUMNS) {
      lines.push(line);
      line = "";
    }
    // A word longer than a row continues on the next row.
    for (; piece.length > COLUMNS; piece = piece.slice(COLUMNS)) lines.push(piece.slice(0, COLUMNS));
    line = line ? `${line} ${piece}` : piece;
  }
  lines.push(line);
  return lines;
}

// Units are code words that must be sent together, one word per frame.
function rowUnits(line, row, side) {
  const free = COLUMNS - line.length;
  const column = side === "left" ? 0 : side === "right" ? free : Math.floor(free / 2);
  const [first, base] = PAC_BYTES[row];
  const units = [twice(first, base + 0x10 + 2 * Math.floor(column / 4))];
  if (column % 4) units.push(twice(0x17, 0x20 + (column % 4)));
  let pending = null;
  const basic = (code) => {
    if (pending === null) {
      pending = code;
      return;
    }
    units.push([word(pending, code)]);
    pending = null;
  };
  const flush = () => {
    if (pending !== null) units.push([word(pending, 0)]);
    pending = null;
  };
  for (const character of line) {
    if (BASIC.has(character)) {
      basic(BASIC.get(character));
      continue;
    }
    const [set, code] = TWO_BYTE.get(character);
    if (set !== 0x11) basic(BASIC.get(fallback(character)));
    flush();
    units.push(twice(set, code));
  }
  flush();
  return units;
}

const frameOf = (seconds) => Math.round((seconds * 30000) / 1001);

function dropFrameTimecode(frames) {
  const tenMinutes = Math.floor(frames / 17982);
  const rest = frames % 17982;
  const label = frames + 18 * tenMinutes + (rest < 2 ? 0 : 2 * Math.floor((rest - 2) / 1798));
  const pad = (value) => String(value).padStart(2, "0");
  return `${pad(Math.floor(label / 108000))}:${pad(Math.floor(label / 1800) % 60)}:${pad(Math.floor(label / 30) % 60)};${pad(label % 30)}`;
}

// Spans of time with the same approved cues on screen, in time order. Cues arrive sorted by
// start, so one sweep over the boundaries keeps the cues on screen in cue order.
function spans(cues) {
  const times = [...new Set(cues.flatMap((cue) => [cue.startSeconds, cue.endSeconds]))].sort((a, b) => a - b);
  const result = [];
  let active = [];
  let next = 0;
  for (let index = 0; index + 1 < times.length; index++) {
    const [startSeconds, endSeconds] = [times[index], times[index + 1]];
    active = active.filter((number) => cues[number - 1].endSeconds > startSeconds);
    for (; next < cues.length && cues[next].startSeconds <= startSeconds; next++) {
      if (cues[next].endSeconds > startSeconds) active.push(next + 1);
    }
    const last = result.at(-1);
    if (!active.length) continue;
    if (last?.endSeconds === startSeconds && String(last.numbers) === String(active)) last.endSeconds = endSeconds;
    else result.push({ numbers: [...active], startSeconds, endSeconds });
  }
  return result;
}

// A block is the rows of the cues that share one place on the picture.
function firstRow({ height, lines }) {
  if (height === "top") return 1;
  return height === "middle" ? Math.floor((LAST_ROW - lines.length) / 2) + 1 : LAST_ROW - lines.length + 1;
}
const loadUnits = (blocks) => [
  RCL,
  ENM,
  ...blocks
    .toSorted((first, second) => firstRow(first) - firstRow(second))
    .flatMap((block) => block.lines.flatMap((line, row) => rowUnits(line, firstRow(block) + row, block.side))),
];
const rowCount = (blocks) => blocks.reduce((sum, block) => sum + block.lines.length, 0);
const frameCount = (units) => units.reduce((sum, unit) => sum + unit.length, 0);

// SCC shows one pop-on caption at a time. Where approved cues overlap, the cues on
// screen show together in cue order, with each speaker change marked, when they fit four
// rows. Where they do not fit, the cues not shown yet take equal turns in cue order, or the
// cue that started last shows when all have shown. No approved word is dropped: a turn that
// cannot show before its share ends is refused with the cue numbers and times.
function onScreen(cues) {
  // A sound has no speaker, so it gets no marker and the speaker before it goes on after it.
  const speakerAfter = (number, previous) => (cues[number - 1].sound ? previous : cues[number - 1].speaker);
  const marked = (number, previous) => {
    const cue = cues[number - 1];
    return broadcastText(`${speakerAfter(number, previous) !== previous ? ">> " : ""}${cue.text}`, number);
  };
  // Cues in one place join there. Null when two places are at the same height, where they could cover each other.
  const together = (numbers, previous) => {
    const texts = new Map();
    let before = previous;
    for (const number of numbers) {
      const position = cues[number - 1].position ?? DEFAULT_POSITION;
      texts.set(position, [...(texts.get(position) ?? []), marked(number, before)]);
      before = speakerAfter(number, before);
    }
    const blocks = [...texts].map(([position, parts]) => ({
      ...captionPlace({ position }),
      lines: rows(parts.join(" ")),
    }));
    return new Set(blocks.map(({ height }) => height)).size === blocks.length ? blocks : null;
  };
  const alone = (number, previous) => {
    const blocks = [{ ...captionPlace(cues[number - 1]), lines: rows(marked(number, previous)) }];
    if (rowCount(blocks) > MAX_ROWS) {
      throw new SourceMediaValidationError(
        `Cue ${number} is too long for a broadcast caption. Split it and approve again.`,
        409,
      );
    }
    return blocks;
  };
  /** @type {{ units: string[][], startSeconds: number, endSeconds: number, turn?: { numbers: number[], startSeconds: number, endSeconds: number, deadlineSeconds: number } }[]} */
  const shown = [];
  const emitted = new Set();
  let speaker;
  for (const { numbers, startSeconds, endSeconds } of spans(cues)) {
    const blocks = together(numbers, speaker);
    if (blocks && rowCount(blocks) <= MAX_ROWS) {
      shown.push({ units: loadUnits(blocks), startSeconds, endSeconds });
      numbers.forEach((number) => {
        emitted.add(number);
        speaker = speakerAfter(number, speaker);
      });
      continue;
    }
    const waiting = numbers.filter((number) => !emitted.has(number));
    const turns = waiting.length ? waiting : [numbers.at(-1)];
    const share = (endSeconds - startSeconds) / turns.length;
    turns.forEach((number, index) => {
      emitted.add(number);
      const start = startSeconds + index * share;
      shown.push({
        units: loadUnits(alone(number, speaker)),
        startSeconds: start,
        endSeconds: start + share,
        // Turns must all show before the overlap ends; a lone waiting cue must show before its own end.
        turn: {
          numbers,
          startSeconds,
          endSeconds,
          deadlineSeconds: turns.length > 1 ? endSeconds : cues[number - 1].endSeconds,
        },
      });
      speaker = speakerAfter(number, speaker);
    });
  }
  return shown;
}

// Each caption is loaded into hidden memory as soon as the previous one shows, then
// shown with End Of Caption at its start frame. A caption is cleared at its end when a
// gap follows; otherwise it shows until the next caption replaces it. When loading
// cannot finish in time, the caption shows on the first free frame after it.
function captionScc(approvedCues) {
  const cues = onScreen(approvedCues);
  const lines = [];
  let cursor = 0;
  const put = (unit, frame) => {
    const start = Math.max(cursor, frame);
    const last = lines.at(-1);
    if (last && last.frame + last.words.length === start) last.words.push(...unit);
    else lines.push({ frame: start, words: [...unit] });
    cursor = start + unit.length;
    return start;
  };
  let clearAt = null;
  cues.forEach(({ units, startSeconds, endSeconds, turn }, index) => {
    const show = frameOf(startSeconds);
    let frame = index === 0 ? show - frameCount(units) : cursor;
    for (const unit of units) {
      if (clearAt !== null && clearAt < show && Math.max(cursor, frame) + unit.length > clearAt) {
        put(EDM, clearAt);
        clearAt = null;
      }
      frame = put(unit, frame) + unit.length;
    }
    if (clearAt !== null && clearAt < show) put(EDM, clearAt);
    const shown = put(EOC, show);
    if (turn && shown >= frameOf(turn.deadlineSeconds)) {
      throw new SourceMediaValidationError(
        `Cues ${turn.numbers.join(", ")} overlap from ${clock(turn.startSeconds)} to ${clock(turn.endSeconds)} and are too long to show in turn in broadcast captions. Shorten or retime them and approve again.`,
        409,
      );
    }
    clearAt = Math.max(frameOf(endSeconds), shown + MIN_DISPLAY_FRAMES);
  });
  if (clearAt !== null) put(EDM, clearAt);
  return (
    "Scenarist_SCC V1.0\n\n" +
    lines.map((line) => `${dropFrameTimecode(line.frame)}\t${line.words.join(" ")}`).join("\n\n") +
    "\n"
  );
}

const xml = (value) =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
function clock(seconds) {
  const milliseconds = Math.round(seconds * 1000);
  const pad = (value, size = 2) => String(value).padStart(size, "0");
  return `${pad(Math.floor(milliseconds / 3600000))}:${pad(Math.floor(milliseconds / 60000) % 60)}:${pad(Math.floor(milliseconds / 1000) % 60)}.${pad(milliseconds % 1000, 3)}`;
}

const TTML_REGIONS = { top: "before", middle: "center", bottom: "after" };
const TTML_SIDES = { left: "start", right: "end" };

// IMSC 1.1 Text profile TTML. Speakers are TTML agents, so their names travel as data. A sound has no
// agent and carries the role "sound".
function captionTtml(cues, { label, languageCode = "en-US" }) {
  const speakers = [...new Set(cues.filter((cue) => !cue.sound).map((cue) => cue.speaker))];
  const agent = (speaker) => `speaker-${speakers.indexOf(speaker) + 1}`;
  // A region on the body covers every caption in it, so with moved captions each one names its own.
  const moved = cues.some((cue) => cue.position);
  const heights = ["top", "middle", "bottom"].filter(
    (height) => height === "bottom" || cues.some((cue) => captionPlace(cue).height === height),
  );
  const attributes = (cue) => {
    const { height, side } = captionPlace(cue);
    return (
      (cue.sound ? ' ttm:role="sound"' : ` ttm:agent="${agent(cue.speaker)}"`) +
      (moved ? ` region="${height}"` : "") +
      ' style="caption"' +
      (side === "center" ? "" : ` tts:textAlign="${TTML_SIDES[side]}"`)
    );
  };
  return `<?xml version="1.0" encoding="UTF-8"?>
<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:ttp="http://www.w3.org/ns/ttml#parameter" xmlns:tts="http://www.w3.org/ns/ttml#styling" ttp:contentProfiles="http://www.w3.org/ns/ttml/profile/imsc1.1/text" xml:lang="${xml(languageCode)}">
  <head>
    <metadata>
${speakers.map((speaker) => `      <ttm:agent xml:id="${agent(speaker)}" type="person"><ttm:name type="full">${xml(label(speaker))}</ttm:name></ttm:agent>`).join("\n")}
    </metadata>
    <styling>
      <style xml:id="caption" tts:color="white" tts:fontFamily="proportionalSansSerif" tts:textAlign="center"/>
    </styling>
    <layout>
${heights.map((height) => `      <region xml:id="${height}" tts:origin="10% 10%" tts:extent="80% 80%" tts:displayAlign="${TTML_REGIONS[height]}"/>`).join("\n")}
    </layout>
  </head>
  <body${moved ? "" : ' region="bottom"'}>
    <div>
${cues.map((cue) => `      <p begin="${clock(cue.startSeconds)}" end="${clock(cue.endSeconds)}"${attributes(cue)}><span tts:backgroundColor="black">${cue.text.split("\n").map(xml).join("<br/>")}</span></p>`).join("\n")}
    </div>
  </body>
</tt>
`;
}

module.exports = { captionScc, captionTtml };
