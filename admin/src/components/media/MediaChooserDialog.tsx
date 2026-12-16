// "Choose lead media" (#1490, piece 13): one dialog that picks a library image or video for a
// post. It is built from the library's own parts: the same toolbar (search, filter, sort and
// saved views), grid and cards. A choice only edits the caller's draft; nothing is saved here.
import { useEffect, useId, useRef, useState } from "react";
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
import { listSourceMedia, type SourceMediaAssetSummary, type SourceMediaPage } from "../../lib/source-media";
import { useMediaFavorites } from "../../lib/use-media-favorites";
import { VIDEO_BLOCK_SOURCE_ID } from "../../../../packages/content-core/src/video-block";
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

export type MediaChooserLoader = (
  query: MediaListQuery,
  options?: { signal?: AbortSignal },
) => Promise<ListMediaResponse>;

const noToken = async () => null;

/** Why a video cannot lead a post yet, in plain words, or null when it can. */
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

interface Paging {
  key: string;
  cursor?: string;
  previous: (string | undefined)[];
}

function useCursorPaging(key: string) {
  const [paging, setPaging] = useState<Paging>({ key, previous: [] });
  const current = paging.key === key ? paging : { key, previous: [] as (string | undefined)[] };
  return {
    cursor: current.cursor,
    page: current.previous.length + 1,
    first: () => setPaging({ key, previous: [] }),
    previous: () => setPaging({ key, cursor: current.previous.at(-1), previous: current.previous.slice(0, -1) }),
    next: (cursor: string) => setPaging({ key, cursor, previous: [...current.previous, current.cursor] }),
  };
}

type Load<T> =
  | { status: "loading" }
  | { status: "error"; message: string; restart: boolean }
  | {
      status: "ready";
      records: readonly T[];
      nextCursor: string | null;
      updating: boolean;
      error?: string;
      result?: ListMediaResponse;
    };

/** One card grid with single choice: a click or Enter chooses; an unusable card cannot be chosen. */
function ChoiceGrid<T extends { id: string; name: string }>({
  label,
  load,
  chosen,
  onChoose,
  unavailable,
  renderTile,
  emptyTitle,
  paging,
  onRetry,
}: {
  label: string;
  load: Load<T>;
  chosen: T | null;
  onChoose: (item: T | null) => void;
  unavailable: (item: T) => string | null;
  renderTile: (item: T, tile: { tabbable: boolean; selected: boolean; onChoose: () => void }) => React.ReactNode;
  emptyTitle: string;
  paging: ReturnType<typeof useCursorPaging>;
  onRetry: () => void;
}) {
  if (load.status === "loading") return <LoadingIndicator label={`Loading ${label.toLowerCase()}`} />;
  if (load.status === "error")
    return (
      <InlineMessage tone="error">
        <span>{load.message}</span>
        <Button size="compact" onClick={load.restart ? paging.first : onRetry}>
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
        <EmptyState title={emptyTitle} />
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
            renderTile(item, { tabbable: context.tabbable, selected: context.selected, onChoose: () => choose(item) })
          }
        />
      )}
      {paging.page > 1 || load.nextCursor ? (
        <MediaPaging
          mode="cursor"
          label={`${label} pages`}
          page={paging.page}
          isLastPage={!load.nextCursor}
          loading={load.updating}
          onFirst={paging.first}
          onPrevious={paging.previous}
          onNext={() => (load.nextCursor ? paging.next(load.nextCursor) : undefined)}
        />
      ) : null}
    </>
  );
}

