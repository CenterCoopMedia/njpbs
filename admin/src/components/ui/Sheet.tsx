// Bottom sheet (#1490 "Sheets" layout, phone and narrow iPad widths). A layer that slides up over
// its column with three snap heights and a drag handle; a sheet can open another above it.
// Accessibility: role=dialog with a visible title; focus moves to the title on open (unless it is
// already inside) and returns to the opener on close; Escape closes the top sheet only; the handle
// resizes by pointer drag or arrow keys (Home = peek, End = full); motion is off under
// prefers-reduced-motion.
// Content stays mounted while closed, so unsaved edits survive closing and reopening.
import { useEffect, useId, useRef, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { Button } from "./Primitives";
import "./Sheet.css";

export type SheetSnap = "peek" | "half" | "full";
const SNAPS: readonly SheetSnap[] = ["peek", "half", "full"];
const SNAP_LABEL: Record<SheetSnap, string> = { peek: "small", half: "half height", full: "full height" };

export interface SheetProps {
  open: boolean;
  title: string;
  snap: SheetSnap;
  onSnapChange: (snap: SheetSnap) => void;
  onClose: () => void;
  /** 0 for a first sheet, 1 for a sheet opened from it. */
  level?: number;
  footer?: ReactNode;
  children: ReactNode;
  /**
   * Render the children in place, with no sheet chrome. The element tree around the children
   * stays the same either way, so switching widths never remounts them or loses unsaved edits.
   */
  inline?: boolean;
  /** Names the sheet in `data-sheet`, at every width, so a caller can tell which sheet holds focus. */
  name?: string;
  /** False when the opening action keeps focus where it is, such as a keyboard step on a timeline. */
  focusOnOpen?: boolean;
  /** False when the caller closes its sheet stack on Escape itself, top sheet first. */
  escapeCloses?: boolean;
}

export function Sheet({
  open,
  title,
  snap,
  onSnapChange,
  onClose,
  level = 0,
  footer,
  children,
  inline = false,
  name,
  focusOnOpen = true,
  escapeCloses = true,
}: SheetProps) {
  const titleId = useId();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const root = useRef<HTMLElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const drag = useRef<{ y: number; snap: SheetSnap } | null>(null);
  const focusOnOpenRef = useRef(focusOnOpen);
  focusOnOpenRef.current = focusOnOpen;

  useEffect(() => {
    if (inline) return;
    if (open) {
      // A sheet that opens around the focused control, when the width narrows, leaves focus there.
      if (root.current?.contains(document.activeElement)) return;
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      // A control in the sheet that took focus first, such as a clip field, keeps it.
      if (focusOnOpenRef.current) {
        requestAnimationFrame(() => root.current?.contains(document.activeElement) || titleRef.current?.focus());
      }
    } else if (opener.current) {
      const target = opener.current;
      opener.current = null;
      // Focus goes back to the opener only if it was in the sheet or was lost when the sheet hid;
      // an action that closed the sheet to focus something else, such as a transcript field, keeps
      // that focus.
      requestAnimationFrame(() => {
        const active = document.activeElement;
        const lost = !active || active === document.body || Boolean(root.current?.contains(active));
        if (lost && target.isConnected) target.focus();
      });
    }
  }, [open, inline]);

  function step(direction: 1 | -1) {
    const index = SNAPS.indexOf(snap) + direction;
    if (index >= 0 && index < SNAPS.length) onSnapChange(SNAPS[index]);
  }
  function onHandleKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    const actions: Record<string, () => void> = {
      ArrowUp: () => step(1),
      ArrowDown: () => step(-1),
      Home: () => onSnapChange("peek"),
      End: () => onSnapChange("full"),
    };
    const action = actions[event.key];
    if (!action) return;
    event.preventDefault();
    action();
  }
  function onPointerDown(event: PointerEvent<HTMLButtonElement>) {
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { y: event.clientY, snap };
  }
  function onPointerUp(event: PointerEvent<HTMLButtonElement>) {
    const start = drag.current;
    drag.current = null;
    if (!start) return;
    const moved = start.y - event.clientY;
    if (Math.abs(moved) < 24) return;
    const index = SNAPS.indexOf(start.snap) + (moved > 0 ? 1 : -1) * (Math.abs(moved) > window.innerHeight / 3 ? 2 : 1);
    if (index < 0) onClose();
    else onSnapChange(SNAPS[Math.min(SNAPS.length - 1, index)]);
  }

  return (
    <section
      ref={root}
      data-sheet={name}
      aria-labelledby={inline ? undefined : titleId}
      aria-modal={inline ? undefined : "false"}
      className={inline ? "ui-sheet-inline" : "ui-sheet"}
      data-level={inline ? undefined : level}
      data-snap={inline ? undefined : snap}
      hidden={!inline && !open}
      onKeyDown={(event) => {
        if (inline || !escapeCloses || event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      role={inline ? undefined : "dialog"}
    >
      {inline ? null : (
        <div className="ui-sheet-head">
          <button
            type="button"
            className="ui-sheet-handle"
            aria-label={`Resize ${title} sheet, now ${SNAP_LABEL[snap]}. Up and down arrows change the height.`}
            onKeyDown={onHandleKeyDown}
            onPointerDown={onPointerDown}
            onPointerUp={onPointerUp}
            onPointerCancel={() => (drag.current = null)}
          >
            <span aria-hidden="true" />
          </button>
          <h2 className="ui-sheet-title" id={titleId} ref={titleRef} tabIndex={-1}>
            {title}
          </h2>
          <Button variant="ghost" aria-label={`Close ${title}`} onClick={onClose}>
            Close
          </Button>
        </div>
      )}
      <div className={inline ? "ui-sheet-inline-body" : "ui-sheet-body"}>{children}</div>
      {!inline && footer ? <div className="ui-sheet-footer">{footer}</div> : null}
    </section>
  );
}
