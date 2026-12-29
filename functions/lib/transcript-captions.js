"use strict";

/**
 * The WebVTT text of a transcript, its version, and the approved caption files.
 *
 * Every Function that can publish or replace a public video loads this module through public-video-captions.js. Keep the
 * transcript queue, the name check and the providers out of it: a release updates each Function that reaches a changed
 * file (scripts/lib/functions-deploy-selection.mjs).
 */

const { createHash } = require("node:crypto");
const { SourceMediaValidationError } = require("./source-media-contract");
const { captionCues } = require("./video-caption-cues");
const { captionPlace } = require("./caption-edits");
const { captionScc, captionTtml } = require("./caption-broadcast-formats");

function timestamp(seconds, separator = ".") {
  const milliseconds = Math.round(seconds * 1000);
  return `${String(Math.floor(milliseconds / 3600000)).padStart(2, "0")}:${String(Math.floor(milliseconds / 60000) % 60).padStart(2, "0")}:${String(Math.floor(milliseconds / 1000) % 60).padStart(2, "0")}${separator}${String(milliseconds % 1000).padStart(3, "0")}`;
}

function transcriptSpeakerLabel(speakerNames, speaker) {
  return (
    speakerNames[speaker] || (speaker === "unknown" ? "Unknown speaker" : `Speaker ${Number(speaker.slice(4)) + 1}`)
  );
}

// The line and the side of a moved caption. The bottom center needs no settings, so a file without
// moved captions keeps its earlier version.
const VTT_LINES = { top: " line:10%", middle: " line:42%", bottom: "" };
const VTT_SIDES = { left: " position:10% align:start", center: "", right: " position:90% align:end" };
function vttSettings(cue) {
  const { height, side } = captionPlace(cue);
  return VTT_LINES[height] + VTT_SIDES[side];
}

function transcriptVtt(segments, speakerNames = {}, { draft = false } = {}) {
  const safeVtt = (value) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const cues = captionCues(segments, { draft });
  if (draft && !cues.length)
    throw new SourceMediaValidationError("The transcript has no timed text for a caption draft", 409);
  const header = draft ? "WEBVTT\n\nNOTE Draft captions. Review before publishing.\n\n" : "WEBVTT\n\n";
  return (
    header +
    cues
      .map((cue, index) => {
        const number = index + 1;
        const notes = cue.reviewNotes?.length ? `NOTE Review cue ${number}: ${cue.reviewNotes.join(", ")}.\n\n` : "";
        const label = safeVtt(transcriptSpeakerLabel(speakerNames, cue.speaker)).replace(/[\r\n]+/g, " ");
        const text = safeVtt(cue.text);
        // A sound has no speaker.
        const payload = cue.sound ? `<c.sound>${text}</c>` : `<v ${label}>${text}</v>`;
        return `${notes}${number}\n${timestamp(cue.startSeconds)} --> ${timestamp(cue.endSeconds)}${vttSettings(cue)}\n${payload}\n`;
      })
      .join("\n")
  );
}

// A caption version is the hash of the exact WebVTT file a reader or partner would receive.
const captionHash = (body) => createHash("sha256").update(body).digest("hex");
function captionVersion(segments, speakerNames = {}) {
  return captionHash(transcriptVtt(segments, speakerNames));
}

// Approved caption downloads. Each format is built from the approved WebVTT version only.
const APPROVED_CAPTION_FILES = {
  "vtt-approved": { extension: "vtt", contentType: "text/vtt; charset=utf-8" },
  "scc-approved": { extension: "scc", contentType: "text/plain; charset=us-ascii" },
  "ttml-approved": { extension: "ttml", contentType: "application/ttml+xml; charset=utf-8" },
};

// The only source of an approved caption file. Any change to the text, timing or speaker
// names gives a new version, so an earlier approval no longer matches.
function approvedCaptionFile(job, segments, format) {
  const speakerNames = job.speakerNames ?? {};
  const body = transcriptVtt(segments, speakerNames);
  const approved = job.captionApproval?.contentHash;
  if (typeof approved !== "string" || captionHash(body) !== approved) {
    throw new SourceMediaValidationError("Approve the current captions before you download them", 409);
  }
  if (format === "vtt-approved") return body;
  const cues = captionCues(segments);
  return format === "scc-approved"
    ? captionScc(cues)
    : captionTtml(cues, {
        label: (speaker) => transcriptSpeakerLabel(speakerNames, speaker),
        languageCode: job.languageCode,
      });
}

module.exports = {
  timestamp,
  transcriptSpeakerLabel,
  transcriptVtt,
  captionVersion,
  APPROVED_CAPTION_FILES,
  approvedCaptionFile,
};
