import { useId } from "react";
import {
  CAPTION_HEIGHTS,
  CAPTION_SIDES,
  captionDraftError,
  sameCaptionDraft,
  unchangedCaptionDraft,
  type CaptionDraft,
} from "../lib/transcript-captions";
import type { CaptionPosition, TranscriptCaption } from "../lib/video-production";
import { Button, Select, TextInput } from "./ui/Primitives";

/** The time, place and sound mark of one caption. */
export function TranscriptCaptionFields({
  caption,
  draft,
  durationSeconds,
  disabled,
  onChange,
  onSeek,
}: {
  caption: TranscriptCaption;
  draft: CaptionDraft;
  durationSeconds?: number;
  disabled: boolean;
  onChange: (draft: CaptionDraft) => void;
  onSeek: (seconds: number) => void;
}) {
  const errorId = useId();
  const error = captionDraftError(draft, durationSeconds);
  const unchanged = unchangedCaptionDraft(caption);
  const [height, side] = draft.position.split("-");
  const time = (field: "start" | "end", label: string) => (
    <label>
      {label}
      <TextInput
        value={draft[field]}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        onChange={(event) => onChange({ ...draft, [field]: event.target.value })}
      />
    </label>
  );
  return (
    <fieldset className="transcript-caption-fields" disabled={disabled}>
      <legend>Caption {caption.number}</legend>
      <p className="transcript-caption-text">{caption.text}</p>
      <div className="transcript-caption-grid">
        {time("start", "Start")}
        {time("end", "End")}
        <label>
          Vertical position
          <Select
            value={height}
            onChange={(event) => onChange({ ...draft, position: `${event.target.value}-${side}` as CaptionPosition })}
          >
            {CAPTION_HEIGHTS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
        </label>
        <label>
          Horizontal position
          <Select
            value={side}
            onChange={(event) => onChange({ ...draft, position: `${height}-${event.target.value}` as CaptionPosition })}
          >
            {CAPTION_SIDES.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
        </label>
      </div>
      {error ? (
        <p id={errorId} className="transcript-caption-error" role="alert">
          {error}
        </p>
      ) : null}
      <label className="transcript-review-check">
        <input
          type="checkbox"
          checked={draft.sound}
          onChange={(event) => onChange({ ...draft, sound: event.target.checked })}
        />
        This caption describes a sound
      </label>
      <div className="video-production-buttons">
        <Button variant="ghost" onClick={() => onSeek(caption.startSeconds)}>
          Go to caption {caption.number}
        </Button>
        <Button
          variant="ghost"
          disabled={sameCaptionDraft(draft, unchanged)}
          onClick={() => onChange(unchanged)}
          aria-label={`Reset caption ${caption.number}`}
        >
          Reset
        </Button>
      </div>
    </fieldset>
  );
}
