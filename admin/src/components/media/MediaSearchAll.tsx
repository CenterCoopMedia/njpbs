import { Fragment, useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router";
import { canUseAudioLibrary, canUseMediaLibrary } from "../../lib/access";
import { HttpError } from "../../lib/functions";
import { mediaSearchFieldLabel } from "../../lib/media-search-match";
import { mediaImagesPath, mediaVideosPath, mediaVoiceoversPath } from "../../lib/routes";
import { searchMedia, type MediaSearchRecord, type MediaSearchSource } from "../../lib/source-media";
import { Icon, type IconName } from "../ui/Icon";
import { Button } from "../ui/Primitives";
import "./MediaSearchAll.css";

/** The most hits each kind lists. Its tab lists the rest. */
const MEDIA_SEARCH_ALL_HITS = 5;
const PRIMARY_VIDEO_SOURCE = "video-library";

type MediaSearchAllKind = "images" | "videos" | "audio";

type KindState =
  | { status: "loading" }
  | { status: "ready"; hits: MediaSearchRecord[]; sources: MediaSearchSource[] }
  | { status: "error" }
  | { status: "hidden" };

const KIND_LABELS: Record<MediaSearchAllKind, string> = { images: "Images", videos: "Videos", audio: "Audio" };
const PRIMARY_SOURCES: Record<MediaSearchAllKind, string> = {
  images: "media-library",
  videos: PRIMARY_VIDEO_SOURCE,
  audio: "audio-library",
};
// The archive sources' full names, which the coverage list shows, are too long for one row of links.
const SHORT_LABELS: Record<string, string> = {
  "archive-originals": "Archive originals",
  "archive-working": "Archive working files",
};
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
// What the Images and Audio tabs search in their own list (LIBRARY_FIELDS in search-media.js).
// The panel does not search the current tab again, so no response names these.
const LIBRARY_FIELDS = [
  "name",
  "tags",
  "altText",
  "description",
  "originalName",
  "credit",
  "license",
  "categories",
  "id",
];
const CURRENT_COVERAGE: Record<string, Pick<MediaSearchSource, "id" | "label" | "fields">> = {
  "media-library": { id: "media-library", label: "Images and documents", fields: [...LIBRARY_FIELDS, "shootLocation"] },
  "audio-library": { id: "audio-library", label: "Audio", fields: [...LIBRARY_FIELDS, "voiceover"] },
};
const listFormat = new Intl.ListFormat("en-US", { type: "conjunction" });

export interface MediaSearchAllProps {
  /** The applied search from the URL. It already waits for the search field's typing pause. */
  query: string;
  /** The source the tab itself lists. The panel leaves it out. */
  currentSource: string;
  /** An element after the tab's results, set only while the tab finds nothing. The other kinds' best matches go there. */
  emptyResults: HTMLElement | null;
  principal: Parameters<typeof canUseMediaLibrary>[0] | null;
  getIdToken: () => Promise<string>;
  /** The tab's related results. Their toggle takes a place in the row and their matches open below it. */
  children?: ReactNode;
}

function kindOfSource(sourceId: string): MediaSearchAllKind {
  return sourceId === "media-library" ? "images" : sourceId === "audio-library" ? "audio" : "videos";
}

function tabPath(kind: MediaSearchAllKind, sourceId: string): string {
  if (kind === "images") return mediaImagesPath();
  if (kind === "audio") return mediaVoiceoversPath();
  return mediaVideosPath(sourceId === PRIMARY_VIDEO_SOURCE ? undefined : sourceId);
}

// The link holds only the search and the item. The item's tab opens `asset` by its ID, so the
// item opens even when it is not on the tab's current page.
function hitPath({ id, kind, sourceId }: MediaSearchRecord, q: string): string {
  const tab = kind === "video" ? "videos" : kind === "audio" ? "audio" : "images";
  return `${tabPath(tab, sourceId)}?${new URLSearchParams({ q, asset: id })}`;
}

interface OtherSource {
  id: string;
  label: string;
  /** Null when the source was not read, so the panel shows no number. */
  total: number | null;
}

// The sources of one kind, each on a tab of its own. A search that failed as a whole names no
// source, so the kind stands in for them.
function otherSources(kind: MediaSearchAllKind, state: KindState, currentSource: string): OtherSource[] {
  if (state.status === "error") return [{ id: PRIMARY_SOURCES[kind], label: KIND_LABELS[kind], total: null }];
  return state.status === "ready"
    ? state.sources
        .filter(({ id }) => id !== currentSource)
        .map((source) => ({ ...source, label: SHORT_LABELS[source.id] ?? source.label }))
    : [];
}

// The other media under a tab's search box: one row of links with the number of matches on each
// other tab. When the tab itself finds nothing, the best matches of the other kinds follow its
// "no match" message, where they move nothing. Each kind fails and retries on its own.
export function MediaSearchAll({
  children,
  emptyResults,
  currentSource,
  getIdToken,
  principal,
  query,
}: MediaSearchAllProps) {
  const headingId = useId();
  const coverageId = `${headingId}-coverage`;
  const q = query.trim();
  const currentKind = kindOfSource(currentSource);
  // A video tab still searches the videos, for the other video sources.
  const mayUseImages = Boolean(principal && canUseMediaLibrary(principal)) && currentKind !== "images";
  const mayUseAudio = Boolean(principal && canUseAudioLibrary(principal)) && currentKind !== "audio";
  // A new token callback on each parent render must not restart the search.
  const tokenRef = useRef(getIdToken);
  tokenRef.current = getIdToken;
  const searchRef = useRef<AbortSignal | null>(null);
  const linksRef = useRef<HTMLDivElement>(null);
  const [coverageOpen, setCoverageOpen] = useState(false);
  const [retrying, setRetrying] = useState<MediaSearchAllKind | null>(null);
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
    setRetrying(null);
    const allowed: Record<MediaSearchAllKind, boolean> = { images: mayUseImages, videos: true, audio: mayUseAudio };
    for (const kind of KIND_ORDER) {
      setResults((current) => ({ ...current, [kind]: { status: allowed[kind] ? "loading" : "hidden" } }));
      if (allowed[kind]) void load(kind, controller.signal);
    }
    return () => controller.abort();
  }, [load, mayUseAudio, mayUseImages, q]);

  if (!q && !children) return null;
  const available = KIND_ORDER.filter((kind) => results[kind].status !== "hidden");
  // The links appear together, so a slower kind never moves a link that is already there.
  const searching = available.some((kind) => results[kind].status === "loading");
  const others = available.map((kind) => ({ kind, sources: otherSources(kind, results[kind], currentSource) }));
  const listed = available.filter((kind) => kind !== currentKind);
  const coverage = [
    ...(CURRENT_COVERAGE[currentSource] ? [{ ...CURRENT_COVERAGE[currentSource], status: "searched" }] : []),
    ...available.flatMap((kind) => {
      const state = results[kind];
      return state.status === "ready" ? state.sources : [];
    }),
  ];

  const retry = async (kind: MediaSearchAllKind) => {
    const signal = searchRef.current;
    if (!signal || retrying) return;
    // The control leaves when the search succeeds, so the row keeps the focus.
    linksRef.current?.focus();
    setRetrying(kind);
    await load(kind, signal);
    if (!signal.aborted) setRetrying(null);
  };

  return (
    <>
      {/* The related results keep their place and their scan while no search is set. */}
      <section aria-labelledby={headingId} className="media-search-line" hidden={!q}>
        <h3 className="sr-only" id={headingId}>
          Other media for “{q}”
        </h3>
        <span aria-hidden="true" className="media-search-line-lead">
          Also in
        </span>
        <div aria-labelledby={headingId} className="media-search-all-links" ref={linksRef} role="group" tabIndex={-1}>
          {searching ? (
            <p className="media-search-all-note" role="status">
              Searching other media.
            </p>
          ) : (
            others.map(({ kind, sources }) => (
              <Fragment key={kind}>
                {sources.map(({ id, label, total }) =>
                  total === 0 ? (
                    <span className="media-search-all-note" key={id}>
                      {label} (0)
                    </span>
                  ) : (
                    <span className="media-search-all-source" data-source={id} key={id}>
                      <Link className="media-search-all-link" to={`${tabPath(kind, id)}?${new URLSearchParams({ q })}`}>
                        {label}
                        {total === null ? "" : ` (${total})`}
                      </Link>
                      {total === null ? (
                        <span className="media-search-all-note" role="alert">
                          not searched
                        </span>
                      ) : null}
                    </span>
                  ),
                )}
                {sources.some(({ total }) => total === null) ? (
                  <Button
                    size="compact"
                    aria-label={`Try again: ${KIND_LABELS[kind]}`}
                    disabled={retrying !== null}
                    onClick={() => void retry(kind)}
                  >
                    <Icon name="refresh" /> <span className="button-compact-label">Try again</span>
                  </Button>
                ) : null}
              </Fragment>
            ))
          )}
          {!searching && others.every(({ sources }) => sources.length === 0) ? (
            <p className="media-search-all-note">No other media to search.</p>
          ) : null}
        </div>
        {children}
        <Button
          aria-controls={coverageId}
          aria-expanded={coverageOpen}
          className="media-search-all-coverage-toggle"
          onClick={() => setCoverageOpen((open) => !open)}
          aria-label="What this search covers"
          size="compact"
          title="What this search covers"
          variant="ghost"
        >
          <Icon name="info" />
        </Button>
        <ul className="media-search-all-coverage" hidden={!coverageOpen} id={coverageId}>
          {coverage.map((source) => (
            <li key={source.id}>
              {source.label}: {listFormat.format(source.fields.map(mediaSearchFieldLabel))}
              {source.status === "unavailable" ? " (could not be searched)" : ""}
            </li>
          ))}
        </ul>
      </section>
      {q && emptyResults && listed.length
        ? createPortal(
            <section aria-labelledby={`${headingId}-lists`} className="media-search-all">
              <h3 className="media-search-all-title" id={`${headingId}-lists`}>
                On other tabs
              </h3>
              <div className="media-search-all-groups">
                {listed.map((kind) => {
                  const state = results[kind];
                  const groupId = `${headingId}-${kind}`;
                  return (
                    <div aria-labelledby={groupId} className="media-search-all-group" key={kind} role="group">
                      <h4 className="media-search-all-group-title" id={groupId}>
                        {KIND_LABELS[kind]}
                      </h4>
                      <div className="media-search-all-results">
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
                        {state.status === "ready" &&
                        !state.hits.length &&
                        state.sources.every(({ status }) => status === "searched") ? (
                          <p className="media-search-all-note">{EMPTY_MESSAGES[kind]}</p>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>,
            emptyResults,
          )
        : null}
    </>
  );
}
