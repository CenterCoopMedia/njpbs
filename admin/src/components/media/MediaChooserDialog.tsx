// "Choose lead media" (#1490, piece 13): one dialog that picks a library image or video. It is
// built from the library's own parts: the same toolbar (search, filter, sort and saved views),
// grid and cards. A choice only edits the caller's draft; nothing is saved here.
import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type {
  ListMediaResponse,
  MediaAssetSummary,
  MediaCategoryDefinition,
  MediaListQuery,
} from "../../lib/functions";
import type { MediaFavoriteRef } from "../../lib/media-favorites";
import { continuationRestartRequired } from "../../lib/media-continuation";
import {
  DEFAULT_MEDIA_QUERY,
  DEFAULT_VIDEO_MEDIA_QUERY,
  encodeMediaLocation,
  encodeVideoMediaLocation,
  parseMediaLocation,
  parseVideoMediaLocation,
  type MediaLocationState,
  type VideoMediaLocationQuery,
} from "../../lib/media-query";
import { clearVideoFilterChips } from "../../lib/media-filters";
import { mediaTileActions } from "../../lib/media-tile-actions";
import {
  changeSelection,
  emptySelection,
  toggleSelection,
  type MediaSelection,
  type SelectionRules,
} from "../../lib/media-selection";
import { DEFAULT_MEDIA_DISPLAY } from "../../lib/media-display";
import { hasCapability } from "../../../../packages/content-core/src/rbac";
import { canUploadMedia } from "../../lib/access";
import { openUploadDialog } from "../../lib/upload-dialog-store";
import { landedVideos, subscribeUploadBatches } from "../../lib/upload-batch-store";
import { VIDEO_BLOCK_SOURCE_ID } from "../../../../packages/content-core/src/video-block";
import {
  listSourceMedia,
  type SourceMediaAssetSummary,
  type SourceMediaPage,
  type SourceMediaStatusPage,
} from "../../lib/source-media";
import { useMediaProcessingPoll } from "../../lib/use-media-processing-poll";
import { refreshedSourceMediaAsset, sourceMediaStatusMatches } from "../../lib/use-source-media-asset-refresh";
import { useMediaFavorites } from "../../lib/use-media-favorites";
import { useOptionalShell } from "../../routes/ShellContext";
import { ComponentEditorDialog, useOverlayOwner } from "../ComponentEditorDialog";
import { RetainedEditorHost } from "../RetainedEditorHost";
import { useEditorWorkspaceView } from "../../context/EditorWorkspaceView";
import { Icon } from "../ui/Icon";
import { LoadingIndicator } from "../ui/LoadingIndicator";
import { Button, EmptyState, InlineMessage } from "../ui/Primitives";
import { SegmentedControl } from "../ui/SegmentedControl";
import { MediaGrid } from "./MediaGrid";
import { MediaPaging } from "./MediaPaging";
import { MediaTile } from "./MediaTile";
import { MediaToolbar } from "./MediaToolbar";
import { videoListRequest, videoToolbarControls } from "./video-filter-properties";
import "./MediaChooserDialog.css";
import { failureMessage } from "../../lib/upload-failure";

export type MediaChoiceType = "image" | "document" | "video";
type LibraryKind = Exclude<MediaChoiceType, "video">;
export type MediaChoice =
  { type: LibraryKind; asset: MediaAssetSummary } | { type: "video"; asset: SourceMediaAssetSummary };
export type MediaChooserLoader = (
  query: MediaListQuery,
  options?: { signal?: AbortSignal },
) => Promise<ListMediaResponse>;

type Shell = ReturnType<typeof useOptionalShell>;
const noToken = async () => null;
const libraryQuery = (kind: LibraryKind): MediaListQuery => ({ ...DEFAULT_MEDIA_QUERY, kinds: [kind] });
const TYPE_LABEL: Record<MediaChoiceType, { plural: string; one: string; pages: string }> = {
  image: { plural: "Images", one: "image", pages: "Image pages" },
  document: { plural: "PDFs", one: "PDF", pages: "PDF pages" },
  video: { plural: "Videos", one: "video", pages: "Video pages" },
};

const countImages = (count: number) => `${count} ${count === 1 ? "image" : "images"}`;

const READY_NOTE = "The web copy is ready. You can choose this video now.";

/** Why a video cannot be chosen yet, in plain words, or null when it can. */
export function videoUnavailableReason(video: SourceMediaAssetSummary): string | null {
  switch (video.viewingCopy?.state) {
    case "ready":
      return null;
    case "processing":
      return "Web copy still processing. It can be chosen when it is ready.";
    case "failed":
      return "The web copy failed. Open it in the media library to make a new one.";
    default:
      return "No web copy yet. Open it in the media library to make one.";
  }
}

