// The video viewer pins its player at the top of the Watch & details column (#1490, one scroll
// per column). With enlarged text or a short window the pinned block can fill most of the
// column and cover the controls under it, so the pin is dropped while the player block is more
// than 70% of the column's height (a laptop window is about 50 to 60%). The decision follows measured size only, never a timer.
import { useCallback, useRef } from "react";

const MAX_PINNED_SHARE = 0.7;

export function usePinnedPreview() {
  const observer = useRef<ResizeObserver | null>(null);
  return useCallback((preview: HTMLElement | null) => {
    observer.current?.disconnect();
    observer.current = null;
    const column = preview?.parentElement;
    if (!preview || !column || typeof ResizeObserver !== "function") return;
    const update = () => {
      const unpinned = preview.offsetHeight > column.clientHeight * MAX_PINNED_SHARE;
      preview.toggleAttribute("data-unpinned", unpinned);
      // Focus and scrollIntoView stop below the pinned player instead of under it (WCAG 2.4.11).
      column.style.setProperty("--video-viewer-pinned-height", unpinned ? "0px" : `${preview.offsetHeight}px`);
    };
    observer.current = new ResizeObserver(update);
    observer.current.observe(preview);
    observer.current.observe(column);
    update();
  }, []);
}
