import { useLayoutEffect, useRef, useState } from "react";
import { stationCalendarDay } from "../../../packages/content-core/src/editorial-dates";
import {
  POST_CORRECTION_TEXT_MAX,
  POST_CORRECTIONS_MAX,
  postCorrectionsError,
  type PostCorrection,
} from "../../../packages/content-core/src/post-corrections";
import { ActionControl } from "./ui/ActionControl";
import { Button, Textarea, TextInput } from "./ui/Primitives";
import "./PostCorrectionsEditor.css";

/** Corrections (#360): what was wrong in a published story. Readers see them below the byline. */
export function PostCorrectionsEditor({
  value,
  onChange,
  disabled,
}: {
  value: unknown;
  onChange: (value: PostCorrection[]) => void;
  disabled: boolean;
}) {
  const corrections = postCorrectionsError(value) === null ? ((value as PostCorrection[] | undefined) ?? []) : [];
  const [notice, setNotice] = useState("");
  const group = useRef<HTMLFieldSetElement>(null);
  const addedFocus = useRef(false);
  const today = stationCalendarDay(new Date().toISOString()) ?? "";

  useLayoutEffect(() => {
    if (!addedFocus.current) return;
    addedFocus.current = false;
    group.current?.querySelector("textarea")?.focus();
  }, [corrections.length]);

  const change = (index: number, part: Partial<PostCorrection>) =>
    onChange(corrections.map((item, position) => (position === index ? { ...item, ...part } : item)));

  return (
    <fieldset ref={group} tabIndex={-1} className="record-field-group post-corrections-editor" disabled={disabled}>
      <legend className="sr-only">Corrections</legend>
      <p className="muted">
        Tell readers what was wrong and what is right. Each correction shows below the byline with its date. The
        original publication date stays. Save and publish to apply.
      </p>
      {corrections.length > 0 && (
        <ol>
          {corrections.map((item, index) => (
            <li key={index}>
              <label>
                Correction text
                <Textarea
                  autoGrow
                  rows={3}
                  maxLength={POST_CORRECTION_TEXT_MAX}
                  value={item.text}
                  onChange={(event) => change(index, { text: event.currentTarget.value })}
                />
              </label>
              <div className="post-corrections-editor__date">
                <label>
                  Correction date
                  <TextInput
                    type="date"
                    max={today}
                    value={item.date}
                    onChange={(event) => change(index, { date: event.currentTarget.value })}
                  />
                </label>
                <ActionControl
                  action="remove-item"
                  label="Remove"
                  accessibleName={`Remove correction ${index + 1}`}
                  disabled={disabled}
                  onClick={() => {
                    onChange(corrections.filter((_, position) => position !== index));
                    setNotice("Correction removed. Save and publish to apply.");
                    group.current?.focus();
                  }}
                />
              </div>
            </li>
          ))}
        </ol>
      )}
      <Button
        disabled={disabled || corrections.length >= POST_CORRECTIONS_MAX}
        onClick={() => {
          addedFocus.current = true;
          setNotice("");
          onChange([{ date: today, text: "" }, ...corrections]);
        }}
      >
        Add a correction
      </Button>
      <p role="status">{notice}</p>
    </fieldset>
  );
}