const replacedDate = new Intl.DateTimeFormat("en-US", { dateStyle: "medium" });

/** Names the file behind a choice, and when it replaced an earlier one, so staff know which file they add. */
function fileLabel({ type, asset }: MediaChoice): string {
  const file = asset.originalName === asset.name ? "" : ` · ${asset.originalName}`;
  const replaced =
    type !== "video" && asset.fileReplacedAt
      ? ` · file replaced ${replacedDate.format(new Date(asset.fileReplacedAt))}`
      : "";
  return file + replaced;
}

type Load<T> =
  | { status: "loading" }
  | { status: "error"; message: string; restart: boolean }
  | { status: "ready"; records: readonly T[]; updating: boolean; error?: string; restart?: boolean };

/** Loads one page whenever `key` changes; a failed refresh keeps the page on screen. */
function usePageLoad<P extends { records: readonly unknown[] }>(
  key: string,
  run: () => Promise<P>,
  cursor: string | undefined,
  enabled: boolean,
) {
  const [attempt, setAttempt] = useState(0);
  const [page, setPage] = useState<P | null>(null);
  const [load, setLoad] = useState<Load<P["records"][number]>>({ status: "loading" });
  const runRef = useRef(run);
  runRef.current = run;
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    setLoad((previous) =>
      previous.status === "ready" ? { ...previous, updating: true, error: undefined } : { status: "loading" },
    );
    runRef
      .current()
      .then((next) => {
        if (!current) return;
        setPage(next);
        setLoad({ status: "ready", records: next.records, updating: false });
      })
      .catch((error: unknown) => {
        if (!current) return;
        const message = failureMessage(error, "The media library could not be loaded.");
        setLoad((previous) =>
          previous.status === "ready"
            ? { ...previous, updating: false, error: message, restart: continuationRestartRequired(cursor, error) }
            : { status: "error", message, restart: continuationRestartRequired(cursor, error) },
        );
      });
    return () => {
      current = false;
    };
  }, [key, cursor, attempt, enabled]);
  /** Changes records in place, so the page keeps its order, its scroll and the focus. */
  const updateRecords = (change: (record: P["records"][number]) => P["records"][number]) =>
    setLoad((previous) =>
      previous.status === "ready" ? { ...previous, records: previous.records.map(change) } : previous,
    );
  return { load, page, retry: () => setAttempt((value) => value + 1), updateRecords };
}

/** Cursor pages for one query; a new query starts again at the first page. */
function useCursors(key: string) {
  const [paging, setPaging] = useState<{ key: string; cursor?: string; previous: (string | undefined)[] }>({
    key,
    previous: [],
  });
  const current = paging.key === key ? paging : { key, cursor: undefined, previous: [] };
  return {
    cursor: current.cursor,
    page: current.previous.length + 1,
    first: () => setPaging({ key, previous: [] }),
    previous: () => setPaging({ key, cursor: current.previous.at(-1), previous: current.previous.slice(0, -1) }),
    next: (cursor: string) => setPaging({ key, cursor, previous: [...current.previous, current.cursor] }),
  };
}

function useLibraryList(loadMedia: MediaChooserLoader | undefined, kind: LibraryKind, enabled: boolean) {
  const [location, setLocation] = useState<MediaLocationState>({ query: libraryQuery(kind), selectedId: null });
  const query: MediaListQuery = { ...location.query, kinds: [kind] };
  const key = JSON.stringify({ ...query, page: 1 });
  const cursors = useCursors(key);
  const list = usePageLoad(
    `${key}:${query.page}`,
    () => loadMedia!({ ...query, ...(cursors.cursor ? { cursor: cursors.cursor } : {}) }),
    cursors.cursor,
    enabled && !!loadMedia,
  );
  const result = list.page;
  const ready = list.load.status === "ready";
  // A failed page keeps the cursor it asked for, so paging waits for Try again or Return to first page.
  const updating = list.load.status === "ready" && (list.load.updating || !!list.load.error);
  let pager: ReactNode = null;
  if (result && ready && result.paging === "cursor" && (cursors.page > 1 || result.nextCursor))
    pager = (
      <MediaPaging
        mode="cursor"
        label={TYPE_LABEL[kind].pages}
        page={cursors.page}
        isLastPage={!result.nextCursor}
        loading={updating}
        onFirst={cursors.first}
        onPrevious={cursors.previous}
        onNext={() => (result.nextCursor ? cursors.next(result.nextCursor) : undefined)}
      />
    );
  else if (result && ready && result.paging !== "cursor" && result.pageCount > 1)
    pager = (
      <MediaPaging
        mode="numbered"
        label={TYPE_LABEL[kind].pages}
        page={result.page}
        pageCount={result.pageCount}
        loading={updating}
        onPage={(page) => setLocation((current) => ({ ...current, query: { ...current.query, page } }))}
      />
    );
  const hasMore = result?.paging === "cursor" && !!result.nextCursor;
  return { location, setLocation, list, pager, hasMore, restart: cursors.first, total: result?.total ?? null };
}

