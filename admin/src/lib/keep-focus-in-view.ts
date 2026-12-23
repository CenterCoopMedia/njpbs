// Keyboard focus must never land under a bar (WCAG 2.4.11, #1947). Save bars, inspector footers
// and the phone dock of the video viewer stay in place while the content scrolls behind them.
// A browser calls a control visible when it is inside the scroll area, also when a bar covers
// it, and scroll padding does not change that. So one listener for all of Boardwalk scrolls a
// covered control out from under the bar, and a new bar needs no code of its own.
import { focusCameFromKeyboard } from "./input-modality";

const CLEARANCE = 8;

/** The sticky or fixed bar that is drawn over the control at this height, if any. */
function barAt(control: Element, x: number, y: number): HTMLElement | null {
  const hit = control.ownerDocument.elementFromPoint(x, y);
  if (!hit || control.contains(hit) || hit.contains(control)) return null;
  // A tooltip belongs to a control and closes with Escape; it is not a bar.
  if (hit.closest('[role="tooltip"], [popover]')) return null;
  for (let node: Element | null = hit; node && !node.contains(control); node = node.parentElement) {
    if (node instanceof HTMLElement && /^(sticky|fixed)$/.test(getComputedStyle(node).position)) return node;
  }
  return null;
}

function scrollAreaOf(control: Element): Element | null {
  for (let node = control.parentElement; node; node = node.parentElement) {
    if (/^(auto|scroll)$/.test(getComputedStyle(node).overflowY) && node.scrollHeight > node.clientHeight) return node;
  }
  return control.ownerDocument.scrollingElement;
}

export function keepInView(control: Element): void {
  const box = control.getBoundingClientRect();
  const x = Math.min(Math.max(box.left + box.width / 2, 0), window.innerWidth - 1);
  const top = Math.max(box.top, 0);
  const bottom = Math.min(box.bottom, window.innerHeight);
  if (bottom - top < 1) return;
  const below = barAt(control, x, bottom - 1) ?? barAt(control, x, (top + bottom) / 2);
  const bar = below ?? barAt(control, x, top + 1);
  const area = bar && scrollAreaOf(control);
  if (!bar || !area) return;
  const cover = bar.getBoundingClientRect();
  const wholePage = area === control.ownerDocument.scrollingElement;
  const frame = area.getBoundingClientRect();
  const areaTop = wholePage ? 0 : Math.max(frame.top, 0);
  const areaBottom = wholePage ? window.innerHeight : Math.min(frame.bottom, window.innerHeight);
  // The place of the bar in the scroll area gives the direction. A bar can cover all of a
  // control, so the edges of the two boxes do not tell a top bar from a bottom bar.
  if (cover.top + cover.bottom > areaTop + areaBottom) {
    // Stop before the top of a tall control leaves the scroll area.
    area.scrollTop += Math.min(box.bottom - cover.top + CLEARANCE, Math.max(box.top - areaTop - CLEARANCE, 0));
  } else {
    area.scrollTop -= cover.bottom - box.top + CLEARANCE;
  }
}

export function installKeepFocusInView(root: Document = document): () => void {
  let frame = 0;
  const onFocusIn = (event: FocusEvent) => {
    const control = event.target;
    if (!(control instanceof Element) || !focusCameFromKeyboard()) return;
    // The browser's own scroll for the new focus comes first.
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      if (root.activeElement === control) keepInView(control);
    });
  };
  root.addEventListener("focusin", onFocusIn);
  return () => {
    cancelAnimationFrame(frame);
    root.removeEventListener("focusin", onFocusIn);
  };
}
