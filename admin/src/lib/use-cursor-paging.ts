import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigationType } from "react-router";
import { focusIsLost } from "./focus-lost";
import { continuationRestartRequired } from "./media-continuation";

interface PagePosition {
  cursor?: string;
  /** The place of the page's first item in the whole list, from 1. */
  start: number;
}

export interface CursorPage extends PagePosition {
  key: string;
  previous: PagePosition[];
}

const LIST_START: PagePosition = { start: 1 };

function isPosition(value: unknown): value is PagePosition {
  const { cursor, start } = (value ?? {}) as { cursor?: unknown; start?: unknown };
  return (cursor === undefined || typeof cursor === "string") && Number.isSafeInteger(start);
}

const STORAGE_PREFIX = "njpbs.admin.mediaPage.";

/** The page this tab last showed in a list, if it is a page of the same key. */
function storedPage(list: string, key: string): CursorPage | undefined {
  try {
    const page = JSON.parse(window.sessionStorage.getItem(STORAGE_PREFIX + list) ?? "null") as CursorPage | null;
    if (page?.key !== key || !isPosition(page) || !page.previous.every(isPosition)) return undefined;
    return page;
  } catch {
    return undefined;
  }
}

function storePage(list: string, page: CursorPage) {
  try {
    if (page.previous.length > 0) window.sessionStorage.setItem(STORAGE_PREFIX + list, JSON.stringify(page));
    else window.sessionStorage.removeItem(STORAGE_PREFIX + list);
  } catch {
    // A tab without storage opens the first page after a reload.
  }
}

/**
 * The page a media list shows. `key` names the list: its user, filters and sort. A new key starts
 * at the first page. An action on an item calls `keepPage` and loads the list again, because staff
 * work through a list from a later page. Until that load ends, `reloading` is true and the list
 * keeps the old page on screen, inert, so the scroll position stays.
 *
 * A reload, Back and Forward open the page this tab last showed in `list` (#2218). A link to the
 * list opens the first page.
 */
export function useCursorPaging(key: string, list: string) {
  const returning = useNavigationType() === "POP";
  // Only the way staff came to this key counts, not a later navigation inside it.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const returnedTo = useMemo(() => (returning ? storedPage(list, key) : undefined), [key, list]);
  const [stored, setPage] = useState<CursorPage>(() => returnedTo ?? { key, ...LIST_START, previous: [] });
  /** The returned page that has not loaded yet. */
  const unloadedReturn = useRef<CursorPage>(undefined);
  useEffect(() => {
    unloadedReturn.current = returnedTo;
  }, [returnedTo]);
  const [reloadKey, setReloadKey] = useState<string>();
  useEffect(() => {
    setPage((current) => (current.key === key ? current : (returnedTo ?? { key, ...LIST_START, previous: [] })));
    setReloadKey((current) => (current === key ? current : undefined));
  }, [key, returnedTo]);
  useEffect(() => {
    if (stored.key === key) storePage(list, stored);
  }, [key, list, stored]);
  const firstPage: CursorPage = { key, ...LIST_START, previous: [] };
  const { cursor, start, previous } = stored.key === key ? stored : (returnedTo ?? firstPage);
  const previousPage: CursorPage = { key, ...(previous.at(-1) ?? LIST_START), previous: previous.slice(0, -1) };
  const reloading = reloadKey === key;

  return {
    cursor,
    number: previous.length + 1,
    start,
    reloading,
    setPage,
    firstPage,
    previousPage,
    /** The page after this one, which shows `shown` items. */
    nextPage: (next: string | undefined, shown: number): CursorPage => ({
      key,
      cursor: next,
      start: start + shown,
      previous: [...previous, { cursor, start }],
    }),
    /** Marks the next load as a reload of this page after an action on an item. */
    keepPage: () => setReloadKey(key),
    /**
     * Call with each loaded page. True when an action emptied the page and another page now loads
     * instead: the items after it take its place, else the previous page shows. The caller then
     * ignores this result.
     */
    leaveEmptyPage: (records: number, nextCursor: string | null) => {
      unloadedReturn.current = undefined;
      if (reloading && records === 0 && (nextCursor || previous.length > 0)) {
        setPage(nextCursor ? { key, cursor: nextCursor, start, previous } : previousPage);
        return true;
      }
      setReloadKey(undefined);
      return false;
    },
    reloadFailed: () => setReloadKey(undefined),
    /**
     * Call with each failed load. True when the page that a reload or Back returned to is too old
     * to open: the first page loads instead, and the caller shows no error.
     */
    leaveLostPage: (error: unknown) => {
      if (!unloadedReturn.current || !continuationRestartRequired(cursor, error)) return false;
      unloadedReturn.current = undefined;
      setPage(firstPage);
      return true;
    },
  };
}

/** Where focus goes after an action on an item reloads the page. */
export interface ActionFocus {
  /** The paging key of the list the action ran in. */
  key: string;
  id: string | null;
  /** The page's ids before the action. */
  order: string[];
  /** Set by a viewer close: the name to announce when the item left the page. */
  viewerName?: string;
}

/**
 * Holds the focus move for a reloaded list until the list is committed and no longer inert, then
 * runs it once. Call `schedule` in the same update as the loaded records. The grid drops `inert`
 * in its own effect, and child effects run before this one, so the cards can take focus here; an
 * animation frame can run before either and find them inert. A newer move replaces an older one.
 */
export function useFocusAfterReload(inert: boolean): (move: () => void) => void {
  const [pending, setPending] = useState<{ move: () => void }>();
  useEffect(() => {
    if (inert || !pending) return;
    setPending(undefined);
    pending.move();
  }, [inert, pending]);
  return useCallback((move: () => void) => setPending({ move }), []);
}

/** True when focus is nowhere or on a card, so moving it does not take it from a person's work. */
export function focusIsFree(): boolean {
  return focusIsLost() || Boolean(document.activeElement?.closest("[data-media-item]"));
}

/** Focuses the item, else the next item, else the previous item, else the last item of an earlier page. */
export function focusAfterAction(
  { id, order }: ActionFocus,
  shown: readonly { id: string }[],
  focusCard: (id: string) => boolean,
): string | undefined {
  const index = id === null ? -1 : order.indexOf(id);
  if (id === null || index < 0) return undefined;
  const available = new Set(shown.map((item) => item.id));
  const near = [id, ...order.slice(index + 1), ...order.slice(0, index).reverse()].filter((item) =>
    available.has(item),
  );
  const emptied = !order.some((item) => available.has(item));
  const last = shown.at(-1)?.id;
  return (emptied && order.length > 0 && last ? [last] : near).find(focusCard);
}