type Poster = NonNullable<SourceMediaPage["posters"]>[number];
/** A poster and the file that it shows. A replaced file has another version. */
type FilePoster = Poster & { fileVersion?: string | null };

/** The videos that became ready in this window. */
interface ReadyVideos {
  /** Each card's height before it changed. The card keeps it, so no other card moves. */
  heights: ReadonlyMap<string, number | undefined>;
  /** For screen readers: the id of the last video that became ready. */
  news?: string;
}

/** Follows the processing videos of the page on screen, as the Videos page does, until each web copy settles. */
function useReadyVideos({
  shell,
  scope,
  enabled,
  load,
  updateRecords,
}: {
  shell: Shell;
  scope: string;
  enabled: boolean;
  load: Load<SourceMediaAssetSummary>;
  updateRecords: (change: (video: SourceMediaAssetSummary) => SourceMediaAssetSummary) => void;
}) {
  const [ready, setReady] = useState<ReadyVideos>({ heights: new Map() });
  /** The posters read for one video. A list answer can bring a newer one. */
  const [posters, setPosters] = useState<ReadonlyMap<string, FilePoster>>(new Map());
  const cards = useRef(new Map<string, HTMLElement>());
  const getIdToken = shell?.getIdToken ?? noToken;
  const pending =
    load.status === "ready" ? load.records.filter((video) => video.viewingCopy?.state === "processing") : [];
  const change = (video: SourceMediaAssetSummary) => {
    if (video.viewingCopy?.state === "ready") {
      const height = cards.current.get(video.id)?.getBoundingClientRect().height;
      setReady((previous) =>
        previous.heights.has(video.id)
          ? previous
          : { heights: new Map(previous.heights).set(video.id, height), news: video.id },
      );
    }
    updateRecords((current) =>
      // The read of one video does not know the search that found it.
      current.id === video.id
        ? refreshedSourceMediaAsset(current, { ...video, match: video.match ?? current.match })
        : current,
    );
  };
  /** Reads the whole record with its poster. It also carries a file that was replaced meanwhile. */
  const readVideo = async (assetId: string) => {
    try {
      const page = await listSourceMedia(await getIdToken(), {
        sourceId: VIDEO_BLOCK_SOURCE_ID,
        assetId,
        posters: true,
      });
      const video = page.records.find((record) => record.id === assetId);
      if (!video) return;
      const poster = page.posters?.find((item) => item.assetId === assetId);
      if (poster)
        setPosters((previous) => new Map(previous).set(assetId, { ...poster, fileVersion: video.fileVersion }));
      change(video);
    } catch {
      /* A ready video can be chosen without its poster, and the next status read tries a replaced file again. */
    }
  };
  const onStatus = ({ records }: SourceMediaStatusPage) => {
    const statuses = new Map(records.map((status) => [status.id, status]));
    for (const video of pending) {
      const status = statuses.get(video.id);
      if (!status) continue;
      const sameFile = sourceMediaStatusMatches(video, status);
      if (sameFile && status.viewingCopy?.state === "processing") continue;
      if (sameFile) change({ ...video, viewingCopy: status.viewingCopy });
      void readVideo(video.id);
    }
  };
  useMediaProcessingPoll(
    scope,
    VIDEO_BLOCK_SOURCE_ID,
    pending.map((video) => video.id),
    getIdToken,
    onStatus,
    undefined,
    !enabled || (load.status === "ready" && load.updating),
  );
  // A ready video whose file is replaced is processed again, and is news again when that ends.
  // The news also ends when its video leaves the list.
  const records = load.status === "ready" ? load.records : null;
  useEffect(() => {
    if (!records) return;
    const states = new Map(records.map((video) => [video.id, video.viewingCopy?.state]));
    setReady((previous) => {
      const heights = new Map([...previous.heights].filter(([id]) => states.get(id) !== "processing"));
      const news = previous.news && states.get(previous.news) === "ready" ? previous.news : undefined;
      return heights.size === previous.heights.size && news === previous.news ? previous : { heights, news };
    });
  }, [records]);
  // A kept height is right for one window width only.
  const anyReady = ready.heights.size > 0;
  useEffect(() => {
    if (!anyReady) return;
    const release = () =>
      setReady((previous) => ({
        ...previous,
        heights: new Map([...previous.heights.keys()].map((id) => [id, undefined] as const)),
      }));
    window.addEventListener("resize", release);
    return () => window.removeEventListener("resize", release);
  }, [anyReady]);
  const cardRef = (id: string) => (card: HTMLElement | null) => {
    if (card) cards.current.set(id, card);
    else cards.current.delete(id);
  };
  return { ready, readPosters: posters, cardRef };
}

