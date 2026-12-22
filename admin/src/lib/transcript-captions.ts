import { parseTranscriptPosition } from "./transcript-workspace";
import { videoTime, type CaptionEdit, type CaptionPosition, type TranscriptCaption } from "./video-production";

export const DEFAULT_CAPTION_POSITION: CaptionPosition = "bottom-center";
export const CAPTION_HEIGHTS = [
  ["bottom", "Bottom"],
  ["middle", "Middle"],
  ["top", "Top"],
] as const;
export const CAPTION_SIDES = [
  ["center", "Center"],
  ["left", "Left"],
  ["right", "Right"],
] as const;

export type CaptionDraft = { start: string; end: string; position: CaptionPosition; sound: boolean };

export function captionKey({ index, cue }: { index: number; cue: number }): string {
  return `${index}:${cue}`;
}

export function captionDraft(caption: TranscriptCaption): CaptionDraft {
  return {
    start: videoTime(caption.startSeconds),
    end: videoTime(caption.endSeconds),
    position: caption.position ?? DEFAULT_CAPTION_POSITION,
    sound: caption.sound === true,
  };
}

/** The caption as the transcript gives it. */
export function unchangedCaptionDraft(caption: TranscriptCaption): CaptionDraft {
  return {
    start: videoTime(caption.transcriptStartSeconds),
    end: videoTime(caption.transcriptEndSeconds),
    position: DEFAULT_CAPTION_POSITION,
    sound: false,
  };
}

export function sameCaptionDraft(first: CaptionDraft, second: CaptionDraft): boolean {
  return (
    first.start === second.start &&
    first.end === second.end &&
    first.position === second.position &&
    first.sound === second.sound
  );
}

const milliseconds = (value: string) => {
  const seconds = parseTranscriptPosition(value);
  return seconds === null ? null : Math.round(seconds * 1000);
};

export function captionDraftError(draft: CaptionDraft, durationSeconds: number | undefined): string {
  const start = milliseconds(draft.start);
  const end = milliseconds(draft.end);
  if (start === null || end === null) return "Enter times as seconds, m:ss or h:mm:ss, such as 1:05.250.";
  if (end <= start) return "The caption must end after it starts.";
  if (durationSeconds !== undefined && end > Math.ceil(durationSeconds * 1000))
    return `The caption must end before the video ends, at ${videoTime(durationSeconds)}.`;
  return "";
}

/** The whole wanted state of a caption. The server drops what is equal to the transcript. */
export function captionEdit(caption: TranscriptCaption, draft: CaptionDraft): CaptionEdit {
  return {
    index: caption.index,
    cue: caption.cue,
    startMs: milliseconds(draft.start) ?? 0,
    endMs: milliseconds(draft.end) ?? 0,
    position: draft.position,
    sound: draft.sound,
  };
}

export function captionPlaceLabel(position: CaptionPosition): string {
  const [height, side] = position.split("-");
  return side === "center" ? height : `${height} ${side}`;
}

/** A time to read, such as 0:48.5. */
function shortTime(seconds: number): string {
  return videoTime(seconds)
    .replace(/^00:/, "")
    .replace(/^0(?=\d)/, "")
    .replace(/\.?0+$/, "");
}

/** What an editor changed in a saved caption, or an empty string. */
export function captionChangeSummary(caption: TranscriptCaption): string {
  const changes = [
    caption.position ? captionPlaceLabel(caption.position) : "",
    caption.startSeconds !== caption.transcriptStartSeconds || caption.endSeconds !== caption.transcriptEndSeconds
      ? `${shortTime(caption.startSeconds)} to ${shortTime(caption.endSeconds)}`
      : "",
    caption.sound ? "sound" : "",
  ].filter(Boolean);
  return changes.length ? `Caption ${caption.number}: ${changes.join(", ")}` : "";
}
