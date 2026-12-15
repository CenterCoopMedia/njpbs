const FOCUSABLE_SELECTOR = 'a[href], button, input, select, textarea, summary, [contenteditable="true"], [tabindex]';

// :focus-visible intentionally still matches some pointer-focused controls, including native
// selects and text inputs. Track only the control reached by pointer-down so CSS can hide that
// duplicate ring; the next keyboard event removes the marker and restores the normal ring.
let lastInputWasPointer = false;

/** Hover-only surfaces (tooltips, hover cards) open on focus only when focus came from the keyboard.
 * A tap has no hover, and focus a widget moves after a tap or click (a menu closing, Next file)
 * is not a request for the hint (#1490). Before any input it counts as keyboard. */
export function focusCameFromKeyboard(): boolean {
  return !lastInputWasPointer;
}

export function installPointerFocusTracking(root: Document = document): () => void {
  let pointerFocused: HTMLElement | null = null;

  function clearPointerFocus() {
    pointerFocused?.removeAttribute("data-pointer-focus");
    pointerFocused = null;
  }

  function onKeyDown() {
    lastInputWasPointer = false;
    clearPointerFocus();
  }

  function onPointerDown(event: PointerEvent) {
    lastInputWasPointer = true;
    clearPointerFocus();
    const control = event
      .composedPath()
      .find((node): node is HTMLElement => node instanceof HTMLElement && node.matches(FOCUSABLE_SELECTOR));
    if (!control) return;
    pointerFocused = control;
    control.setAttribute("data-pointer-focus", "true");
  }

  function onFocusOut(event: FocusEvent) {
    if (event.composedPath().includes(pointerFocused as EventTarget)) clearPointerFocus();
  }

  root.addEventListener("pointerdown", onPointerDown, true);
  root.addEventListener("keydown", onKeyDown, true);
  root.addEventListener("focusout", onFocusOut, true);

  return () => {
    root.removeEventListener("pointerdown", onPointerDown, true);
    root.removeEventListener("keydown", onKeyDown, true);
    root.removeEventListener("focusout", onFocusOut, true);
    clearPointerFocus();
    lastInputWasPointer = false;
  };
}