function useVideoList(shell: Shell, enabled: boolean, canUpload: boolean) {
  const userId = shell?.user.uid ?? "";
  const canFilterUploader = Boolean(shell?.principal && hasCapability(shell.principal, "users.view"));
  const [query, setQuery] = useState<VideoMediaLocationQuery>(DEFAULT_VIDEO_MEDIA_QUERY);
  const [view, setView] = useState<string>();
  const searchDraft = useRef(query.q);
  const searchId = useId();
  const [tagInput, setTagInput] = useState("");
  const [tagError, setTagError] = useState("");
  const key = JSON.stringify(query);
  const cursors = useCursors(key);
  const list = usePageLoad(
    `${key}:${cursors.cursor ?? ""}`,
    async () => {
      const token = await shell!.getIdToken!();
      return listSourceMedia(token, {
        ...videoListRequest(query, {
          sourceId: VIDEO_BLOCK_SOURCE_ID,
          cursor: cursors.cursor,
          uploader: canFilterUploader || query.by === userId ? query.by : undefined,
        }),
        posters: true,
      });
    },
    cursors.cursor,
    enabled && !!shell?.getIdToken,
  );
  // A video can finish after staff closed the upload window, so the window cannot report it here.
  const landed = useSyncExternalStore(subscribeUploadBatches, () => landedVideos(VIDEO_BLOCK_SOURCE_ID));
  const shownLanded = useRef(landed);
  useEffect(() => {
    if (landed > shownLanded.current) list.retry();
    shownLanded.current = landed;
  }, [landed]);
  const page = list.page;
  const records = list.load.status === "ready" ? list.load.records : [];
  const { ready, readPosters, cardRef } = useReadyVideos({
    shell,
    scope: `media-chooser:${key}:${cursors.cursor ?? ""}`,
    enabled,
    load: list.load,
    updateRecords: list.updateRecords,
  });
  const write = (next: VideoMediaLocationQuery) => {
    const q = next.q.normalize("NFKC").trim();
    if (q.length > 160) return false;
    setView(undefined);
    setQuery({ ...next, q });
    return true;
  };
  const apply = (next: VideoMediaLocationQuery, viewId?: string) => {
    searchDraft.current = next.q;
    setQuery(next);
    setView(viewId);
  };
  const toolbar = (
    <MediaToolbar
      configuration={{
        surface: "video",
        ...videoToolbarControls({
          query,
          selectedId: null,
          userId,
          syncKey: `${userId}:lead-media-picker`,
          locked: false,
          write,
          applySort: (sort) => write({ ...query, sort, q: searchDraft.current }),
          searchDraft,
          tag: { value: tagInput, error: tagError, onChange: setTagInput, onError: setTagError },
          tagOptions: [...new Set([query.tag ?? "", ...records.flatMap((video) => video.tags)].filter(Boolean))].slice(
            0,
            30,
          ),
          uploaderNames: new Map(
            canFilterUploader
              ? records.flatMap((video) =>
                  video.uploadedBy?.uid && video.uploadedBy.name?.trim()
                    ? [[video.uploadedBy.uid, video.uploadedBy.name] as const]
                    : [],
                )
              : [],
          ),
          onClearAll: () => apply(clearVideoFilterChips({ query, selectedId: null }).query),
          searchId,
        }),
        display: null,
        // A new video joins the list grey until its web copy is ready.
        upload: canUpload
          ? {
              buttonLabel: "Upload",
              accessibleLabel: "Upload videos",
              title: "Upload videos to the library",
              onUpload: () =>
                openUploadDialog({
                  videoSourceId: VIDEO_BLOCK_SOURCE_ID,
                  caller: { scope: "video", onUploaded: () => list.retry() },
                }),
            }
          : null,
        moreItems: [],
        shortcuts: null,
      }}
      savedViews={
        userId
          ? {
              userId,
              surface: `video:${VIDEO_BLOCK_SOURCE_ID}`,
              query: encodeVideoMediaLocation(query, null).toString(),
              currentViewId: view,
              onApply: (saved) => apply(parseVideoMediaLocation(saved.query).query, saved.id),
              onMissing: () => setView(undefined),
            }
          : undefined
      }
    />
  );
  const pager =
    page && (cursors.page > 1 || page.hasMore) ? (
      <MediaPaging
        mode="cursor"
        label="Video pages"
        page={cursors.page}
        isLastPage={!page.hasMore}
        loading={list.load.status === "ready" && (list.load.updating || !!list.load.error)}
        onFirst={cursors.first}
        onPrevious={cursors.previous}
        onNext={() => (page.hasMore && page.nextCursor ? cursors.next(page.nextCursor) : undefined)}
      />
    ) : null;
  /** The poster of the file on each card. Its address ends after some time, so the one that ends last wins. */
  const listed = new Map(page?.records.map((video) => [video.id, video.fileVersion]));
  const posters = new Map(
    records.flatMap(({ id, fileVersion }) => {
      const listPoster = page?.posters?.find((poster) => poster.assetId === id);
      const [poster] = [
        ...(listPoster ? [{ ...listPoster, fileVersion: listed.get(id) }] : []),
        ...(readPosters.has(id) ? [readPosters.get(id)!] : []),
      ]
        .filter((item) => item.fileVersion === fileVersion)
        .sort((a, b) => Date.parse(b.expiresAt) - Date.parse(a.expiresAt));
      return poster ? [[id, poster.url] as const] : [];
    }),
  );
  const notReady = records.filter((video) => videoUnavailableReason(video)).length;
  const hasMore = !!page?.hasMore;
  return {
    list,
    toolbar,
    pager,
    posters,
    ready,
    readyNews: records.find((video) => video.id === ready.news)?.name,
    cardRef,
    notReady,
    hasMore,
    restart: cursors.first,
    total: page?.total ?? null,
  };
}

