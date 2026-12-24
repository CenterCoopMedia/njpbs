// The media recycle bin: one list for deleted images, videos, audio and collections, newest first.
// Each type keeps its own server endpoint and retention. Images are removed 30 days after
// deletion; the other types stay until someone restores them. Restore uses the same
// version checks as before (the image etag, the video or collection version), so a second click or a
// restore by someone else fails on the server and the bin reloads to show the current state.
import { Fragment, useEffect, useId, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import {
  cmsListBinnedMedia,
  cmsPurgeBinnedImage,
  cmsRestoreMedia,
  HttpError,
  type BinnedMediaAsset,
} from "../../lib/functions";
import {
  COLLECTION_BADGE_LABELS,
  listBinnedCollections,
  mutateMediaCollection,
  type BinnedMediaCollection,
  type MediaCollectionScope,
} from "../../lib/media-collections";
import { mediaDisplayUrl } from "../../lib/media-image";
import { setMediaSourceCount } from "../../lib/media-session-cache";
import { mediaUsagePath } from "../../lib/media-usage-path";
import type { RecycleBinFilter } from "../../lib/routes";
import {
  listBinnedVideos,
  listBinnedVideoUsage,
  restoreBinnedVideo,
  type BinnedVideo,
  type BinnedVideoUsagePage,
} from "../../lib/source-media";
import { invalidateVideoSearchCorpus } from "../../lib/video-search-session-cache";
import { newsroomDay, newsroomTime } from "../../lib/newsroom-time";
import { BinnedAudioUsage } from "../BinnedAudioUsage";
import { WorkspaceBrowseToolbar } from "../WorkspaceActions";
import { Icon } from "../ui/Icon";
import { LoadingIndicator } from "../ui/LoadingIndicator";
import { Button, EmptyState, InlineMessage } from "../ui/Primitives";
import { SegmentedControl } from "../ui/SegmentedControl";
import { MediaSearchField } from "./MediaSearchField";
import "./RecycleBinToolbar.css";
import "./RecycleBin.css";
import { focusIsLost } from "../../lib/focus-lost";
import { focusAfterReply } from "../../lib/focus-after-reply";

export interface RecycleBinVideoSource {
  id: string;
  label: string;
}

type BinRow =
  | { key: string; kind: "image" | "audio"; name: string; deletedAt: string; asset: BinnedMediaAsset }
  | { key: string; kind: "video"; name: string; deletedAt: string; asset: BinnedVideo; source: RecycleBinVideoSource }
  | { key: string; kind: "collection"; name: string; deletedAt: string; asset: BinnedMediaCollection };

type StreamNext =
  | { kind: "image"; page: number }
  | { kind: "audio"; page: number }
  | { kind: "collection"; scope: MediaCollectionScope; cursor?: string }
  | { kind: "video"; source: RecycleBinVideoSource; cursor: string };

interface Stream {
  /** "image", "audio", "video:<source id>" or "collection:<scope>". */
  id: string;
  kind: BinRow["kind"];
  rows: BinRow[];
  next: StreamNext | null;
  /** Pages read so far. A reload reads as many again, so rows from Show more stay. */
  pages: number;
}

function streamIdOf(row: BinRow) {
  if (row.kind === "video") return `video:${row.source.id}`;
  return row.kind === "collection" ? `collection:${row.asset.scope}` : row.kind;
}

const BIN_PAGE_SIZE = 100;
const DAY_MS = 86_400_000;

function mediaRow(kind: "image" | "audio", asset: BinnedMediaAsset): BinRow {
  return { key: `${kind}:${asset.id}`, kind, name: asset.name, deletedAt: asset.tombstonedAt ?? "", asset };
}

function videoRow(source: RecycleBinVideoSource, asset: BinnedVideo): BinRow {
  return {
    key: `video:${source.id}:${asset.id}`,
    kind: "video",
    name: asset.name,
    deletedAt: asset.deletedAt,
    asset,
    source,
  };
}

type LoadedPage = Pick<Stream, "rows" | "next"> & { canDelete?: boolean };

async function loadNext(token: string, next: StreamNext, signal: AbortSignal): Promise<LoadedPage> {
  if (next.kind === "image" || next.kind === "audio") {
    const response = await cmsListBinnedMedia(
      token,
      { kind: next.kind, page: next.page, pageSize: BIN_PAGE_SIZE },
      signal,
    );
    return {
      rows: response.records.map((asset) => mediaRow(next.kind, asset)),
      next: response.page < response.pageCount ? { kind: next.kind, page: response.page + 1 } : null,
      canDelete: response.canDeletePermanently === true,
    };
  }
  if (next.kind === "collection") {
    const { scope, cursor } = next;
    const response = await listBinnedCollections(token, { scope, cursor }, signal);
    return {
      rows: response.collections.map((asset) => ({
        key: `collection:${asset.id}`,
        kind: "collection",
        name: asset.name,
        deletedAt: asset.deletedAt,
        asset,
      })),
      next: response.nextCursor ? { ...next, cursor: response.nextCursor } : null,
    };
  }
  const response = await listBinnedVideos(token, next.source.id, next.cursor || undefined, signal);
  return {
    rows: response.records.map((asset) => videoRow(next.source, asset)),
    next: response.nextCursor ? { ...next, cursor: response.nextCursor } : null,
  };
}

type StreamPages = Pick<Stream, "rows" | "next" | "pages"> & { canDelete?: boolean };

async function loadPages(token: string, first: StreamNext, count: number, signal: AbortSignal): Promise<StreamPages> {
  const rows: BinRow[] = [];
  let next: StreamNext | null = first;
  let pages = 0;
  let canDelete = false;
  while (next && pages < count && !signal.aborted) {
    const page: LoadedPage = await loadNext(token, next, signal);
    rows.push(...page.rows);
    next = page.next;
    pages += 1;
    canDelete = page.canDelete === true;
  }
  return { rows, next, pages, canDelete };
}

export function removalText(row: BinRow, now: number): string {
  if (row.kind !== "image") return "Kept until restored";
  if (row.asset.lifecycle === "purging") return "Being removed";
  // An image deleted without a removal date is in no removal queue.
  if (row.asset.purgeAfter === null) return "Kept until restored";
  const days = Math.ceil((Date.parse(row.asset.purgeAfter ?? "") - now) / DAY_MS);
  if (!Number.isFinite(days)) return "Date unavailable";
  return days <= 0 ? "Due for removal" : `${days} ${days === 1 ? "day" : "days"}`;
}

export function deletedOnText(value: string): string {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) return "Unknown";
  return `${newsroomDay(date)}, ${newsroomTime(date)}`;
}

