import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { continuationRestartRequired } from "./media-continuation";
import { HttpError, type ListMediaResponse, type MediaListQuery } from "./functions";
import { mediaFavoriteWriteEpoch } from "./media-favorites";
import { cacheMediaList, cachedMediaList, invalidateMediaLists, mediaListRevision } from "./media-session-cache";
import { failureMessage } from "./upload-failure";

export type MediaLibraryListState =
  | { status: "loading" }
  | { status: "error"; message: string }
  // query is the list query this result answers, so the status names the filters it shows.
  | { status: "ready"; result: ListMediaResponse; query: MediaListQuery; error?: string };

interface MediaLibraryListOptions {
  attempt: number;
  loadMedia: (query: MediaListQuery, options?: { tabCounts?: boolean }) => Promise<ListMediaResponse>;
  requestKey: string;
  requestQuery: MediaListQuery;
  userId: string;
  mediaIdentity: string;
  locationPage: number;
  setState: Dispatch<SetStateAction<MediaLibraryListState>>;
  setUpdating: (updating: boolean) => void;
  setCursorRestartRequired: (required: boolean) => void;
  /** Loads the same page again and keeps it on screen, inert, until the response. */
  reloadList: () => void;
  onCountChange: (count: number | null, revision: number) => void;
  /** True when an action emptied the page and another page loads instead of this result. */
  leaveEmptyPage: (records: number, nextCursor: string | null) => boolean;
  /** True when the page a reload or Back returned to is gone and the first page loads instead. */
  leaveLostPage: (error: unknown) => boolean;
  onLoaded: (result: ListMediaResponse) => void;
  onFailed: () => void;
  onCorrectPage: (result: ListMediaResponse) => void;
  /**
   * While true, a list response that a media write made stale keeps the shown list instead of
   * reloading it, and the reload runs when the hold ends. Any media write clears the cache, so
   * without the hold a reload could drop the asset staff have open. The page is inert during a
   * reload, so staff cannot open an asset from the old page while it runs.
   */
  reloadHeld: boolean;
}

export function useMediaLibraryList({
  attempt,
  loadMedia,
  requestKey,
  requestQuery,
  userId,
  mediaIdentity,
  locationPage,
  setState,
  setUpdating,
  setCursorRestartRequired,
  reloadList,
  onCountChange,
  leaveEmptyPage,
  leaveLostPage,
  onLoaded,
  onFailed,
  onCorrectPage,
  reloadHeld,
}: MediaLibraryListOptions) {
  const reloadHeldRef = useRef(reloadHeld);
  reloadHeldRef.current = reloadHeld;
  const reloadWaiting = useRef(false);
  useEffect(() => {
    if (reloadHeld || !reloadWaiting.current) return;
    reloadWaiting.current = false;
    reloadList();
  }, [reloadHeld, reloadList]);
  const stateUserId = useRef(userId);
  const statePrincipal = useRef(mediaIdentity);
  // Each list response sets a new seed, with or without states. While a list load is in flight the
  // favorites hook waits for it instead of making its own lookup.
  const [favoriteSeed, setFavoriteSeed] = useState<{ states?: ListMediaResponse["favoriteStates"] }>();
  const awaitingFavoriteSeed = useRef(false);

  useEffect(() => {
    if (locationPage !== 1) return;
    let current = true;
    awaitingFavoriteSeed.current = true;
    const cached = cachedMediaList(userId, requestQuery);
    if (stateUserId.current !== userId || statePrincipal.current !== mediaIdentity) {
      stateUserId.current = userId;
      statePrincipal.current = mediaIdentity;
      setState(cached ? { status: "ready", result: cached, query: requestQuery } : { status: "loading" });
    } else if (cached) {
      setState({ status: "ready", result: cached, query: requestQuery });
    }
    const requestRevision = mediaListRevision();
    // Cached lists are cleared on every invalidation, so a cached total belongs to this revision.
    if (cached && cached.allCount !== null) onCountChange(cached.allCount, requestRevision);
    const timer = globalThis.setTimeout(() => {
      setUpdating(true);
      setState((previous) => (previous.status === "ready" ? { ...previous, error: undefined } : previous));
      const favoriteEpoch = mediaFavoriteWriteEpoch();
      void loadMedia(requestQuery, { tabCounts: true })
        .then(({ favoriteStates, ...result }) => {
          if (!current) return;
          setCursorRestartRequired(false);
          if (mediaListRevision() !== requestRevision) {
            setUpdating(false);
            if (reloadHeldRef.current) reloadWaiting.current = true;
            else reloadList();
            return;
          }
          if (leaveEmptyPage(result.records.length, result.nextCursor ?? null)) return;
          cacheMediaList(userId, requestQuery, result, requestRevision);
          if (result.allCount !== null) onCountChange(result.allCount, requestRevision);
          setState({ status: "ready", result, query: requestQuery });
          // Set in the same render as the records, so the hearts use it instead of a second read.
          // States from a read that overlapped a favorite write are dropped; the hook reads them again.
          awaitingFavoriteSeed.current = false;
          setFavoriteSeed({
            states: favoriteEpoch !== null && favoriteEpoch === mediaFavoriteWriteEpoch() ? favoriteStates : undefined,
          });
          onLoaded(result);
          setUpdating(false);
          onCorrectPage(result);
        })
        .catch((loadError: unknown) => {
          if (!current || leaveLostPage(loadError)) return;
          awaitingFavoriteSeed.current = false;
          setFavoriteSeed({});
          onFailed();
          const message = failureMessage(loadError, "The media library could not be loaded.");
          setCursorRestartRequired(continuationRestartRequired(requestQuery.cursor, loadError));
          onCountChange(null, mediaListRevision());
          if (loadError instanceof HttpError && (loadError.status === 401 || loadError.status === 403)) {
            invalidateMediaLists();
            setState({ status: "error", message });
            setUpdating(false);
            return;
          }
          setState((previous) =>
            previous.status === "ready"
              ? { ...previous, query: requestQuery, error: message }
              : { status: "error", message },
          );
          setUpdating(false);
        });
    }, 0);
    return () => {
      current = false;
      globalThis.clearTimeout(timer);
    };
    // The request key tracks the list query. Selection changes do not reload the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt, loadMedia, requestKey, userId, mediaIdentity, locationPage]);

  return { favoriteSeed, awaitingFavoriteSeed };
}
