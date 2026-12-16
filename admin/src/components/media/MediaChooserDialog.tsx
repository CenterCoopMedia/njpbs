// "Choose lead media" (#1490, piece 13): one dialog that picks a library image or video. It is
// built from the library's own parts: the same toolbar (search, filter, sort and saved views),
// grid and cards. A choice only edits the caller's draft; nothing is saved here.
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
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
import { DEFAULT_MEDIA_DISPLAY } from "../../lib/media-display";
import { hasCapability } from "../../../../packages/content-core/src/rbac";
import { VIDEO_BLOCK_SOURCE_ID } from "../../../../packages/content-core/src/video-block";
import { listSourceMedia, type SourceMediaAssetSummary } from "../../lib/source-media";
import { useMediaFavorites } from "../../lib/use-media-favorites";
import { useOptionalShell } from "../../routes/ShellContext";
import { ComponentEditorDialog } from "../ComponentEditorDialog";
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

export type MediaChoiceType = "image" | "video";
export type MediaChoice =
  { type: "image"; asset: MediaAssetSummary } | { type: "video"; asset: SourceMediaAssetSummary };
export type MediaChooserLoader = (query: MediaListQuery) => Promise<ListMediaResponse>;

type Shell = ReturnType<typeof useOptionalShell>;
const noToken = async () => null;
const IMAGE_QUERY: MediaListQuery = { ...DEFAULT_MEDIA_QUERY, kinds: ["image"] };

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

type Load<T> =
  | { status: "loading" }
  | { status: "error"; message: string; restart: boolean }
  | { status: "ready"; records: readonly T[]; updating: boolean; error?: string };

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
        const message = error instanceof Error ? error.message : "The media library could not be loaded.";
        setLoad((previous) =>
          previous.status === "ready"
            ? { ...previous, updating: false, error: message }
            : { status: "error", message, restart: continuationRestartRequired(cursor, error) },
        );
      });
    return () => {
      current = false;
    };
  }, [key, cursor, attempt, enabled]);
  return { load, page, retry: () => setAttempt((value) => value + 1) };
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

function useImageList(loadMedia: MediaChooserLoader | undefined, enabled: boolean) {
  const [location, setLocation] = useState<MediaLocationState>({ query: IMAGE_QUERY, selectedId: null });
  const query: MediaListQuery = { ...location.query, kinds: ["image"] };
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
  const updating = list.load.status === "ready" && list.load.updating;
  let pager: ReactNode = null;
  if (result && ready && result.paging === "cursor" && (cursors.page > 1 || result.nextCursor))
    pager = (
      <MediaPaging
        mode="cursor"
        label="Image pages"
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
        label="Image pages"
        page={result.page}
        pageCount={result.pageCount}
        loading={updating}
        onPage={(page) => setLocation((current) => ({ ...current, query: { ...current.query, page } }))}
      />
    );
  return { location, setLocation, list, pager, restart: cursors.first, total: result?.total ?? null };
}

function useVideoList(shell: Shell, enabled: boolean) {
  const userId = shell?.user.uid ?? "";
  const canFilterUploader = Boolean(shell?.principal && hasCapability(shell.principal, "users.view"));
  const [query, setQuery] = useState<VideoMediaLocationQuery>(DEFAULT_VIDEO_MEDIA_QUERY);
  const [view, setView] = useState<string>();
  const searchDraft = useRef(query.q);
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
  const page = list.page;
  const records = list.load.status === "ready" ? list.load.records : [];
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
          searchId: "media-chooser-video-search",
        }),
        display: null,
        upload: null,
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
              onResetFilters: () => apply(DEFAULT_VIDEO_MEDIA_QUERY),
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
        loading={list.load.status === "ready" && list.load.updating}
        onFirst={cursors.first}
        onPrevious={cursors.previous}
        onNext={() => (page.hasMore && page.nextCursor ? cursors.next(page.nextCursor) : undefined)}
      />
    ) : null;
  const posters = new Map((page?.posters ?? []).map((poster) => [poster.assetId, poster.url]));
  const notReady = records.filter((video) => videoUnavailableReason(video)).length;
  return { list, toolbar, pager, posters, notReady, restart: cursors.first, total: page?.total ?? null };
}

/** The card grid with one choice: a click, Enter or Space chooses; an unusable card cannot be chosen. */
function ChoiceGrid<T extends { id: string }>({
  label,
  load,
  chosen,
  onChoose,
  unavailable,
  renderTile,
  pager,
  onRetry,
  onRestart,
}: {
  label: string;
  load: Load<T>;
  chosen: T | null;
  onChoose: (item: T | null) => void;
  unavailable: (item: T) => string | null;
  renderTile: (item: T, tile: { tabbable: boolean; selected: boolean; choose: () => void }) => ReactNode;
  pager: ReactNode;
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
    if (!unavailable(item)) onChoose(item);
  };
  return (
    <>
      {load.error ? <InlineMessage tone="error">{load.error}</InlineMessage> : null}
      {load.records.length === 0 ? (
        <EmptyState title={`No ${label.toLowerCase()} match`} />
      ) : (
        <MediaGrid<T>
          className="media-chooser-grid"
          label={label}
          items={load.records}
          selection={{ items: chosen ? [chosen] : [], anchor: chosen?.id ?? null, error: "" }}
          rules={{ accepts: (item) => !unavailable(item) }}
          onSelectionChange={(next) => {
            const added = next.items.find((item) => item.id !== chosen?.id);
            onChoose(added ?? (next.items.some((item) => item.id === chosen?.id) ? chosen : null));
          }}
          onOpen={choose}
          renderItem={(item, context) =>
            renderTile(item, { tabbable: context.tabbable, selected: context.selected, choose: () => choose(item) })
          }
        />
      )}
      {pager}
    </>
  );
}

