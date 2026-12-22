"use strict";

const { SourceMediaValidationError } = require("./source-media-contract");

// A caption sits at the bottom center unless an editor moves it. The other places are the ones that
// WebVTT, line 21 captions and Timed Text can all show.
const HEIGHTS = ["top", "middle", "bottom"];
const SIDES = ["left", "center", "right"];
const DEFAULT_POSITION = "bottom-center";
const CAPTION_POSITIONS = HEIGHTS.flatMap((height) => SIDES.map((side) => `${height}-${side}`));

const validTime = (value) => Number.isSafeInteger(value) && value >= 0;

/** Each patch holds the whole wanted state of one caption, so an empty one puts it back. */
function parseCaptionEdits(captions, limit) {
  const seen = new Set();
  if (!Array.isArray(captions) || !captions.length || captions.length > limit) {
    throw new SourceMediaValidationError("Caption edit is invalid");
  }
  return captions.map((patch) => {
    const key = `${patch?.index}:${patch?.cue}`;
    if (
      !patch ||
      typeof patch !== "object" ||
      Array.isArray(patch) ||
      Object.keys(patch).some((name) => !["index", "cue", "startMs", "endMs", "position", "sound"].includes(name)) ||
      !validTime(patch.index) ||
      !validTime(patch.cue) ||
      seen.has(key) ||
      (patch.startMs === undefined) !== (patch.endMs === undefined) ||
      (patch.startMs !== undefined && (!validTime(patch.startMs) || !validTime(patch.endMs))) ||
      (patch.position !== undefined && !CAPTION_POSITIONS.includes(patch.position)) ||
      (patch.sound !== undefined && typeof patch.sound !== "boolean")
    ) {
      throw new SourceMediaValidationError("Caption edit is invalid");
    }
    seen.add(key);
    if (patch.startMs !== undefined && patch.endMs <= patch.startMs) {
      throw new SourceMediaValidationError("A caption must end after it starts");
    }
    return { ...patch };
  });
}

/**
 * Returns the passage with the patches for it. `cues` are its captions as the transcript gives them.
 * An edit keeps the words of its caption: when the words are split another way, it no longer applies.
 */
function withCaptionEdits(segment, cues, patches, durationSeconds) {
  const edits = new Map(currentEdits(segment, cues).map((edit) => [edit.cue, edit]));
  for (const { index: _index, cue: number, startMs, endMs, position, sound } of patches) {
    const cue = cues[number];
    if (!cue) throw new SourceMediaValidationError("Captions changed. Reload the transcript before saving", 409);
    if (Number.isFinite(durationSeconds) && endMs > Math.ceil(durationSeconds * 1000)) {
      throw new SourceMediaValidationError("A caption must end before the video ends");
    }
    const retimed =
      startMs !== undefined &&
      (startMs !== Math.round(cue.startSeconds * 1000) || endMs !== Math.round(cue.endSeconds * 1000));
    const edit = {
      ...(retimed ? { startMs, endMs } : {}),
      ...(position !== undefined && position !== DEFAULT_POSITION ? { position } : {}),
      ...(sound ? { sound: true } : {}),
    };
    if (Object.keys(edit).length) edits.set(number, { cue: number, text: cue.text, ...edit });
    else edits.delete(number);
  }
  return replaceEdits(
    segment,
    [...edits.values()].sort((first, second) => first.cue - second.cue),
  );
}

function replaceEdits(segment, edits) {
  const { captionEdits: _captionEdits, ...rest } = segment;
  return edits.length ? { ...rest, captionEdits: edits } : rest;
}

const currentEdits = (segment, cues) =>
  (segment.captionEdits ?? []).filter((edit) => cues[edit.cue]?.text === edit.text);

// Captions for sounds are written in brackets, or between music notes.
const soundText = (text) => (/^[[(♪]/u.test(text) ? text : `[${text}]`);

function editedCue(cue, edit) {
  if (!edit) return cue;
  return {
    ...cue,
    ...(edit.startMs === undefined ? {} : { startSeconds: edit.startMs / 1000, endSeconds: edit.endMs / 1000 }),
    ...(edit.position ? { position: edit.position } : {}),
    ...(edit.sound ? { sound: true, text: soundText(cue.text) } : {}),
  };
}

/** The captions of one passage with its edits. */
function editedCues(segment, cues) {
  const edits = new Map(currentEdits(segment, cues).map((edit) => [edit.cue, edit]));
  return cues.map((cue, number) => editedCue(cue, edits.get(number)));
}

function captionPlace(cue) {
  const [height, side] = (cue.position ?? DEFAULT_POSITION).split("-");
  return { height, side };
}

module.exports = {
  CAPTION_POSITIONS,
  DEFAULT_POSITION,
  captionPlace,
  currentEdits,
  editedCues,
  parseCaptionEdits,
  replaceEdits,
  withCaptionEdits,
};
