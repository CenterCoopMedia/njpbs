export interface MediaPagingControl {
  label: string;
  disabled: boolean;
}

export interface NumberedPagingRules {
  page: number;
  announcement: string;
  previous: MediaPagingControl;
  next: MediaPagingControl;
}

export interface CursorPagingRules extends Omit<NumberedPagingRules, "page"> {
  first: MediaPagingControl;
}

export interface LoadMorePagingRules {
  announcement: string;
  more: MediaPagingControl;
}

function positiveInteger(value: number, fallback = 1): number {
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

/** Numbered pages know both boundaries. Invalid counters collapse to one safe page. */
export function numberedPagingRules(page: number, pageCount: number): NumberedPagingRules {
  const boundedPageCount = positiveInteger(pageCount);
  const boundedPage = Math.min(positiveInteger(page), boundedPageCount);
  return {
    page: boundedPage,
    announcement: `Page ${boundedPage} of ${boundedPageCount}`,
    previous: { label: "Previous page", disabled: boundedPage === 1 },
    next: { label: "Next page", disabled: boundedPage === boundedPageCount },
  };
}

/** What a cursor page shows. `total` is known only for some lists. */
export interface CursorItems {
  /** The place of the first item in the whole list, from 1. */
  start: number;
  shown: number;
  pageSize: number;
  total?: number | null;
}

/** Cursor pages know their history and whether the current response has a next cursor. */
export function cursorPagingRules(page: number, isLastPage: boolean, items?: CursorItems): CursorPagingRules {
  const boundedPage = positiveInteger(page);
  // A page that lost items keeps its place in the list, so the pages after it do not move up. Until the list loads
  // again, the total does not give the number of pages.
  const fullPages =
    items !== undefined &&
    items.start === (boundedPage - 1) * items.pageSize + 1 &&
    (isLastPage || items.shown === items.pageSize);
  const pageCount = fullPages && items.total ? Math.ceil(items.total / items.pageSize) : 0;
  // A count that does not agree with the page on screen is older than it.
  const agrees = isLastPage ? pageCount === boundedPage : pageCount > boundedPage;
  const atFirst = boundedPage === 1;
  return {
    announcement: `Page ${boundedPage}${agrees ? ` of ${pageCount}` : ""}`,
    first: { label: "First page", disabled: atFirst },
    previous: { label: "Previous page", disabled: atFirst },
    next: { label: "Next page", disabled: isLastPage },
  };
}

/** Load-more lists keep one forward action and describe the records already present. */
export function loadMorePagingRules({
  loaded,
  total,
  hasMore,
  loading = false,
}: {
  loaded: number;
  total?: number | null;
  hasMore: boolean;
  loading?: boolean;
}): LoadMorePagingRules {
  const boundedLoaded = Number.isSafeInteger(loaded) && loaded > 0 ? loaded : 0;
  const boundedTotal =
    total !== null && total !== undefined && Number.isSafeInteger(total) && total >= boundedLoaded ? total : null;
  return {
    announcement:
      boundedTotal === null
        ? `${boundedLoaded} ${boundedLoaded === 1 ? "item" : "items"} loaded`
        : `${boundedLoaded} of ${boundedTotal} items`,
    more: {
      label: loading ? "Loading more items" : hasMore ? "Load more items" : "All items loaded",
      disabled: loading || !hasMore,
    },
  };
}