function ResultLine({ type, total, notReady }: { type: MediaChoiceType; total: number | null; notReady: number }) {
  const noun = type === "image" ? "image" : "video";
  const count = total === null ? null : `${total.toLocaleString("en-US")} ${noun}${total === 1 ? "" : "s"}`;
  const waiting =
    notReady > 0 ? `${notReady} on this page ${notReady === 1 ? "is" : "are"} not ready to use yet` : null;
  const text = [count, waiting].filter(Boolean).join(" · ");
  return text ? <p className="media-chooser-result-line">{text}</p> : null;
}

function ChooserSession({
  open,
  title,
  confirmLabel,
  types,
  initialType = types[0],
  loadMedia,
  categories = [],
  onClose,
  onChoose,
}: {
  open: boolean;
  title: string;
  confirmLabel: string;
  types: readonly MediaChoiceType[];
  initialType?: MediaChoiceType;
  /** The images list; required when types include "image". */
  loadMedia?: MediaChooserLoader;
  categories?: readonly MediaCategoryDefinition[];
  onClose: () => void;
  onChoose: (choice: MediaChoice) => void;
}) {
  const shell = useOptionalShell();
  const userId = shell?.user.uid ?? "";
  const selectedId = useId();
  const [type, setType] = useState<MediaChoiceType>(initialType);
  const [chosen, setChosen] = useState<MediaChoice | null>(null);
  const images = useImageList(loadMedia, open && type === "image");
  const videos = useVideoList(shell, open && type === "video");

  const shown = type === "image" ? images.list.load : videos.list.load;
  const favoriteRefs: MediaFavoriteRef[] =
    shown.status !== "ready"
      ? []
      : type === "image"
        ? shown.records.map((asset) => ({ backend: "r2", id: asset.id }))
        : (shown.records as SourceMediaAssetSummary[]).map((asset) => ({
            backend: "s3",
            sourceId: asset.sourceId,
            id: asset.id,
          }));
  const favorites = useMediaFavorites(userId, favoriteRefs, shell?.getIdToken ?? noToken);
  const categoryLabel = (id: string) => categories.find((category) => category.id === id)?.label ?? id;
  // The picker card menu has Add to favorites and Select; library actions stay in the library.
  const tileProps = (ref: MediaFavoriteRef, name: string, selected: boolean, choose: () => void) => ({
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
    onSelectChange: choose,
  });

  const imageToolbar = (
    <MediaToolbar
      pickerKind="image"
      state={images.location}
      onStateChange={(next) => images.setLocation({ ...next, view: undefined })}
      result={images.list.page}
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
              query: encodeMediaLocation({ ...images.location.query, page: 1 }, null).toString(),
              currentViewId: images.location.view,
              onApply: (view) =>
                images.setLocation({
                  query: { ...parseMediaLocation(view.query).query, kinds: ["image"], page: 1 },
                  selectedId: null,
                  view: view.id,
                }),
              onMissing: () => images.setLocation((current) => ({ ...current, view: undefined })),
              onResetFilters: () => images.setLocation({ query: IMAGE_QUERY, selectedId: null }),
            }
          : undefined
      }
    />
  );

  return (
    <ComponentEditorDialog
      open={open}
      onClose={onClose}
      title={title}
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
            options={[
              { value: "image", label: "Images", icon: "image" },
              { value: "video", label: "Videos", icon: "video" },
            ]}
          />
        ) : null
      }
      footerActions={
        <>
          <p className="media-chooser-selected" id={selectedId} aria-live="polite">
            {chosen ? `Selected: ${chosen.asset.name}` : "Nothing selected"}
          </p>
          <Button
            variant="primary"
            disabled={!chosen}
            aria-describedby={selectedId}
            onClick={() => {
              if (!chosen) return;
              onChoose(chosen);
              onClose();
            }}
          >
            {confirmLabel}
          </Button>
        </>
      }
      body={
        // The toolbar's search and popovers are forms. Their submits stop here, so they never
        // reach the post editor's form around this dialog and save the post.
        <div className="media-chooser-body" onSubmit={(event) => event.stopPropagation()}>
          {type === "image" ? imageToolbar : videos.toolbar}
          <ResultLine
            type={type}
            total={type === "image" ? images.total : videos.total}
            notReady={type === "video" ? videos.notReady : 0}
          />
          <div className="media-chooser-content">
            {type === "image" ? (
              <ChoiceGrid<MediaAssetSummary>
                label="Images"
                load={images.list.load}
                chosen={chosen?.type === "image" ? chosen.asset : null}
                onChoose={(asset) => setChosen(asset ? { type: "image", asset } : null)}
                unavailable={() => null}
                pager={images.pager}
                onRetry={images.list.retry}
                onRestart={images.restart}
                renderTile={(asset, tile) => (
                  <MediaTile
                    surface="images"
                    asset={asset}
                    fields={DEFAULT_MEDIA_DISPLAY.fields}
                    categoryLabel={categoryLabel}
                    tabbable={tile.tabbable}
                    {...tileProps({ backend: "r2", id: asset.id }, asset.name, tile.selected, tile.choose)}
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
                      showUploaderFilter={false}
                      tabbable={tile.tabbable}
                      {...tileProps(
                        { backend: "s3", sourceId: asset.sourceId, id: asset.id },
                        asset.name,
                        tile.selected,
                        tile.choose,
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
