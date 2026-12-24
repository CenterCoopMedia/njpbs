// Moves the keyboard focus after the reply of a request (#2143).
//
// React renders a click before the next frame, but not a reply: the frame can come first. The
// place that must get the focus is then not ready. It is not on the page yet, it is still disabled,
// or a modal window that is about to close still refuses the focus for everything behind it. One
// request for the focus in the next frame is then lost, and the focus ends at the top of the page.
//
// So the move is tried in the next frame, and again after each change of the page until the focus
// has moved. It is also tried again if the render that follows takes the focus away. The first
// press or key of the person ends it: from then on the focus is theirs.
//
// After a click, or in an effect, the page is ready in the next frame and needs no help from here.
import { focusIsLost } from "./focus-lost";

const ENDS = ["pointerdown", "keydown", "click"] as const;
let stopCurrent = () => {};

/**
 * `place` returns the element for the focus, or nothing while it is not on the page. A new call replaces the last.
 * A grid that chooses its own card moves the focus itself and returns nothing; the move then shows in the focus.
 */
export function focusAfterReply(place: () => HTMLElement | null | undefined | void): void {
  stopCurrent();
  let moved = false;
  let frame = 0;
  const attempt = () => {
    if (moved && !focusIsLost()) return;
    const before = document.activeElement;
    const target = place();
    target?.focus();
    moved = (target ? document.activeElement === target : document.activeElement !== before) && !focusIsLost();
  };
  const schedule = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(attempt);
  };
  const observer = new MutationObserver(schedule);
  const stop = () => {
    cancelAnimationFrame(frame);
    observer.disconnect();
    for (const name of ENDS) document.removeEventListener(name, stop, true);
  };
  stopCurrent = stop;
  for (const name of ENDS) document.addEventListener(name, stop, true);
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["disabled", "hidden", "inert", "open", "tabindex"],
  });
  schedule();
}
