import { useEffect, useRef } from "react";
import { focusIsLost } from "./focus-lost";

// The controls that turn a page are below the list. When the new page arrives, staff go to its start, so they do not
// see the end of it first (#2217). Mark the start with `LIST_PAGE_START`, directly above the items.

/** The class and tab stop of a start point: heard, not seen, and clear of the sticky header. */
export const LIST_PAGE_START = { className: "sr-only list-page-start", tabIndex: -1 } as const;

export function goToPageStart(start: HTMLElement) {
  start.focus({ preventScroll: true });
  // Hidden text sits at the top of its container, which can be far above the items.
  const hidden = start.classList.contains("list-page-start");
  ((hidden && start.nextElementSibling) || start).scrollIntoView?.({ block: "start" });
}

/**
 * Goes to the start of a page that staff turned to. `shownPage` is the page of the items on screen. Call `turning` when
 * staff press a paging control. Nothing moves if their focus went somewhere else while the page loaded.
 */
export function useListPageStart(shownPage: number, loading: boolean) {
  const startRef = useRef<HTMLParagraphElement>(null);
  const turn = useRef<{ from: number; pager: Element | null } | null>(null);

  useEffect(() => {
    const current = turn.current;
    if (!current || loading || shownPage === current.from) return;
    turn.current = null;
    if (startRef.current && (focusIsLost() || current.pager?.contains(document.activeElement))) {
      goToPageStart(startRef.current);
    }
  }, [shownPage, loading]);

  return {
    startRef,
    turning: () => {
      turn.current = { from: shownPage, pager: document.activeElement?.closest("nav") ?? null };
    },
  };
}
