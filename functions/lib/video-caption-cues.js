"use strict";

const { alignedWords } = require("./video-transcript-nle");
const { SourceMediaValidationError } = require("./source-media-contract");
const { currentEdits, editedCues, replaceEdits, withCaptionEdits } = require("./caption-edits");

const LINE_LENGTH = 42;
const MAX_DURATION_MS = 7000;
const PAUSE_MS = 1000;
const LOW_WORD_CONFIDENCE = 0.75;
const normalize = (text) => text.trim().replace(/\s+/g, " ");

// Wrap on word boundaries. Keep an unusually long name or URL intact on its own line.
function captionLines(words) {
  const text = words.join(" ");
  if (words.length === 1 || text.length <= LINE_LENGTH) return text;
  let split = -1;
  let bestScore = Infinity;
  for (let index = 1; index < words.length; index++) {
    const first = words.slice(0, index).join(" ");
    const second = words.slice(index).join(" ");
    if (first.length > LINE_LENGTH || second.length > LINE_LENGTH) continue;
    const score = Math.abs(first.length - second.length) - (/[,;:.!?]["')]*$/.test(first) ? 8 : 0);
    if (score < bestScore) {
      split = index;
      bestScore = score;
    }
  }
  return split === -1 ? null : words.slice(0, split).join(" ") + "\n" + words.slice(split).join(" ");
}

// Text edits and older providers may have no matching word alignment. Estimate only
// the caption times within that saved passage; never change its text or stored timing.
function estimatedWords(text, startMs, endMs, confidence = undefined) {
  const tokens = normalize(text).split(" ");
  const total = tokens.reduce((sum, token) => sum + token.length + 1, 0);
  let used = 0;
  return tokens.map((token) => {
    const start = startMs + Math.round(((endMs - startMs) * used) / total);
    used += token.length + 1;
    return { text: token, startMs: start, endMs: startMs + Math.round(((endMs - startMs) * used) / total), confidence };
  });
}

// A speech model often gives a short word, such as "a", a place but no length, or the start of the word after it.
const SHORT_WORD_MS = 80;
// More words than this at one place mean that the model did not find the text in the audio.
const MAX_WORDS_AT_ONE_PLACE = 3;

/** Words with their own start and length keep their times. Only words that share a start divide the time there. */
function placedWords(words, startMs, endMs) {
  const places = [];
  for (const word of words) {
    const place = places.at(-1);
    // A word that starts where the passage ends gets the last moment, or a part of the word that fills it.
    const last = word.startMs >= endMs;
    if (place && (last ? place.endMs >= endMs : word.startMs <= place.startMs)) {
      place.words.push(word);
      place.endMs = Math.max(place.endMs, word.endMs);
    } else {
      const start = last ? Math.max(place?.endMs ?? startMs, endMs - SHORT_WORD_MS) : word.startMs;
      places.push({ startMs: start, endMs: word.endMs, words: [word] });
    }
  }
  if (places.some((place) => place.words.length > MAX_WORDS_AT_ONE_PLACE)) return null;
  return places.flatMap((place, index) => {
    const [first] = place.words;
    if (place.words.length === 1 && first.endMs > first.startMs) return place.words;
    const hasLength = place.endMs > place.startMs;
    const end = hasLength ? place.endMs : Math.min(places[index + 1]?.startMs ?? endMs, place.startMs + SHORT_WORD_MS);
    return estimatedWords(place.words.map((word) => word.text).join(" "), place.startMs, end).map((word, at) => ({
      ...word,
      confidence: place.words[at].confidence,
    }));
  });
}

function captionWords(segment, startMs, endMs) {
  if (alignedWords(segment)) {
    const words = placedWords(
      segment.words.flatMap((word) =>
        estimatedWords(
          word.text,
          Math.max(startMs, Math.round(word.startSeconds * 1000)),
          Math.min(endMs, Math.round(word.endSeconds * 1000)),
          word.confidence,
        ),
      ),
      startMs,
      endMs,
    );
    // Identical/rounded word starts cannot support separate non-overlapping cues.
    if (
      words?.every(
        (word, index) => word.endMs > word.startMs && (index === 0 || word.startMs > words[index - 1].startMs),
      )
    ) {
      return { words, estimatedTiming: false };
    }
  }
  return { words: estimatedWords(segment.text, startMs, endMs), estimatedTiming: true };
}

function passageCues(segment, draft) {
  if (
    typeof segment.text !== "string" ||
    !Number.isFinite(segment.startSeconds) ||
    !Number.isFinite(segment.endSeconds) ||
    segment.startSeconds < 0 ||
    segment.endSeconds < segment.startSeconds
  ) {
    throw new SourceMediaValidationError("Transcript has invalid caption timing", 409);
  }
  if (!normalize(segment.text) || segment.endSeconds === segment.startSeconds) return [];
  let startMs = Math.round(segment.startSeconds * 1000);
  let endMs = Math.round(segment.endSeconds * 1000);
  // Round outward only when a positive passage collapses at caption precision.
  if (endMs === startMs) {
    startMs = Math.floor(segment.startSeconds * 1000);
    endMs = Math.ceil(segment.endSeconds * 1000);
  }
  const { words, estimatedTiming } = captionWords(segment, startMs, endMs);
  const reviewNotes = draft
    ? [
        ...(segment.speakerUncertain || segment.speaker === "unknown" ? ["speaker uncertain"] : []),
        ...(segment.overlappingSpeech ? ["overlapping speech"] : []),
        ...(estimatedTiming ? ["estimated timing"] : []),
      ]
    : [];
  const cues = [];
  let first = 0;
  while (first < words.length) {
    let last = first;
    let text = words[first].text;
    while (last + 1 < words.length) {
      if (/[.!?]["')]*$/.test(words[last].text) && words[last].endMs - words[first].startMs >= 1000) break;
      const next = words[last + 1];
      if (next.startMs - words[last].endMs >= PAUSE_MS || next.endMs - words[first].startMs > MAX_DURATION_MS) break;
      const wrapped = captionLines(words.slice(first, last + 2).map((word) => word.text));
      if (wrapped === null) break;
      text = wrapped;
      last++;
    }
    const cueEnd = Math.min(
      endMs,
      words[last].endMs,
      words[first].startMs + MAX_DURATION_MS,
      words[last + 1]?.startMs ?? endMs,
    );
    // Tiny provider passages can have more cues than milliseconds. Share the
    // collapsed interval rather than lose words or prevent saving the transcript.
    const cueStart = Math.min(words[first].startMs, endMs - 1);
    const uncertainWords = draft && words.slice(first, last + 1).some((word) => word.confidence < LOW_WORD_CONFIDENCE);
    cues.push({
      speaker: segment.speaker,
      startSeconds: cueStart / 1000,
      endSeconds: Math.max(cueStart + 1, cueEnd) / 1000,
      text,
      ...(draft ? { reviewNotes: uncertainWords ? [...reviewNotes, "low-confidence wording"] : reviewNotes } : {}),
    });
    first = last + 1;
  }
  return cues;
}

// Overlapping speaker passages, and captions that an editor retimed, must still serialize in
// chronological order.
const inOrder = (cues) => cues.sort((first, second) => first.startSeconds - second.startSeconds);

function captionCues(segments, { draft = false } = {}) {
  // A clip gives the captions of a changed passage in its own time.
  return inOrder(
    segments.flatMap((segment) => segment.clipCaptions ?? editedCues(segment, passageCues(segment, draft))),
  );
}

/** Every caption with its number in the files, the passage it comes from, and the time that the transcript gives it. */
function numberedCaptions(segments) {
  const captions = segments.flatMap((segment, index) => {
    const cues = passageCues(segment, false);
    return editedCues(segment, cues).map((shown, cue) => ({
      index,
      cue,
      text: shown.text,
      startSeconds: shown.startSeconds,
      endSeconds: shown.endSeconds,
      ...(shown.position ? { position: shown.position } : {}),
      ...(shown.sound ? { sound: true } : {}),
      transcriptStartSeconds: cues[cue].startSeconds,
      transcriptEndSeconds: cues[cue].endSeconds,
    }));
  });
  return inOrder(captions).map((caption, position) => ({ ...caption, number: position + 1 }));
}

/** Changes the captions of the passages that the patches name. */
function editCaptions(segments, patches, durationSeconds) {
  const byPassage = new Map();
  for (const patch of patches) {
    if (patch.index >= segments.length) throw new SourceMediaValidationError("Transcript segment index is invalid");
    byPassage.set(patch.index, [...(byPassage.get(patch.index) ?? []), patch]);
  }
  return segments.map((segment, index) =>
    byPassage.has(index)
      ? withCaptionEdits(segment, passageCues(segment, false), byPassage.get(index), durationSeconds)
      : segment,
  );
}

/** Drops caption edits whose caption has other words now, as after new word timing. */
function keepCurrentCaptionEdits(segment) {
  return segment.captionEdits ? replaceEdits(segment, currentEdits(segment, passageCues(segment, false))) : segment;
}

module.exports = { captionCues, editCaptions, keepCurrentCaptionEdits, numberedCaptions };
