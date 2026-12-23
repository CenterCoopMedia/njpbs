// A button must not lose keyboard focus because it was pressed (WCAG 2.4.3, #1947). Many buttons
// are disabled while their request runs, and some are replaced by a loading line and then drawn
// again. The browser drops the focus in both cases, and a screen reader goes silent. One listener
// for all of Boardwalk gives the focus back when the control returns.
//
// It acts only while nothing has the focus, and two frames late, so a screen that places the
// focus itself always wins. It does not guess a new target: when a press opens a form or a
// confirm step, that screen must say where the focus goes.
import { focusCameFromKeyboard } from "./input-modality";

/** A replacement for the control can only be this many levels up. Farther away, a button with the
 * same name belongs to something else. */
const NEAR = 3;

const nameOf = (control: Element) => (control.getAttribute("aria-label") ?? control.textContent ?? "").trim();
const isDisabled = (control: Element) => control.matches(":disabled");

export function installKeepFocus(root: Document = document): () => void {
  let control: HTMLElement | null = null;
  let name = "";
  let near: HTMLElement[] = [];
  let watching = false;
  let frame = 0;

  const nothingHasFocus = () => !root.activeElement || root.activeElement === root.body;

  function forget() {
    watching = false;
    observer.disconnect();
    cancelAnimationFrame(frame);
  }

  function findControl(): HTMLElement | null {
    if (!control) return null;
    if (control.isConnected) {
      if (!isDisabled(control)) return control;
      // A control that stays disabled can have a wrapper that takes the focus and says why.
      return near[0]?.isConnected && near[0].tabIndex >= 0 ? near[0] : null;
    }
    const place = near.find((node) => node.isConnected);
    if (!place || !name) return null;
    return (
      [...place.querySelectorAll<HTMLElement>(control.localName)].find(
        (node) => nameOf(node) === name && !isDisabled(node),
      ) ?? null
    );
  }

  function check() {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        if (!watching) return;
        if (!nothingHasFocus()) return forget();
        const target = findControl();
        if (!target) return;
        forget();
        target.focus({ preventScroll: true });
      });
    });
  }

  const observer = new MutationObserver(check);

  function onFocusIn(event: FocusEvent) {
    forget();
    control = event.target instanceof HTMLElement ? event.target : null;
    name = control ? nameOf(control) : "";
    near = [];
    for (let node = control?.parentElement; node && node !== root.body && near.length < NEAR; node = node.parentElement)
      near.push(node);
  }

  function onFocusOut(event: FocusEvent) {
    // After a tap, a returned focus could open the keyboard of the phone.
    if (event.relatedTarget || event.target !== control || !control || !focusCameFromKeyboard()) return;
    const lost = control;
    const wasDisabled = isDisabled(lost);
    // The browser reports a removal before it happens, so the reason is known one step later.
    queueMicrotask(() => {
      if (control !== lost || !nothingHasFocus() || (lost.isConnected && !wasDisabled)) return;
      watching = true;
      observer.observe(root.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["disabled", "tabindex"],
      });
      check();
    });
  }

  root.addEventListener("focusin", onFocusIn);
  root.addEventListener("focusout", onFocusOut);
  root.addEventListener("pointerdown", forget, true);
  return () => {
    forget();
    root.removeEventListener("focusin", onFocusIn);
    root.removeEventListener("focusout", onFocusOut);
    root.removeEventListener("pointerdown", forget, true);
  };
}
