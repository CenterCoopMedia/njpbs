import { useCallback, useEffect, useState } from "react";

export interface CursorPage {
  key: string;
  cursor?: string;
  previous: (string | undefined)[];
}

/**
 * The page a media list shows. `key` names the list: its user, filters and sort. A new key starts
 * at the first page. An action on an item calls `keepPage` and loads the list again, because staff
 * work through a list from a later page. Until that load ends, `reloading` is true and the list
 * keeps the old page on screen, inert, so the scroll position stays.
 */
export function useCursorPaging(key: string) {
  const [stored, setPage] = useState<CursorPage>(() => ({ key, previous: [] }));
  const [reloadKey, setReloadKey] = useState<string>();
  useEffect(() => {
    setPage((current) => (current.key === key ? current : { key, previous: [] }));
    setReloadKey((current) => (current === key ? current : undefined));
  }, [key]);
  const { cursor, previous } = stored.key === key ? stored : { cursor: undefined, previous: [] };
  const firstPage: CursorPage = { key, previous: [] };
  const previousPage: CursorPage = { key, cursor: previous.at(-1), previous: previous.slice(0, -1) };
  const reloading = reloadKey === key;

  return {
    cursor,
    number: previous.length + 1,
    reloading,
    setPage,
    firstPage,
    previousPage,
    nextPage: (next: string | undefined): CursorPage => ({ key, cursor: next, previous: [...previous, cursor] }),
    /** Marks the next load as a reload of this page after an action on an item. */
    keepPage: () => setReloadKey(key),
    /**
     * Call with each loaded page. True when an action emptied the page and another page now loads
     * instead: the items after it take its place, else the previous page shows. The caller then
     * ignores this result.
     */
    leaveEmptyPage: (records: number, nextCursor: string | null) => {
      if (reloading && records === 0 && (nextCursor || previous.length > 0)) {
        setPage(nextCursor ? { key, cursor: nextCursor, previous } : previousPage);
        return true;
      }
      setReloadKey(undefined);
      return false;
    },
    reloadFailed: () => setReloadKey(undefined),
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
  const active = document.activeElement;
  return !active || active === document.body || Boolean(active.closest("[data-media-item]"));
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