const THUMB_ICONS = { video: "video", audio: "microphone", collection: "folder" } as const;

/** A collection is not used anywhere, so its row says what happened to its files. */
function keptItemsText(count: number): string {
  return count === 0 ? "No items" : `${count.toLocaleString("en-US")} ${count === 1 ? "item" : "items"} in the library`;
}

// The stacked phone row shows the date only, so the time sits in its own span.
function deletedOn(value: string) {
  const text = deletedOnText(value);
  if (text === "Unknown") return text;
  const [day, time] = text.split(", ");
  return (
    <time dateTime={value}>
      {day}
      <span className="recycle-bin-time">, {time}</span>
    </time>
  );
}

function VideoUsage({
  source,
  asset,
  getIdToken,
}: {
  source: RecycleBinVideoSource;
  asset: BinnedVideo;
  getIdToken: () => Promise<string>;
}) {
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<BinnedVideoUsagePage["items"]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [request, setRequest] = useState<{ cursor?: string }>({});
  const [loading, setLoading] = useState(false);
  const [incomplete, setIncomplete] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    async function load() {
      setLoading(true);
      setError("");
      try {
        const token = await getIdToken();
        if (controller.signal.aborted) return;
        const page = await listBinnedVideoUsage(token, source.id, asset.id, request.cursor, controller.signal);
        if (controller.signal.aborted) return;
        setItems((previous) => {
          const rows = request.cursor ? [...previous, ...page.items] : page.items;
          return [...new Map(rows.map((item) => [`${item.collection}/${item.documentId}`, item])).values()];
        });
        setNextCursor(page.nextCursor);
        setIncomplete((previous) => previous || page.incomplete);
      } catch (failure) {
        if (!controller.signal.aborted)
          setError(failure instanceof Error ? failure.message : "Try again to load video usage.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [asset.id, getIdToken, open, request, source.id]);

  return (
    <>
      <Button
        size="compact"
        variant="ghost"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={`View usage for ${asset.name}`}
        onClick={() => setOpen((value) => !value)}
      >
        View usage
      </Button>
      <div id={panelId} hidden={!open} className="recycle-bin-usage">
        {open ? (
          <>
            {items.length ? (
              <ul aria-label={`Posts and pages that use ${asset.name}`}>
                {items.map((item) => {
                  const path = mediaUsagePath(item);
                  return (
                    <li key={`${item.collection}/${item.documentId}`}>
                      {path ? <Link to={path}>{item.title}</Link> : item.title} (
                      {item.working && item.published
                        ? "Working and published"
                        : item.working
                          ? "Working"
                          : "Published"}
                      )
                    </li>
                  );
                })}
              </ul>
            ) : !loading && !error ? (
              <p role="status">
                {nextCursor || incomplete ? "No references found so far." : "Not used in posts or pages."}
              </p>
            ) : null}
            {incomplete ? <p role="status">Some content is outside the usage search limit.</p> : null}
            {error ? (
              <InlineMessage tone="error" title="Usage could not be loaded">
                {error}
              </InlineMessage>
            ) : null}
            {loading ? (
              <LoadingIndicator label="Checking video usage" />
            ) : error || nextCursor ? (
              <Button
                size="compact"
                onClick={() => setRequest(error ? { ...request } : { cursor: nextCursor ?? undefined })}
              >
                {error ? "Retry usage" : "Continue checking"}
              </Button>
            ) : null}
          </>
        ) : null}
      </div>
    </>
  );
}

const FILTER_LABELS: Record<RecycleBinFilter, string> = {
  all: "All",
  videos: "Videos",
  images: "Images",
  audio: "Audio",
  collections: "Collections",
};
const FILTER_KIND: Record<Exclude<RecycleBinFilter, "all">, BinRow["kind"]> = {
  videos: "video",
  images: "image",
  audio: "audio",
  collections: "collection",
};

/** Collections reach the bin in two lists: the account's own, and the ones for all staff that it may delete. */
const COLLECTION_SCOPES = ["private", "all_staff"] as const;

export function RecycleBin({
  getIdToken,
  categories,
  canManageImages,
  videoSources,
}: {
  getIdToken: () => Promise<string>;
  /** Category labels for image and audio rows. */
  categories: readonly { id: string; label: string }[];
  /** media.manage: the image and audio bins. */
  canManageImages: boolean;
  /** Video sources where this user may delete, or null while sources load. */
  videoSources: readonly RecycleBinVideoSource[] | null;
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const filters = useMemo(() => {
    const kinds: RecycleBinFilter[] = ["all"];
    if (videoSources?.length) kinds.push("videos");
    if (canManageImages) kinds.push("images", "audio");
    kinds.push("collections");
    return kinds;
  }, [canManageImages, videoSources]);
  const requested = searchParams.get("show") as RecycleBinFilter | null;
  const urlFilter: RecycleBinFilter = requested && filters.includes(requested) ? requested : "all";
  // The radio shows the choice at once; the address follows, and a new address wins.
  const [filter, setFilter] = useState(urlFilter);
  const [seenUrlFilter, setSeenUrlFilter] = useState(urlFilter);
  if (urlFilter !== seenUrlFilter) {
    setSeenUrlFilter(urlFilter);
    setFilter(urlFilter);
  }
  const query = searchParams.get("q")?.trim() ?? "";
  const targetId = searchParams.get("asset");

  const [streams, setStreams] = useState<Stream[] | null>(null);
  const [canDeletePermanently, setCanDeletePermanently] = useState(false);
  const [revision, setRevision] = useState(0);
  const [loadError, setLoadError] = useState("");
  // Types that did not load; the others stay usable.
  const [failedParts, setFailedParts] = useState<{ label: string; kind: BinRow["kind"] }[]>([]);
  const revisionRef = useRef(revision);
  revisionRef.current = revision;
  // Restores in finish order. A read that started before a restore finished can still hold its
  // row, so every reload drops the rows restored after it began.
  const restored = useRef<{ key: string; stream: string }[]>([]);
  const numberedReloads = useRef({ image: 0, audio: 0 });
  const withoutLaterRestores = (rows: BinRow[], seen: number) => {
    const later = new Set(restored.current.slice(seen).map((entry) => entry.key));
    return later.size ? rows.filter((row) => !later.has(row.key)) : rows;
  };
  // Images and audio page by number. A restore of the same type during a multi-page read shifts
  // the later pages on the server and the read would skip an item, so it starts again at page 1.
  async function readNumberedPages<T>(stream: string, signal: AbortSignal, read: () => Promise<T>): Promise<T> {
    for (;;) {
      const seen = restored.current.length;
      const value = await read();
      if (signal.aborted || !restored.current.slice(seen).some((entry) => entry.stream === stream)) return value;
    }
  }
  const heading = useRef<HTMLHeadingElement>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  /** The search or linked item for which a page failed to load. */
  const [seekFailedFor, setSeekFailedFor] = useState<string | null>(null);
  const seekKey = `${filter}\n${query}\n${targetId ?? ""}`;
  const [success, setSuccess] = useState("");
  const [failure, setFailure] = useState<{ title: string; message: string } | null>(null);
  const [restoring, setRestoring] = useState<ReadonlySet<string>>(new Set());
  const inFlight = useRef(new Set<string>());
  // A restore that failed on a version check: after the reload, say whether the item is still here.
  const recheck = useRef<{ key: string; streamId: string; name: string; message: string } | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const deleteTrigger = useRef<HTMLButtonElement | null>(null);
  const confirmGroup = useRef<HTMLDivElement>(null);
  const targetRow = useRef<HTMLTableRowElement>(null);
  const [now, setNow] = useState(Date.now);
  const sourceKey = videoSources?.map((source) => source.id).join("\n");

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (videoSources === null) return;
    const controller = new AbortController();
    const { signal } = controller;
    setLoadError("");
    const pagesRead = (id: string) => streams?.find((stream) => stream.id === id)?.pages ?? 1;
    async function load() {
      const seen = restored.current.length;
      try {
        const token = await getIdToken();
        if (signal.aborted) return;
        // Each type loads on its own, so one failing endpoint does not hide the others.
        const parts: {
          id: string;
          label: string;
          kind: BinRow["kind"];
          load: () => Promise<Stream & { canDelete?: boolean }>;
        }[] = [];
        if (canManageImages) {
          for (const [id, label] of [
            ["image", "Images"],
            ["audio", "Audio"],
          ] as const) {
            parts.push({
              id,
              label,
              kind: id,
              load: async () => ({
                id,
                kind: id,
                ...(await readNumberedPages(id, signal, () =>
                  loadPages(token, { kind: id, page: 1 }, pagesRead(id), signal),
                )),
              }),
            });
          }
        }
        for (const source of videoSources ?? []) {
          parts.push({
            id: `video:${source.id}`,
            label: source.label,
            kind: "video",
            load: async () => ({
              id: `video:${source.id}`,
              kind: "video",
              ...(await loadPages(
                token,
                { kind: "video", source, cursor: "" },
                pagesRead(`video:${source.id}`),
                signal,
              )),
            }),
          });
        }
        for (const scope of COLLECTION_SCOPES) {
          const id = `collection:${scope}`;
          parts.push({
            id,
            label: "Collections",
            kind: "collection",
            load: async () => ({
              id,
              kind: "collection",
              ...(await loadPages(token, { kind: "collection", scope }, pagesRead(id), signal)),
            }),
          });
        }
        const settled = await Promise.allSettled(parts.map((part) => part.load()));
        if (signal.aborted) return;
        const loaded = settled.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
        const failed = parts.filter((_, index) => settled[index]!.status === "rejected");
        if (loaded.length === 0) {
          const first = settled.find((result) => result.status === "rejected") as PromiseRejectedResult;
          throw first.reason;
        }
        setFailedParts(failed.map(({ label, kind }) => ({ label, kind })));
        setCanDeletePermanently(loaded.find((stream) => stream.id === "image")?.canDelete ?? false);
        setStreams(
          loaded.map(({ id, kind, rows, next, pages }) => ({
            id,
            kind,
            rows: withoutLaterRestores(rows, seen),
            next,
            pages,
          })),
        );
        setNow(Date.now());
        const pending = recheck.current;
        recheck.current = null;
        if (pending) {
          const stream = loaded.find((item) => item.id === pending.streamId);
          // Gone only when its whole list loaded without it; a later page or a failed read proves nothing.
          const gone = stream && !stream.next && !stream.rows.some((row) => row.key === pending.key);
          if (gone) setSuccess(`“${pending.name}” is no longer in the recycle bin. Someone else may have restored it.`);
          else setFailure({ title: `“${pending.name}” was not restored`, message: pending.message });
        }
      } catch (error) {
        if (!signal.aborted)
          setLoadError(error instanceof Error ? error.message : "The recycle bin could not be loaded.");
      }
    }
    void load();
    return () => controller.abort();
    // sourceKey stands for videoSources: a new array with the same sources does not reload.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canManageImages, getIdToken, revision, sourceKey]);

  const kind = filter === "all" ? null : FILTER_KIND[filter];
  const shownStreams = (streams ?? []).filter((stream) => !kind || stream.kind === kind);
  // A stream with more pages hides rows older than its last loaded row, so the merged order
  // stays newest first until Show more fetches the rest.
  const horizon = shownStreams
    .filter((stream) => stream.next && stream.rows.length > 0)
    .map((stream) => stream.rows.at(-1)!.deletedAt)
    .reduce<string | null>((latest, value) => (latest === null || value > latest ? value : latest), null);
  const needle = query.toLowerCase();
  const rows = shownStreams
    .flatMap((stream) => stream.rows)
    .filter(
      (row) => (horizon === null || row.deletedAt >= horizon) && (!needle || row.name.toLowerCase().includes(needle)),
    )
    .sort((left, right) => right.deletedAt.localeCompare(left.deletedAt) || left.key.localeCompare(right.key));
  const hasMore = shownStreams.some((stream) => stream.next);
  // One rule for every empty or missing message: a type that failed to load is unknown, never empty.
  const unread = failedParts.filter((part) => !kind || part.kind === kind).map((part) => part.label);
  const incomplete = hasMore || unread.length > 0;
  // A confirmation whose row a filter or search hides is cancelled, so Restore stays usable.
  const activeConfirm = confirming && rows.some((row) => row.key === confirming) ? confirming : null;
  const targetFound = Boolean(targetId && rows.some((row) => row.asset.id === targetId));
  const targetMissing = Boolean(streams && targetId && !targetFound);
  const targetUnchecked = targetMissing && failedParts.length > 0;

  // A search, or a link to one item, looks in the whole bin: it reads on until it has every page.
  // A page that fails stops it, and Show more goes on.
  const seeking = hasMore && !loadError && (needle !== "" || targetMissing) && seekFailedFor !== seekKey;
  useEffect(() => {
    if (seeking && !loadingMore) void showMore();
    // Each finished page changes streams, and that starts the next one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seeking, loadingMore, streams]);

  useEffect(() => {
    if (targetFound) targetRow.current?.focus();
  }, [targetFound]);
  useEffect(() => {
    if (activeConfirm) confirmGroup.current?.focus();
    else if (confirming) setConfirming(null);
  }, [activeConfirm, confirming]);

  function setParam(name: string, value: string | null) {
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (value) next.set(name, value);
        else next.delete(name);
        return next;
      },
      { replace: true },
    );
  }

  async function showMore() {
    if (loadingMore || !streams) return;
    setLoadingMore(true);
    const startedAt = revisionRef.current;
    const seen = restored.current.length;
    const reloadsAt = { ...numberedReloads.current };
    try {
      const token = await getIdToken();
      const controller = new AbortController();
      const pages = new Map(
        await Promise.all(
          shownStreams.flatMap((stream) =>
            stream.next
              ? [loadNext(token, stream.next, controller.signal).then((page) => [stream.id, page] as const)]
              : [],
          ),
        ),
      );
      // Merge into the current rows, so a restore that finished meanwhile stays removed. A
      // reload that started meanwhile already holds newer pages; a reload of one type replaces the
      // page numbers this read used.
      if (revisionRef.current !== startedAt) return;
      setStreams(
        (current) =>
          current?.map((stream) => {
            const page = pages.get(stream.id);
            if (!page) return stream;
            if (
              (stream.kind === "image" || stream.kind === "audio") &&
              numberedReloads.current[stream.kind] !== reloadsAt[stream.kind]
            )
              return stream;
            const known = new Set(stream.rows.map((row) => row.key));
            return {
              ...stream,
              rows: [...stream.rows, ...withoutLaterRestores(page.rows, seen).filter((row) => !known.has(row.key))],
              next: page.next,
              pages: stream.pages + 1,
            };
          }) ?? current,
      );
    } catch (error) {
      setSeekFailedFor(seekKey);
      setFailure({
        title: "More items could not be loaded",
        message: error instanceof Error ? error.message : "Try again.",
      });
    } finally {
      setLoadingMore(false);
    }
  }

  // Reads pages 1 to pagesRead of one type again and replaces only its rows. A failed read
  // reloads the whole bin.
  async function reloadNumbered(id: "image" | "audio", pagesRead: number) {
    const startedAt = revisionRef.current;
    const seen = restored.current.length;
    const reloadAt = ++numberedReloads.current[id];
    try {
      const token = await getIdToken();
      const controller = new AbortController();
      const { rows, next, pages } = await readNumberedPages(id, controller.signal, () =>
        loadPages(token, { kind: id, page: 1 }, pagesRead, controller.signal),
      );
      if (revisionRef.current !== startedAt || numberedReloads.current[id] !== reloadAt) return;
      setStreams(
        (current) =>
          current?.map((stream) =>
            stream.id === id ? { ...stream, rows: withoutLaterRestores(rows, seen), next, pages } : stream,
          ) ?? current,
      );
    } catch {
      if (revisionRef.current === startedAt) setRevision((value) => value + 1);
    }
  }

  async function restore(row: BinRow) {
    // A ref, not state: a double click lands before React renders the disabled button.
    if (inFlight.current.has(row.key) || activeConfirm) return;
    inFlight.current.add(row.key);
    setRestoring(new Set(inFlight.current));
    setSuccess("");
    setFailure(null);
    try {
      const token = await getIdToken();
      if (row.kind === "video") {
        const { originalState, viewingCopyUnavailable } = await restoreBinnedVideo(token, row.source.id, row.asset);
        invalidateVideoSearchCorpus(row.source.id);
        setMediaSourceCount(row.source.id, null);
        setSuccess(
          `Restored “${row.name}” to ${row.source.label}.` +
            (originalState === "archived"
              ? " The original is archived. You can request it from the video details."
              : originalState === "restoring"
                ? " The archived original is still being retrieved."
                : "") +
            (viewingCopyUnavailable ? " The viewing copy is unavailable because processing stopped." : ""),
        );
      } else if (row.kind === "collection") {
        const { collection } = await mutateMediaCollection(token, {
          action: "restore",
          requestId: globalThis.crypto.randomUUID().replaceAll("-", ""),
          collectionId: row.asset.id,
          baseVersion: row.asset.version,
        });
        setSuccess(
          `Restored “${row.name}” to ${collection.lifecycle === "archived" ? "archived collections" : "Collections"}.`,
        );
      } else {
        await cmsRestoreMedia(token, row.asset);
        setSuccess(`Restored “${row.name}” to ${row.kind === "audio" ? "Audio" : "Images"}.`);
      }
      restored.current.push({ key: row.key, stream: streamIdOf(row) });
      setStreams(
        (current) =>
          current?.map((stream) => ({ ...stream, rows: stream.rows.filter((item) => item.key !== row.key) })) ??
          current,
      );
      // Images and audio page by number, so a row removed before an unread page shifts that page on
      // the server and Show more would skip an item. The pages already read load again; cursor
      // pages (videos) and fully read lists need nothing more.
      const next = streams?.find((stream) => stream.id === streamIdOf(row))?.next;
      if (next?.kind === "image" || next?.kind === "audio") void reloadNumbered(next.kind, next.page - 1);
      focusHeadingIfLost();
    } catch (error) {
      const message = error instanceof Error ? error.message : "The item could not be restored. Try again.";
      // A version conflict means the item changed, often because someone restored it first. A
      // lost response may hide a committed restore. Both reload the bin before another try.
      if (!(error instanceof HttpError) || error.status >= 500 || error.status === 409 || error.status === 412) {
        recheck.current = { key: row.key, streamId: streamIdOf(row), name: row.name, message };
        setRevision((value) => value + 1);
      } else {
        setFailure({ title: `“${row.name}” was not restored`, message });
      }
    } finally {
      inFlight.current.delete(row.key);
      setRestoring(new Set(inFlight.current));
    }
  }

  async function deletePermanently(row: Extract<BinRow, { kind: "image" | "audio" }>) {
    if (deleting) return;
    setDeleting(true);
    setSuccess("");
    setFailure(null);
    try {
      const response = await cmsPurgeBinnedImage(await getIdToken(), row.asset);
      setSuccess(
        response.outcome === "purged"
          ? `Permanently deleted “${row.name}”.`
          : response.outcome === "scheduled"
            ? `“${row.name}” will be deleted permanently once nothing on the site uses it, usually within a day. Until then you can still restore it.`
            : `Permanent deletion of “${row.name}” is in progress. Check the recycle bin for its current status.`,
      );
    } catch (error) {
      setFailure({
        title: "Permanent deletion could not be confirmed",
        message: `${row.name}: ${error instanceof Error ? error.message : "Try again."}`,
      });
    } finally {
      setConfirming(null);
      setDeleting(false);
      setRevision((value) => value + 1);
      focusHeadingIfLost();
    }
  }

  // A focused button that leaves with its row or confirmation hands focus to the bin heading.
  function focusHeadingIfLost() {
    focusAfterReply(() => (focusIsLost() ? heading.current : null));
  }

  const categoryLabel = (id: string) => categories.find((category) => category.id === id)?.label ?? id;
  const anyBusy = restoring.size > 0 || deleting;
  const total = rows.length;
  return (
    <section className="recycle-bin" aria-labelledby="recycle-bin-heading" aria-busy={streams === null || undefined}>
      <h2 id="recycle-bin-heading" className="sr-only" tabIndex={-1} ref={heading}>
        Recycle bin
      </h2>
      <WorkspaceBrowseToolbar media>
        <div className="recycle-bin-toolbar" role="toolbar" aria-label="Recycle bin tools">
          {filters.length > 2 ? (
            <SegmentedControl
              label="Show"
              value={filter}
              options={filters.map((value) => ({ value, label: FILTER_LABELS[value] }))}
              onChange={(value) => {
                setFilter(value);
                setParam("show", value === "all" ? null : value);
              }}
            />
          ) : null}
          <MediaSearchField
            id="recycle-bin-search"
            label="Search the recycle bin"
            landmarkLabel="Recycle bin search"
            placeholder="Search the recycle bin"
            title="Search names in the recycle bin · /"
            value={query}
            onCommit={(value) => setParam("q", value.trim() || null)}
            onSubmit={(value) => setParam("q", value.trim() || null)}
          />
        </div>
      </WorkspaceBrowseToolbar>
      <p className="recycle-bin-result">
        <span>
          {streams === null
            ? "Loading"
            : `${total.toLocaleString("en-US")} ${total === 1 ? "item" : "items"}${incomplete ? " so far" : ""}`}{" "}
          · newest first
        </span>
        <span className="recycle-bin-hint">
          {canManageImages
            ? "Images are removed for good 30 days after they were deleted. Everything else stays until restored."
            : "Items stay here until someone restores them."}
        </span>
      </p>
      <div aria-live="polite">
        {success ? <InlineMessage tone="success">{success}</InlineMessage> : null}
        {failure ? (
          <InlineMessage tone="error" title={failure.title}>
            {failure.message}
          </InlineMessage>
        ) : null}
      </div>
      {loadError ? (
        <InlineMessage tone="error" title="The recycle bin could not be loaded">
          {loadError}{" "}
          <Button size="compact" onClick={() => setRevision((value) => value + 1)}>
            Try again
          </Button>
        </InlineMessage>
      ) : streams === null ? (
        <LoadingIndicator label="Loading the recycle bin" />
      ) : (
        <>
          {failedParts.length ? (
            <InlineMessage tone="warning" title="Part of the recycle bin could not be loaded">
              {[...new Set(failedParts.map((part) => part.label))].join(", ")} did not load.
              {rows.length ? " The other items are shown." : ""}{" "}
              <Button size="compact" onClick={() => setRevision((value) => value + 1)}>
                Try again
              </Button>
            </InlineMessage>
          ) : null}
          {targetMissing && !seeking ? (
            <InlineMessage tone="warning">
              {targetUnchecked
                ? "The matching item could not be checked because part of the recycle bin did not load."
                : hasMore
                  ? "The matching item is not in the newest items. Use Show more to look further."
                  : "The matching item is no longer in the recycle bin."}
            </InlineMessage>
          ) : null}
          {rows.length === 0 && seeking ? (
            <LoadingIndicator label="Looking in the rest of the recycle bin" />
          ) : rows.length === 0 && incomplete ? null : rows.length === 0 ? (
            <EmptyState
              title={query ? "Nothing in the recycle bin matches this search" : "The recycle bin is empty"}
              description={
                query ? "Clear the search to see every deleted item." : "Deleted media you can restore appears here."
              }
            />
          ) : (
            <div className="recycle-bin-scroll">
              <table className="recycle-bin-table">
                <thead>
                  <tr>
                    <th scope="col">Item</th>
                    <th scope="col" className="recycle-bin-wide">
                      Deleted by
                    </th>
                    <th scope="col">Deleted</th>
                    <th scope="col">Removed in</th>
                    <th scope="col">Used in</th>
                    <th scope="col">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => {
                    const isTarget = targetId !== null && row.asset.id === targetId;
                    const restorable =
                      row.kind === "video" || row.kind === "collection" || row.asset.lifecycle === "tombstoned";
                    const busy = restoring.has(row.key);
                    const removal = removalText(row, now);
                    return (
                      <Fragment key={row.key}>
                        <tr
                          ref={isTarget ? targetRow : undefined}
                          tabIndex={isTarget ? -1 : undefined}
                          data-target={isTarget || undefined}
                          aria-label={row.name}
                        >
                          <td>
                            <span className="recycle-bin-item">
                              {row.kind === "image" ? (
                                <img
                                  src={mediaDisplayUrl(row.asset, 96)}
                                  alt=""
                                  width={96}
                                  height={54}
                                  loading="lazy"
                                />
                              ) : (
                                <span className="recycle-bin-thumb" aria-hidden="true">
                                  <Icon name={THUMB_ICONS[row.kind]} />
                                </span>
                              )}
                              <span>
                                <strong>{row.name}</strong>
                                <span className="recycle-bin-hint">
                                  {row.kind === "video"
                                    ? row.source.label === "Videos"
                                      ? "Video"
                                      : `Video · ${row.source.label}`
                                    : row.kind === "collection"
                                      ? `Collection · ${COLLECTION_BADGE_LABELS[row.asset.scope]}`
                                      : `${row.kind === "audio" ? "Audio" : "Image"} · ${categoryLabel(row.asset.category)}`}
                                </span>
                              </span>
                            </span>
                          </td>
                          <td className="recycle-bin-wide">
                            {row.kind === "video"
                              ? (row.asset.deletedByName ?? "Not recorded")
                              : row.kind === "collection"
                                ? row.asset.deletedByName
                                : row.asset.tombstonedByName?.trim() || "A staff member"}
                          </td>
                          <td className="recycle-bin-deleted">
                            <span className="recycle-bin-stack-label">Deleted </span>
                            {deletedOn(row.deletedAt)}
                          </td>
                          <td className="recycle-bin-removal">
                            {/^\d/.test(removal) ? <span className="recycle-bin-stack-label">Removed in </span> : null}
                            {removal}
                          </td>
                          <td className="recycle-bin-usage-cell">
                            {row.kind === "video" ? (
                              <VideoUsage source={row.source} asset={row.asset} getIdToken={getIdToken} />
                            ) : row.kind === "audio" ? (
                              <BinnedAudioUsage asset={row.asset} getIdToken={getIdToken} />
                            ) : row.kind === "collection" ? (
                              <span className="recycle-bin-hint">{keptItemsText(row.asset.itemCount)}</span>
                            ) : (
                              <span className="recycle-bin-hint">Checked before removal</span>
                            )}
                          </td>
                          <td className="recycle-bin-actions-cell">
                            {restorable ? (
                              <span className="recycle-bin-actions">
                                <Button
                                  size="compact"
                                  aria-disabled={busy || activeConfirm !== null || undefined}
                                  aria-label={`${busy ? "Restoring" : "Restore"} ${row.name}`}
                                  onClick={() => void restore(row)}
                                >
                                  {busy ? "Restoring…" : "Restore"}
                                </Button>
                                {row.kind === "image" && row.asset.purgeAfter && canDeletePermanently ? (
                                  <Button
                                    size="compact"
                                    variant="ghost"
                                    disabled={anyBusy || activeConfirm !== null}
                                    aria-label={`Delete ${row.name} permanently`}
                                    onClick={(event) => {
                                      deleteTrigger.current = event.currentTarget;
                                      setConfirming(row.key);
                                    }}
                                  >
                                    Delete permanently
                                  </Button>
                                ) : null}
                              </span>
                            ) : null}
                          </td>
                        </tr>
                        {activeConfirm === row.key && row.kind === "image" ? (
                          <tr className="recycle-bin-confirm-row">
                            <td colSpan={6}>
                              <div
                                className="recycle-bin-confirm"
                                role="group"
                                aria-label={`Confirm permanent deletion of ${row.name}`}
                                tabIndex={-1}
                                ref={confirmGroup}
                              >
                                <p>Permanently delete “{row.name}”? You cannot restore it after this.</p>
                                <span className="recycle-bin-actions">
                                  <Button
                                    size="compact"
                                    disabled={deleting}
                                    onClick={() => {
                                      setConfirming(null);
                                      requestAnimationFrame(() => deleteTrigger.current?.focus());
                                    }}
                                  >
                                    Keep image
                                  </Button>
                                  <Button
                                    size="compact"
                                    variant="danger"
                                    disabled={deleting}
                                    onClick={() => void deletePermanently(row)}
                                  >
                                    {deleting ? "Deleting…" : "Confirm permanent deletion"}
                                  </Button>
                                </span>
                              </div>
                            </td>
                          </tr>
                        ) : null}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {hasMore ? (
            <div className="recycle-bin-more">
              <Button
                disabled={loadingMore}
                onClick={() => {
                  setSeekFailedFor(null);
                  void showMore();
                }}
              >
                {loadingMore ? "Loading…" : "Show more"}
              </Button>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
