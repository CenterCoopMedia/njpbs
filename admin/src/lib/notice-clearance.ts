import { useLayoutEffect, type RefObject } from "react";

// The notice sits in the bottom right corner, over the page. A bar of actions that sits at the
// bottom of the screen registers here, and the notice moves up when it would cover that bar.

const GAP = 8;
const bars = new Set<Element>();
const listeners = new Set<() => void>();

function changed() {
  for (const listener of listeners) listener();
}

/** Keeps the notice off this element while `active` is true and the element is mounted. */
export function useNoticeClearance(ref: RefObject<Element | null>, active = true) {
  useLayoutEffect(() => {
    const element = ref.current;
    if (!active || !element) return;
    bars.add(element);
    changed();
    return () => {
      bars.delete(element);
      changed();
    };
  }, [active, ref]);
}

type Box = Pick<DOMRect, "top" | "bottom" | "left" | "right">;

/** How far up the notice moves from its own corner so that it covers none of the bars. */
export function noticeLift(notice: Box, obstacles: readonly Box[]): number {
  let lift = 0;
  const lowestFirst = [...obstacles].sort((a, b) => b.bottom - a.bottom);
  for (const bar of lowestFirst) {
    const beside = bar.right <= notice.left || bar.left >= notice.right;
    const clear = bar.bottom <= notice.top - lift || bar.top >= notice.bottom - lift;
    if (beside || clear) continue;
    lift = notice.bottom - bar.top + GAP;
  }
  // A notice moved off the top of the screen could not be read or dismissed.
  return Math.min(lift, Math.max(0, notice.top - GAP));
}

/** Moves the notice region while a notice shows. `translate` moves it without a layout shift. */
export function useNoticeLift(region: RefObject<HTMLElement | null>, showing: boolean) {
  useLayoutEffect(() => {
    const element = region.current;
    if (!showing || !element) return;
    let lift = 0;
    const measure = () => {
      const box = element.getBoundingClientRect();
      const home = { top: box.top + lift, bottom: box.bottom + lift, left: box.left, right: box.right };
      const shown = [...bars].map((bar) => bar.getBoundingClientRect()).filter((bar) => bar.width && bar.height);
      const next = noticeLift(home, shown);
      if (next === lift) return;
      lift = next;
      element.style.translate = lift ? `0 ${-lift}px` : "";
    };
    const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    const observe = () => {
      sizes?.disconnect();
      sizes?.observe(element);
      // A bar at the end of short results moves when the page above it grows.
      sizes?.observe(document.body);
      for (const bar of bars) sizes?.observe(bar);
      measure();
    };
    observe();
    listeners.add(observe);
    window.addEventListener("resize", measure);
    // A bar is measured at the start of its entrance, a few pixels from where it settles.
    window.addEventListener("animationend", measure);
    // Capture also hears a scrolling panel, whose scroll event does not bubble.
    window.addEventListener("scroll", measure, { capture: true, passive: true });
    return () => {
      sizes?.disconnect();
      listeners.delete(observe);
      window.removeEventListener("resize", measure);
      window.removeEventListener("animationend", measure);
      window.removeEventListener("scroll", measure, { capture: true });
      element.style.translate = "";
    };
  }, [region, showing]);
}