function useListLoad<T>(
  key: string,
  run: () => Promise<{ records: readonly T[]; nextCursor: string | null; result?: ListMediaResponse }>,
  cursor: string | undefined,
  enabled: boolean,
) {
  const [attempt, setAttempt] = useState(0);
  const [load, setLoad] = useState<Load<T>>({ status: "loading" });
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
      .then((page) => {
        if (current) setLoad({ status: "ready", ...page, updating: false });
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
  return { load, retry: () => setAttempt((value) => value + 1) };
}

export function MediaChooserDialog({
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
  const getIdToken = shell?.getIdToken;
  const footerId = useId();
  const [type, setType] = useState<MediaChoiceType>(initialType);
  const [chosen, setChosen] = useState<MediaChoice | null>(null);
  useEffect(() => {
    if (!open) return;
    setType(initialType);
    setChosen(null);
  }, [open, initialType]);

  // Images: the library's query, held here instead of in the URL; the kind stays images.
  const [imageLocation, setImageLocation] = useState<MediaLocationState>({
    query: { ...DEFAULT_MEDIA_QUERY, kinds: ["image"] },
    selectedId: null,
  });
  const imageQuery = { ...imageLocation.query, kinds: ["image" as const], page: 1 };
  const imageKey = JSON.stringify(imageQuery);
  const imagePaging = useCursorPaging(imageKey);
  const images = useListLoad<MediaAssetSummary>(
    imageKey,
    async () => {
      const result = await loadMedia!({ ...imageQuery, page: imagePaging.page, cursor: imagePaging.cursor });
      return {
        records: result.records,
        nextCursor: result.paging === "cursor" ? (result.nextCursor ?? null) : null,
        result,
      };
    },
    imagePaging.cursor,
    open && type === "image" && !!loadMedia,
  );

  // Videos: every video in the library, with the Videos tab's query rules.
  const canFilterUploader = Boolean(shell?.principal && hasCapability(shell.principal, "users.view"));
  const [videoQuery, setVideoQuery] = useState<VideoMediaLocationQuery>(DEFAULT_VIDEO_MEDIA_QUERY);
  const [videoView, setVideoView] = useState<string>();
  const videoSearchDraft = useRef(videoQuery.q);
  const [tagInput, setTagInput] = useState("");
  const [tagError, setTagError] = useState("");
  const videoKey = JSON.stringify(videoQuery);
  const videoPaging = useCursorPaging(videoKey);
  const [posters, setPosters] = useState<ReadonlyMap<string, string>>(new Map());
  const videos = useListLoad<SourceMediaAssetSummary>(
    videoKey,
    async () => {
      const token = await getIdToken!();
      const page: SourceMediaPage = await listSourceMedia(token, {
        ...videoListRequest(videoQuery, {
          sourceId: VIDEO_BLOCK_SOURCE_ID,
          cursor: videoPaging.cursor,
          uploader: canFilterUploader || videoQuery.by === userId ? videoQuery.by : undefined,
        }),
        posters: true,
      });
      setPosters(new Map((page.posters ?? []).map((poster) => [poster.assetId, poster.url])));
      return { records: page.records, nextCursor: page.hasMore ? page.nextCursor : null };
    },
    videoPaging.cursor,
    open && type === "video" && !!getIdToken,
  );
  const writeVideoQuery = (next: VideoMediaLocationQuery) => {
    const q = next.q.normalize("NFKC").trim();
    if (q.length > 160) return false;
    setVideoView(undefined);
    setVideoQuery({ ...next, q });
    return true;
  };

  const records = type === "image" ? images.load : videos.load;
  const favoriteRefs: MediaFavoriteRef[] =
    records.status !== "ready"
      ? []
      : type === "image"
        ? (records.records as MediaAssetSummary[]).map((asset) => ({ backend: "r2", id: asset.id }))
        : (records.records as SourceMediaAssetSummary[]).map((asset) => ({
            backend: "s3",
            sourceId: asset.sourceId,
            id: asset.id,
          }));
  const favorites = useMediaFavorites(userId, favoriteRefs, getIdToken ?? noToken);
  const categoryLabel = (id: string) => categories.find((category) => category.id === id)?.label ?? id;
  const pickerActions = (ref: MediaFavoriteRef, surface: "images" | "video", name: string, selected: boolean) =>
    mediaTileActions({
      surface,
      name,
      favorite: favorites.value(ref) === true,
      available: true,
      selected,
      canDelete: false,
    }).filter((action) => action.id === "favorite" || action.id === "select");
  const tileAction = (ref: MediaFavoriteRef, onChoice: () => void) => (id: string) => {
    if (id === "favorite") void favorites.toggle(ref);
    else if (id === "select") onChoice();
  };

  const confirm = () => {
    if (!chosen) return;
    onChoose(chosen);
    onClose();
  };
  const switchType = (next: MediaChoiceType) => {
    setType(next);
    setChosen(null);
  };

  const toolbar =
    type === "image" ? (
      <MediaToolbar
        pickerKind="image"
        state={imageLocation}
        onStateChange={(next) => setImageLocation({ ...next, view: undefined })}
        result={images.load.status === "ready" ? (images.load.result ?? null) : null}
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
                query: encodeMediaLocation({ ...imageLocation.query, page: 1 }, null).toString(),
                currentViewId: imageLocation.view,
                onApply: (view) => {
                  const saved = parseMediaLocation(view.query);
                  setImageLocation({
                    query: { ...saved.query, kinds: ["image"], page: 1 },
                    selectedId: null,
                    view: view.id,
                  });
                },
                onMissing: () => setImageLocation((current) => ({ ...current, view: undefined })),
                onResetFilters: () =>
                  setImageLocation({ query: { ...DEFAULT_MEDIA_QUERY, kinds: ["image"] }, selectedId: null }),
              }
            : undefined
        }
      />
    ) : (
      <MediaToolbar
        configuration={{
          surface: "video",
          ...videoToolbarControls({
            query: videoQuery,
            selectedId: null,
            userId,
            syncKey: `${userId}:picker`,
            locked: false,
            write: writeVideoQuery,
            applySort: (sort) => writeVideoQuery({ ...videoQuery, sort, q: videoSearchDraft.current }),
            searchDraft: videoSearchDraft,
            tag: { value: tagInput, error: tagError, onChange: setTagInput, onError: setTagError },
            tagOptions: [
              ...new Set(
                [
                  videoQuery.tag,
                  ...(videos.load.status === "ready" ? videos.load.records.flatMap((video) => video.tags) : []),
                ].filter((tag): tag is string => Boolean(tag)),
              ),
            ].slice(0, 30),
            uploaderNames: new Map(
              canFilterUploader && videos.load.status === "ready"
                ? videos.load.records.flatMap((video) =>
                    video.uploadedBy?.uid && video.uploadedBy.name?.trim()
                      ? [[video.uploadedBy.uid, video.uploadedBy.name] as const]
                      : [],
                  )
                : [],
            ),
            onClearAll: () => {
              videoSearchDraft.current = "";
              writeVideoQuery(clearVideoFilterChips({ query: videoQuery, selectedId: null }).query);
            },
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
                query: encodeVideoMediaLocation(videoQuery, null).toString(),
                currentViewId: videoView,
                onApply: (view) => {
                  const saved = parseVideoMediaLocation(view.query).query;
                  videoSearchDraft.current = saved.q;
                  setVideoQuery(saved);
                  setVideoView(view.id);
                },
                onMissing: () => setVideoView(undefined),
                onResetFilters: () => {
                  videoSearchDraft.current = "";
                  setVideoQuery(DEFAULT_VIDEO_MEDIA_QUERY);
                  setVideoView(undefined);
                },
              }
            : undefined
        }
      />
    );

  const notReady =
    videos.load.status === "ready" ? videos.load.records.filter((video) => videoUnavailableReason(video)).length : 0;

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
            onChange={switchType}
            options={[
              { value: "image", label: "Images", icon: "image" },
              { value: "video", label: "Videos", icon: "video" },
            ]}
          />
        ) : null
      }
      footerActions={
        <>
          <p className="media-chooser-selected" id={footerId} aria-live="polite">
            {chosen ? `Selected: ${chosen.asset.name}` : "Nothing selected"}
          </p>
          <Button variant="primary" disabled={!chosen} aria-describedby={footerId} onClick={confirm}>
            {confirmLabel}
          </Button>
        </>
      }
      body={
        <div className="media-chooser-body">
          {toolbar}
          {type === "video" && videos.load.status === "ready" && notReady > 0 ? (
            <p className="media-chooser-result-line">
              {notReady === 1
                ? "1 video on this page is not ready to use yet."
                : `${notReady} videos on this page are not ready to use yet.`}
            </p>
          ) : null}
          {type === "image" ? (
            <ChoiceGrid<MediaAssetSummary>
              label="Images"
              load={images.load}
              chosen={chosen?.type === "image" ? chosen.asset : null}
              onChoose={(asset) => setChosen(asset ? { type: "image", asset } : null)}
              unavailable={() => null}
              emptyTitle="No images match"
              paging={imagePaging}
              onRetry={images.retry}
              renderTile={(asset, tile) => {
                const ref: MediaFavoriteRef = { backend: "r2", id: asset.id };
                return (
                  <MediaTile
                    surface="images"
                    asset={asset}
                    fields={DEFAULT_MEDIA_DISPLAY.fields}
                    categoryLabel={categoryLabel}
                    favorite={favorites.value(ref)}
                    favoritePending={favorites.pending(ref)}
                    selected={tile.selected}
                    selectionMode={false}
                    tabbable={tile.tabbable}
                    canDelete={false}
                    actionOverride={pickerActions(ref, "images", asset.name, tile.selected)}
                    onAction={tileAction(ref, tile.onChoose)}
                    onOpen={tile.onChoose}
                    onSelectChange={tile.onChoose}
                  />
                );
              }}
            />
          ) : (
            <ChoiceGrid<SourceMediaAssetSummary>
              label="Videos"
              load={videos.load}
              chosen={chosen?.type === "video" ? chosen.asset : null}
              onChoose={(asset) => setChosen(asset ? { type: "video", asset } : null)}
              unavailable={videoUnavailableReason}
              emptyTitle="No videos match"
              paging={videoPaging}
              onRetry={videos.retry}
              renderTile={(asset, tile) => {
                const ref: MediaFavoriteRef = { backend: "s3", sourceId: asset.sourceId, id: asset.id };
                const poster = posters.get(asset.id);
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
                    favorite={favorites.value(ref)}
                    favoritePending={favorites.pending(ref)}
                    selected={tile.selected}
                    selectionMode={false}
                    tabbable={tile.tabbable}
                    canDelete={false}
                    actionOverride={pickerActions(ref, "video", asset.name, tile.selected)}
                    onAction={tileAction(ref, tile.onChoose)}
                    onOpen={tile.onChoose}
                    onSelectChange={tile.onChoose}
                  />
                );
              }}
            />
          )}
        </div>
      }
    />
  );
}
