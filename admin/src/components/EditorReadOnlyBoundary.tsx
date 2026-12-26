import { createContext, useContext, useLayoutEffect, useRef, type ComponentPropsWithoutRef } from "react";

/** True inside a read-only boundary. Surfaces the boundary cannot mark, such as rich text, read it. */
export const EditorReadOnly = createContext(false);

const TEXT_FIELDS = [
  "text",
  "search",
  "url",
  "email",
  "tel",
  "number",
  "date",
  "time",
  "datetime-local",
  "month",
  "week",
]
  .map((type) => `input[type="${type}"]`)
  .concat("input:not([type])", "textarea")
  .join(", ");
const CONTROLS =
  'button, input, select, textarea, [role="button"], [role="checkbox"], [role="radio"], [role="switch"], ' +
  '[role="menuitem"], [role="option"], [role="slider"], [role="tab"], [draggable="true"]';
const MARK = "data-readonly-set";
// A control that only reads (retrying a failed load, or the search in a preview) opts out of the lock.
const ALLOWED = "[data-readonly-allowed]";
const PASS_KEYS = new Set(["Tab", "Escape", "Shift", "Control", "Alt", "Meta"]);
const POINTER = new Set(["click", "auxclick", "dblclick", "pointerdown", "mousedown"]);
const GUARDED = [
  "beforeinput",
  "input",
  "change",
  "paste",
  "cut",
  "drop",
  "dragstart",
  "submit",
  "keydown",
  ...POINTER,
];

function lock(root: Element) {
  for (const control of root.querySelectorAll(CONTROLS)) {
    if (control.hasAttribute(MARK) || control.closest(ALLOWED)) continue;
    const attribute = control.matches(TEXT_FIELDS) ? "readonly" : "aria-disabled";
    if (control.hasAttribute(attribute) && control.getAttribute(attribute) !== "false") continue;
    control.setAttribute(attribute, attribute === "readonly" ? "" : "true");
    control.setAttribute(MARK, attribute);
  }
}

function unlock(root: Element) {
  for (const control of root.querySelectorAll(`[${MARK}]`)) {
    control.removeAttribute(control.getAttribute(MARK)!);
    control.removeAttribute(MARK);
  }
}

// Every edit event, and every click or key on a control, stops at the boundary, so a
// control rendered without its own read-only handling still cannot act. Text fields
// keep caret movement, selection and copying; other controls keep focus.
function guard(event: Event) {
  const target = event.target;
  if (!(target instanceof Element) || target.closest(ALLOWED)) return;
  const text = target.closest(TEXT_FIELDS);
  const control = target.closest(CONTROLS);
  const interaction = event.type === "keydown" || POINTER.has(event.type);
  // Clicks and keys on content that is not a control (selecting a block to see its
  // details, for instance) reach their handlers, as they did under a disabled fieldset.
  if (interaction && !control) return;
  if (event.type === "keydown") {
    const key = (event as KeyboardEvent).key;
    if (PASS_KEYS.has(key)) return;
    event.stopPropagation();
    if (!text || key === "Enter") event.preventDefault();
    return;
  }
  // No handler of the control runs. Native focus and text selection still do, but a
  // non-text control's own default action (toggle, open, submit) is refused.
  event.stopPropagation();
  if (!POINTER.has(event.type) || (control && !text)) event.preventDefault();
}

// Read-only content stays in the accessibility tree and in keyboard order:
// text fields become `readonly`, other controls `aria-disabled`, and the guard
// refuses changes. Nested boundaries share the outermost lock.
export function EditorReadOnlyBoundary({ readOnly, className, ...props }: EditorReadOnlyBoundaryProps) {
  const outer = useContext(EditorReadOnly);
  const boundary = useRef<HTMLFieldSetElement>(null);
  useLayoutEffect(() => {
    const root = boundary.current;
    if (!root || !readOnly) return;
    lock(root);
    const observer = new MutationObserver(() => lock(root));
    observer.observe(root, { childList: true, subtree: true });
    for (const type of GUARDED) root.addEventListener(type, guard, true);
    return () => {
      observer.disconnect();
      for (const type of GUARDED) root.removeEventListener(type, guard, true);
      unlock(root);
      const enclosing = root.parentElement?.closest(".editor-readonly-boundary[data-readonly]");
      if (enclosing) lock(enclosing);
    };
  }, [readOnly]);
  return (
    <EditorReadOnly.Provider value={outer || readOnly}>
      <fieldset
        {...props}
        ref={boundary}
        data-readonly={readOnly || undefined}
        className={className ? `editor-readonly-boundary ${className}` : "editor-readonly-boundary"}
      />
    </EditorReadOnly.Provider>
  );
}

type EditorReadOnlyBoundaryProps = Omit<ComponentPropsWithoutRef<"fieldset">, "disabled"> & { readOnly: boolean };
