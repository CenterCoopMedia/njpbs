import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import { canUseAudioLibrary, canUseMediaLibrary } from "../../lib/access";
import { HttpError } from "../../lib/functions";
import { mediaImagesPath, mediaVideosPath, mediaVoiceoversPath } from "../../lib/routes";
import { searchMedia, type MediaSearchRecord, type MediaSearchSource } from "../../lib/source-media";
import { Icon, type IconName } from "../ui/Icon";
import { Button } from "../ui/Primitives";
import { SegmentedControl } from "../ui/SegmentedControl";
import "./MediaSearchAll.css";

/** The most hits each kind shows. The tab itself lists the rest. */
export const MEDIA_SEARCH_ALL_HITS = 5;
const PRIMARY_VIDEO_SOURCE = "video-library";

export type MediaSearchAllKind = "images" | "videos" | "audio";
type KindFilter = "all" | MediaSearchAllKind;

type KindState =
  | { status: "loading" }
  | { status: "ready"; hits: MediaSearchRecord[]; sources: MediaSearchSource[] }
  | { status: "error" }
  | { status: "hidden" };

const KIND_LABELS: Record<MediaSearchAllKind, string> = { images: "Images", videos: "Videos", audio: "Audio" };
const KIND_ORDER: readonly MediaSearchAllKind[] = ["images", "videos", "audio"];
const SEARCHED_KINDS: Record<MediaSearchAllKind, MediaSearchRecord["kind"][]> = {
  images: ["image", "document"],
  videos: ["video"],
  audio: ["audio"],
};
const EMPTY_MESSAGES: Record<MediaSearchAllKind, string> = {
  images: "No images or documents match.",
  videos: "No videos match.",
  audio: "No audio matches.",
};
const RECORD_LABELS: Record<MediaSearchRecord["kind"], { label: string; icon: IconName }> = {
  image: { label: "Image", icon: "image" },
  document: { label: "Document", icon: "file" },
  audio: { label: "Audio", icon: "microphone" },
  video: { label: "Video", icon: "video" },
};
const FIELD_LABELS: Record<string, string> = {
  name: "name",
  tags: "tags",
  altText: "alt text",
  description: "description",
  originalName: "file name",
  credit: "credit",
  license: "license",
  categories: "categories",
  id: "asset ID",
  voiceover: "voiceover details",
};
const listFormat = new Intl.ListFormat("en-US", { type: "conjunction" });

export interface MediaSearchAllProps {
  /** The applied search from the URL. It already waits for the search field's typing pause. */
  query: string;
  principal: Parameters<typeof canUseMediaLibrary>[0] | null;
  getIdToken: () => Promise<string>;
}

// The link holds only the search and the item. The item's tab opens `asset` by its ID, so the
// item opens even when it is not on the tab's current page.
function hitPath({ id, kind, sourceId }: MediaSearchRecord, q: string): string {
  const path =
    kind === "video"
      ? mediaVideosPath(sourceId === PRIMARY_VIDEO_SOURCE ? undefined : sourceId)
      : kind === "audio"
        ? mediaVoiceoversPath()
        : mediaImagesPath();
  return `${path}?${new URLSearchParams({ q, asset: id })}`;
}

// Short enough for the kind's title row. The coverage list names every source.
function failureMessage(state: KindState): string | null {
  if (state.status === "error") return "Not searched";
  if (state.status !== "ready") return null;
  const failed = state.sources.filter((source) => source.status === "unavailable");
  if (failed.length === 0) return null;
  return failed.length === 1 ? `${failed[0].label} not searched` : `${failed.length} sources not searched`;
}

