// The video viewer pins its player at the top of the Watch & details column (#1490, one scroll
// per column). With enlarged text or a short window the pinned block can fill most of the
// column and cover the controls under it, so the pin is dropped while the player block is more
// than 70% of the column's height (a laptop window is about 50 to 60%). The decision follows measured size only, never a timer.
// Chrome scrolls a focused control into view only when it is outside the column, so a control
// under the pinned player or the sticky context tabs would keep focus out of sight. A focusin
// check moves it out from under them (WCAG 2.4.11).
// The mini player floats in a corner instead (pinned=false): the column keeps no room for it, only
// the sticky tabs can cover a focused control, and the player's size is published as --mini-width
// and --mini-height so CSS keeps the whole mini window on screen. At narrow widths (sheets) the
// player is not pinned either: it scrolls with the transcript in the workspace's one scroll, and a
// control under the sticky tabs in a sheet is revealed by scrolling the sheet body.
import { useCallback, useRef } from "react";

const MAX_PINNED_SHARE = 0.7;

export function usePinnedPreview(pinned = true) {
  const cleanup = useRef<(() => void) | null>(null);
  return useCallback(
    (preview: HTMLElement | null) => {
      cleanup.current?.();
      cleanup.current = null;
      const column = preview?.parentElement;
      if (!preview || !column || typeof ResizeObserver !== "function") return;
      const update = () => {
        if (!pinned) {
          preview.removeAttribute("data-unpinned");
          column.style.setProperty("--video-viewer-pinned-height", "0px");
          preview.style.setProperty("--mini-width", `${preview.offsetWidth}px`);
          preview.style.setProperty("--mini-height", `${preview.offsetHeight}px`);
          return;
        }
        const unpinned = preview.offsetHeight > column.clientHeight * MAX_PINNED_SHARE;
        preview.toggleAttribute("data-unpinned", unpinned);
        // scrollIntoView stops below the pinned player instead of under it.
        column.style.setProperty("--video-viewer-pinned-height", unpinned ? "0px" : `${preview.offsetHeight}px`);
      };
      const reveal = (event: FocusEvent) => {
        // The floating mini player is fixed: scrolling the column cannot move its controls.
        if (!pinned && preview.contains(event.target as Node)) return;
        const { top, bottom } = (event.target as HTMLElement).getBoundingClientRect();
        const covers = [pinned ? preview : null, column.querySelector<HTMLElement>(".video-context-tabs")]
          .filter((cover): cover is HTMLElement => Boolean(cover) && !cover!.contains(event.target as Node))
          .map((cover) => cover.getBoundingClientRect())
          .filter((rect) => rect.top < bottom);
        const covered = Math.max(0, ...covers.map((rect) => rect.bottom - top));
        // In a narrow-width sheet the sheet body scrolls, not the column.
        const owner = (event.target as Element).closest<HTMLElement>(".ui-sheet-body") ?? column;
        if (covered > 0) owner.scrollTop -= covered;
      };
      const observer = new ResizeObserver(update);
      observer.observe(preview);
      observer.observe(column);
      column.addEventListener("focusin", reveal);
      update();
      cleanup.current = () => {
        observer.disconnect();
        preview.style.removeProperty("--mini-width");
        preview.style.removeProperty("--mini-height");
        column.removeEventListener("focusin", reveal);
      };
    },
    [pinned],
  );
}
