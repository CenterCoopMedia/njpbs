import { useEffect, useRef, useState } from "react";

// Text a control is showing that its field's value does not hold (#850): a half-typed date that
// converts to no instant, a tag or credit name typed but not added yet. The control reports it so
// the record form can keep it beside the record. The workspace draft then carries it through a
// surface switch, and the control comes back from it rather than from blank.
//
// `shown` is what the control shows when nothing is unfinished. The draft re-seeds whenever
// `shown` moves (an undo, a reload, the record catching up to an edit made here), because the
// stored value moving is the one event that settles what the control should display.
//
// The report runs from an effect so a re-seed or an unmount withdraws it with the text it
// belonged to. A whole form unmounting has already handed its record to the workspace, so the
// withdrawal reaches nothing then; a field hidden inside a form that stays open stops holding
// the form unsaved for text nobody can see.
export function useFieldDraft(
  shown: string,
  kept: string | undefined,
  onKeptChange: ((text: string | null) => void) | undefined,
) {
  const [draft, setDraft] = useState(kept ?? shown);
  const [seededFrom, setSeededFrom] = useState(shown);
  if (shown !== seededFrom) {
    setSeededFrom(shown);
    setDraft(shown);
  }
  const unfinished = draft === shown ? null : draft;
  // Hosts pass an inline closure; depending on it would re-report on every form render.
  const report = useRef(onKeptChange);
  useEffect(() => {
    report.current = onKeptChange;
  });
  useEffect(() => {
    if (unfinished === null) return;
    report.current?.(unfinished);
    return () => report.current?.(null);
  }, [unfinished]);
  return [draft, setDraft] as const;
}