/**
 * The card grid. A click, Enter or Space chooses one card, or with `many` adds the card to the
 * choice or takes it out. An unusable card cannot be chosen.
 */
function ChoiceGrid<T extends { id: string }>({
  label,
  load,
  chosen,
  onChoose,
  many,
  unavailable,
  renderTile,
  pager,
  hasMore,
  onRetry,
  onRestart,
}: {
  label: string;
  load: Load<T>;
  chosen: T | null;
  onChoose: (item: T | null) => void;
  many?: ManyChoice<T>;
  unavailable: (item: T) => string | null;
  renderTile: (
    item: T,
    tile: {
      tabbable: boolean;
      selected: boolean;
      choose: () => void;
      select: (checked: boolean, modifiers: { shiftKey: boolean }) => void;
    },
  ) => ReactNode;
  pager: ReactNode;
  /** A search page can come back empty while later pages still hold matches. */
  hasMore: boolean;
  onRetry: () => void;
  onRestart: () => void;
}) {
  if (load.status === "loading") return <LoadingIndicator label={`Loading ${label.toLowerCase()}`} />;
  if (load.status === "error")
    return (
      <InlineMessage tone="error">
        <span>{load.message}</span>
        <Button size="compact" onClick={load.restart ? onRestart : onRetry}>
          {load.restart ? "Return to first page" : "Try again"}
        </Button>
      </InlineMessage>
    );
  const choose = (item: T) => {
    if (unavailable(item)) return;
    if (many) many.onChange(toggleSelection(many.selection, item, { refuse: many.refuse }));
    else onChoose(item);
  };
  return (
    <>
      {load.error ? (
        // The page on screen stays; the failed request can run again, or a dead cursor restarts.
        <InlineMessage tone="error">
          <span>{load.error}</span>
          <Button size="compact" onClick={load.restart ? onRestart : onRetry}>
            {load.restart ? "Return to first page" : "Try again"}
          </Button>
        </InlineMessage>
      ) : null}
      {load.records.length === 0 ? (
        hasMore ? (
          <EmptyState title="Search continues" description={`Choose Next to check more ${label.toLowerCase()}.`} />
        ) : (
          <EmptyState title={`No ${label.toLowerCase()} match`} />
        )
      ) : (
        <MediaGrid<T>
          className="media-chooser-grid"
          label={label}
          items={load.records}
          selection={many?.selection ?? { items: chosen ? [chosen] : [], anchor: chosen?.id ?? null, error: "" }}
          rules={{ refuse: many?.refuse, accepts: (item) => !unavailable(item) }}
          onSelectionChange={(next) => {
            if (many) return many.onChange(next);
            // One choice: the card the key or click was for. Ctrl+A names no card, so the choice stays.
            const target = next.items.find((item) => item.id === next.anchor);
            onChoose(target ?? (next.items.some((item) => item.id === chosen?.id) ? chosen : null));
          }}
          onOpen={choose}
          renderItem={(item, context) =>
            renderTile(item, {
              tabbable: context.tabbable,
              selected: context.selected,
              choose: () => choose(item),
              select: many ? context.onSelectChange : () => choose(item),
            })
          }
        />
      )}
      {pager}
    </>
  );
}