// The "All media" results under a media tab's search box. One search (cmsSearchMedia) covers
// images, documents, videos and audio. Each kind loads, fails and retries on its own, and each
// hit opens the item on its own tab with the same search.
export function MediaSearchAll({ getIdToken, principal, query }: MediaSearchAllProps) {
  const headingId = useId();
  const q = query.trim();
  const mayUseImages = Boolean(principal && canUseMediaLibrary(principal));
  const mayUseAudio = Boolean(principal && canUseAudioLibrary(principal));
  // A new token callback on each parent render must not restart the search.
  const tokenRef = useRef(getIdToken);
  tokenRef.current = getIdToken;
  const searchRef = useRef<AbortSignal | null>(null);
  const [filter, setFilter] = useState<KindFilter>("all");
  const [results, setResults] = useState<Record<MediaSearchAllKind, KindState>>(() => ({
    images: { status: "loading" },
    videos: { status: "loading" },
    audio: { status: "loading" },
  }));

  const load = useCallback(
    async (kind: MediaSearchAllKind, signal: AbortSignal) => {
      const settle = (state: KindState) => {
        if (!signal.aborted) setResults((current) => ({ ...current, [kind]: state }));
      };
      settle({ status: "loading" });
      try {
        const { records, sources } = await searchMedia(
          await tokenRef.current(),
          { q, kinds: SEARCHED_KINDS[kind], limit: MEDIA_SEARCH_ALL_HITS },
          signal,
        );
        settle({ status: "ready", hits: records, sources });
      } catch (error) {
        // The search answers 403 when the person may use no source of the kind.
        settle({ status: error instanceof HttpError && error.status === 403 ? "hidden" : "error" });
      }
    },
    [q],
  );

  useEffect(() => {
    if (!q) return;
    const controller = new AbortController();
    searchRef.current = controller.signal;
    const allowed: Record<MediaSearchAllKind, boolean> = { images: mayUseImages, videos: true, audio: mayUseAudio };
    for (const kind of KIND_ORDER) {
      if (allowed[kind]) void load(kind, controller.signal);
      else setResults((current) => ({ ...current, [kind]: { status: "hidden" } }));
    }
    return () => controller.abort();
  }, [load, mayUseAudio, mayUseImages, q]);

  if (!q) return null;
  const available = KIND_ORDER.filter((kind) => results[kind].status !== "hidden");
  if (available.length === 0) return null;
  const shownFilter = filter !== "all" && available.includes(filter) ? filter : "all";
  const shown = shownFilter === "all" ? available : [shownFilter];
  const sources = available.flatMap((kind) => {
    const state = results[kind];
    return state.status === "ready" ? state.sources : [];
  });

  return (
    <section aria-labelledby={headingId} className="media-search-all">
      <div className="media-search-all-header">
        <h3 className="media-search-all-title" id={headingId}>
          All media
        </h3>
        {available.length > 1 ? (
          <SegmentedControl
            label="Show kind"
            onChange={setFilter}
            options={[
              { value: "all" as const, label: "All" },
              ...available.map((kind) => ({ value: kind, label: KIND_LABELS[kind] })),
            ]}
            value={shownFilter}
          />
        ) : null}
      </div>
      <div className="media-search-all-groups">
        {shown.map((kind) => {
          const state = results[kind];
          const groupId = `${headingId}-${kind}`;
          const failure = failureMessage(state);
          return (
            <div aria-labelledby={groupId} className="media-search-all-group" key={kind} role="group" tabIndex={-1}>
              <div className="media-search-all-group-header">
                <h4 className="media-search-all-group-title" id={groupId}>
                  {KIND_LABELS[kind]}
                </h4>
                {failure ? (
                  <>
                    <p className="media-search-all-note" role="alert">
                      {failure}
                    </p>
                    <Button
                      size="compact"
                      aria-label={`Try again: ${KIND_LABELS[kind]}`}
                      onClick={(event) => {
                        // The button leaves with the message, so its group keeps the focus.
                        event.currentTarget.closest<HTMLElement>(".media-search-all-group")?.focus();
                        if (searchRef.current) void load(kind, searchRef.current);
                      }}
                    >
                      <Icon name="refresh" /> Try again
                    </Button>
                  </>
                ) : null}
              </div>
              <div className="media-search-all-results">
                {state.status === "loading" ? (
                  <p className="media-search-all-note" role="status">
                    Searching {KIND_LABELS[kind].toLowerCase()}.
                  </p>
                ) : null}
                {state.status === "ready" && state.hits.length ? (
                  <ul className="media-search-all-list">
                    {state.hits.map((hit) => (
                      <li key={hit.id}>
                        <Link className="media-search-all-hit" to={hitPath(hit, q)}>
                          <span aria-hidden="true" className="media-search-all-thumb">
                            {hit.thumbnail ? (
                              <img alt="" decoding="async" loading="lazy" src={hit.thumbnail} />
                            ) : (
                              <Icon name={RECORD_LABELS[hit.kind].icon} />
                            )}
                          </span>
                          <span className="media-search-all-name">{hit.name}</span>
                          <span className="media-search-all-kind">{RECORD_LABELS[hit.kind].label}</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {state.status === "ready" && !state.hits.length && !failure ? (
                  <p className="media-search-all-note">{EMPTY_MESSAGES[kind]}</p>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
      <details className="media-search-all-coverage">
        <summary>What this search covers</summary>
        <ul>
          {sources.map((source) => (
            <li key={source.id}>
              {source.label}: {listFormat.format(source.fields.map((field) => FIELD_LABELS[field] ?? field))}
              {source.status === "unavailable" ? " (could not be searched)" : ""}
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}