interface ManyChoice<T extends { id: string }> {
  selection: MediaSelection<T>;
  refuse?: SelectionRules<T>["refuse"];
  onChange: (selection: MediaSelection<T>) => void;
}

function ResultLine({ type, total, notReady }: { type: MediaChoiceType; total: number | null; notReady: number }) {
  const noun = TYPE_LABEL[type].one;
  const count = total === null ? null : `${total.toLocaleString("en-US")} ${noun}${total === 1 ? "" : "s"}`;
  const waiting =
    notReady > 0 ? `${notReady} on this page ${notReady === 1 ? "is" : "are"} not ready to use yet` : null;
  const text = [count, waiting].filter(Boolean).join(" · ");
  return <p className="media-chooser-result-line">{text}</p>;
}

function ChooserSession({
  open,
  title,
  description,
  confirmLabel,
  types,
  initialType = types[0],
  currentId,
  loadMedia,
  categories = [],
  onClose,
  onChoose,
  onChooseMany,
  refuseChoice,
}: {
  open: boolean;
  title: string;
  /** Where the choice goes, for example "For Profile photo." */
  description?: string;
  confirmLabel: string;
  types: readonly MediaChoiceType[];
  initialType?: MediaChoiceType;
  /** The item the caller holds now; it starts selected when it is on the page. */
  currentId?: string;
  /** The images and PDFs list; required when types include "image" or "document". */
  loadMedia?: MediaChooserLoader;
  categories?: readonly MediaCategoryDefinition[];
  onClose: () => void;
  onChoose?: (choice: MediaChoice) => void;
  /** Lets staff choose several images. They come back in the order in which staff chose them. */
  onChooseMany?: (images: readonly MediaAssetSummary[]) => void;
  refuseChoice?: SelectionRules<MediaAssetSummary>["refuse"];
}) {
  const shell = useOptionalShell();
  const overlayOwner = useOverlayOwner();
  const workspace = useEditorWorkspaceView();
  const workspaceKind = workspace?.kind;
  const retainPane = workspace?.retainPane;
  // An open chooser keeps the editor's Details pane open when the layout moves between phone and
  // desktop, so the pane does not close under it.
  useEffect(
    () => (open && workspaceKind && retainPane ? retainPane("details") : undefined),
    [open, workspaceKind, retainPane],
  );
  const userId = shell?.user.uid ?? "";
  const selectedId = useId();
  const [type, setType] = useState<MediaChoiceType>(initialType);
  const [chosen, setChosen] = useState<MediaChoice | null>(null);
  const [picked, setPicked] = useState<MediaSelection<MediaAssetSummary>>(emptySelection);
  const canUpload = Boolean(shell?.principal && canUploadMedia(shell.principal));
  const kind: LibraryKind = type === "document" ? "document" : "image";
  const library = useLibraryList(loadMedia, kind, open && type !== "video");
  const videos = useVideoList(shell, open && type === "video", canUpload);

  const shown = type === "video" ? videos.list.load : library.list.load;
  // The caller's current item starts selected once, when its page first shows it.
  const currentShown = useRef(false);
  useEffect(() => {
    if (currentShown.current || !currentId || shown.status !== "ready") return;
    const record = (shown.records as readonly (MediaAssetSummary | SourceMediaAssetSummary)[]).find(
      (item) => item.id === currentId,
    );
    if (!record) return;
    currentShown.current = true;
    // A current video without a usable web copy is shown but not chosen, as for a click.
    if (type === "video" && videoUnavailableReason(record as SourceMediaAssetSummary)) return;
    setChosen((previous) => previous ?? ({ type, asset: record } as MediaChoice));
  }, [currentId, shown, type]);
  const favoriteRefs: MediaFavoriteRef[] =
    shown.status !== "ready"
      ? []
      : type !== "video"
        ? shown.records.map((asset) => ({ backend: "r2", id: asset.id }))
        : (shown.records as SourceMediaAssetSummary[]).map((asset) => ({
            backend: "s3",
            sourceId: asset.sourceId,
            id: asset.id,
          }));
  const favorites = useMediaFavorites(userId, favoriteRefs, shell?.getIdToken ?? noToken);
  const categoryLabel = (id: string) => categories.find((category) => category.id === id)?.label ?? id;
  // The picker card menu has Add to favorites and Select; library actions stay in the library.
  const tileProps = (
    ref: MediaFavoriteRef,
    name: string,
    selected: boolean,
    choose: () => void,
    select: (checked: boolean, modifiers: { shiftKey: boolean }) => void,
  ) => ({
    favorite: favorites.value(ref),
    favoritePending: favorites.pending(ref),
    selected,
    selectionMode: false,
    canDelete: false,
    actionOverride: mediaTileActions({
      surface: ref.backend === "r2" ? "images" : "video",
      name,
      favorite: favorites.value(ref) === true,
      available: true,
      selected,
      canDelete: false,
    }).filter((action) => action.id === "favorite" || action.id === "select"),
    onAction: (id: string) => {
      if (id === "favorite") void favorites.toggle(ref);
      else if (id === "select") choose();
    },
    onOpen: choose,
    onSelectChange: select,
  });

  // An upload made here comes back chosen: the first uploaded item is selected in the refreshed list.
  const uploadToLibrary = () =>
    openUploadDialog({
      caller: {
        scope: kind,
        onUploaded: (assets) => {
          if (onChooseMany) setPicked((current) => changeSelection(current, assets, true, { refuse: refuseChoice }));
          else if (assets[0]) setChosen({ type: kind, asset: assets[0] });
          library.list.retry();
        },
      },
    });
  const imageToolbar = (
    <MediaToolbar
      pickerKind={kind}
      mayUpload={canUpload}
      onUpload={uploadToLibrary}
      state={library.location}
      onStateChange={(next) => library.setLocation({ ...next, view: undefined })}
      result={library.list.page}
      categoryLabel={categoryLabel}
      categoryIds={categories.filter((category) => category.active).map((category) => category.id)}
      display={DEFAULT_MEDIA_DISPLAY}
      onDisplayChange={() => {}}
      onDisplayReset={() => {}}
      savedViews={
        userId
          ? {
              userId,
              surface: "images",
              query: encodeMediaLocation({ ...library.location.query, page: 1 }, null).toString(),
              currentViewId: library.location.view,
              onApply: (view) =>
                library.setLocation({
                  query: { ...parseMediaLocation(view.query).query, kinds: [kind], page: 1 },
                  selectedId: null,
                  view: view.id,
                }),
              onMissing: () => library.setLocation((current) => ({ ...current, view: undefined })),
            }
          : undefined
      }
    />
  );

  // Rendered outside the caller's form and layout, so a record form never sees its submits and a
  // pane that changes between phone and desktop layouts keeps the dialog, its search and focus.
  return (
    <RetainedEditorHost target={overlayOwner ?? document.body} overlayOwner={overlayOwner} associateForm={false}>
      <ComponentEditorDialog
        open={open}
        onClose={onClose}
        title={title}
        description={description}
        className="media-chooser-dialog"
        footerNote={null}
        closeLabel="Cancel"
        headerActions={
          types.length > 1 ? (
            <SegmentedControl<MediaChoiceType>
              label="Media type"
              value={type}
              onChange={(next) => {
                setType(next);
                setChosen(null);
              }}
              options={types.map((value) => ({
                value,
                label: TYPE_LABEL[value].plural,
                icon: value === "document" ? "file" : value,
              }))}
            />
          ) : null
        }
        footerActions={
          <>
            <p className="media-chooser-selected" id={selectedId} aria-live="polite">
              {picked.items.length > 1
                ? `${countImages(picked.items.length)} selected`
                : (picked.items[0] ?? chosen?.asset)
                  ? `Selected: ${(picked.items[0] ?? chosen!.asset).name}`
                  : "Nothing selected"}
              {chosen ? <span>{fileLabel(chosen)}</span> : null}
              {picked.error ? <span className="warning-text"> · {picked.error}</span> : null}
            </p>
            <Button
              variant="primary"
              disabled={onChooseMany ? picked.items.length === 0 : !chosen}
              aria-describedby={selectedId}
              onClick={() => {
                if (onChooseMany) onChooseMany(picked.items);
                else if (chosen) onChoose?.(chosen);
                onClose();
              }}
            >
              {picked.items.length > 0 ? `Add ${countImages(picked.items.length)}` : confirmLabel}
            </Button>
          </>
        }
        body={
          // The toolbar's search and popovers are forms. Their submits stop here, so they never
          // reach the post editor's form around this dialog and save the post.
          <div
            className="media-chooser-body"
            onSubmit={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
          >
            {type === "video" ? videos.toolbar : imageToolbar}
            <ResultLine
              type={type}
              total={type === "video" ? videos.total : library.total}
              notReady={type === "video" ? videos.notReady : 0}
            />
            <p className="sr-only" role="status">
              {type === "video" && videos.readyNews ? `${videos.readyNews}: ${READY_NOTE}` : ""}
            </p>
            <div className="media-chooser-content">
              {favorites.loadError || favorites.saveError ? (
                <InlineMessage tone="error" title="Favorites need attention">
                  <span>{favorites.loadError || favorites.saveError}</span>
                  {favorites.loadError ? (
                    <Button size="compact" disabled={favorites.retryDisabled} onClick={favorites.retry}>
                      Try again
                    </Button>
                  ) : null}
                </InlineMessage>
              ) : null}
              {type !== "video" ? (
                <ChoiceGrid<MediaAssetSummary>
                  label={TYPE_LABEL[kind].plural}
                  load={library.list.load}
                  chosen={chosen?.type === kind ? chosen.asset : null}
                  onChoose={(asset) => setChosen(asset ? { type: kind, asset } : null)}
                  many={onChooseMany ? { selection: picked, refuse: refuseChoice, onChange: setPicked } : undefined}
                  unavailable={() => null}
                  pager={library.pager}
                  hasMore={library.hasMore}
                  onRetry={library.list.retry}
                  onRestart={library.restart}
                  renderTile={(asset, tile) => (
                    <MediaTile
                      surface="images"
                      asset={asset}
                      fields={DEFAULT_MEDIA_DISPLAY.fields}
                      categoryLabel={categoryLabel}
                      tabbable={tile.tabbable}
                      {...tileProps(
                        { backend: "r2", id: asset.id },
                        asset.name,
                        tile.selected,
                        tile.choose,
                        tile.select,
                      )}
                    />
                  )}
                />
              ) : (
                <ChoiceGrid<SourceMediaAssetSummary>
                  label="Videos"
                  load={videos.list.load}
                  chosen={chosen?.type === "video" ? chosen.asset : null}
                  onChoose={(asset) => setChosen(asset ? { type: "video", asset } : null)}
                  unavailable={videoUnavailableReason}
                  pager={videos.pager}
                  hasMore={videos.hasMore}
                  onRetry={videos.list.retry}
                  onRestart={videos.restart}
                  renderTile={(asset, tile) => {
                    const poster = videos.posters.get(asset.id);
                    return (
                      <MediaTile
                        surface="video"
                        asset={asset}
                        thumbnail={
                          poster ? (
                            <img src={poster} alt="" loading="lazy" decoding="async" />
                          ) : (
                            <span className="media-tile-placeholder">
                              <Icon name="video" />
                            </span>
                          )
                        }
                        unavailableReason={videoUnavailableReason(asset) ?? undefined}
                        readyNote={videos.ready.heights.has(asset.id) ? READY_NOTE : undefined}
                        cardRef={videos.cardRef(asset.id)}
                        style={{ minBlockSize: videos.ready.heights.get(asset.id) }}
                        showUploaderFilter={false}
                        tabbable={tile.tabbable}
                        {...tileProps(
                          { backend: "s3", sourceId: asset.sourceId, id: asset.id },
                          asset.name,
                          tile.selected,
                          tile.choose,
                          tile.select,
                        )}
                      />
                    );
                  }}
                />
              )}
            </div>
          </div>
        }
      />
    </RetainedEditorHost>
  );
}

type MediaChooserProps = Parameters<typeof ChooserSession>[0];

/** Each opening starts a new session: first page, the caller's type, nothing chosen. */
export function MediaChooserDialog(props: MediaChooserProps) {
  // Set during render, so the closed session never renders open again with its old page.
  const [session, setSession] = useState({ open: props.open, key: 0 });
  if (session.open !== props.open) setSession({ open: props.open, key: props.open ? session.key + 1 : session.key });
  return <ChooserSession key={session.key} {...props} />;
}
