import { mediaAspect, type MediaMetadataBounds } from "../../lib/media-browse-metadata";
import { setVideoStructuredFilter, videoFilterChips, type VideoStructuredFilter } from "../../lib/media-filters";
import type { MediaSortDirection, MediaSortField } from "../../lib/functions";
import type { VideoMediaLocationQuery, VideoMediaSort } from "../../lib/media-query";
import type { SourceMediaQuery } from "../../lib/source-media";
import { metadataFilterProperties, type MediaFilterPropertyModel } from "./MediaFilterPopover";
import type { MediaToolbarSurfaceConfiguration } from "./MediaToolbar";

type VideoToolbar = Extract<MediaToolbarSurfaceConfiguration, { surface: "video" }>;

interface VideoFilterPropertiesOptions {
  tagOptions: readonly string[];
  tag: Pick<NonNullable<MediaFilterPropertyModel["text"]>, "value" | "error" | "onChange">;
  uploaderNames: ReadonlyMap<string, string>;
  userId: string;
  applyRange: (bounds: MediaMetadataBounds) => void;
}

export function videoFilterProperties(
  query: VideoMediaLocationQuery,
  { tagOptions, tag, uploaderNames, userId, applyRange }: VideoFilterPropertiesOptions,
): MediaFilterPropertyModel[] {
  const rights = [
    { value: "pending", label: "Needs review" },
    { value: "complete", label: "Rights recorded" },
  ];
  const uploaders = [
    { value: userId, label: "Me" },
    ...[...uploaderNames].filter(([id]) => id !== userId).map(([value, label]) => ({ value, label })),
  ];
  return [
    {
      id: "tag",
      label: "Tag",
      picker: "text",
      appliedCount: query.tag ? 1 : 0,
      options: tagOptions.map((value) => ({ value, label: value, selected: query.tag === value })),
      hint: "Enter an exact tag or choose one from this page or your recent tags.",
      text: { ...tag, placeholder: "Enter an exact tag", maxLength: 80 },
    },
    {
      id: "rights",
      label: "Rights review",
      picker: "options",
      appliedCount: query.rights ? 1 : 0,
      options: rights.map((option) => ({ ...option, selected: query.rights === option.value })),
    },
    {
      id: "by",
      label: "Uploader",
      picker: "options",
      appliedCount: query.by ? 1 : 0,
      options: uploaders.map((option) => ({ ...option, selected: query.by === option.value })),
    },
    ...metadataFilterProperties(query, {
      duration: true,
      aspect: true,
      requested: query.metadata === "requested",
      applyRange,
    }),
  ];
}

export function videoListSort(sort: VideoMediaSort): { sort: MediaSortField; direction: MediaSortDirection } {
  if (sort === "name_asc") return { sort: "name", direction: "asc" };
  if (sort === "size_desc") return { sort: "sizeBytes", direction: "desc" };
  if (sort === "size_asc") return { sort: "sizeBytes", direction: "asc" };
  return { sort: "updatedAt", direction: sort === "updated_asc" ? "asc" : "desc" };
}

const VIDEO_SORT_OPTIONS = [
  { value: "updated_desc", label: "Recently updated", directions: [{ value: "desc", label: "Newest first" }] },
  { value: "updated_asc", label: "Oldest update", directions: [{ value: "asc", label: "Oldest first" }] },
  { value: "name_asc", label: "Name", directions: [{ value: "asc", label: "A–Z" }] },
  {
    value: "size_desc",
    label: "File size",
    directions: [
      { value: "desc", label: "Largest first" },
      { value: "asc", label: "Smallest first" },
    ],
  },
] as const;

/** A video query's one structured filter, as list request fields. */
export function videoListFilter(query: VideoMediaLocationQuery, uploader: string | undefined) {
  return query.tag
    ? { tag: query.tag }
    : uploader
      ? { createdBy: uploader }
      : query.rights
        ? { rightsStatus: query.rights }
        : query.metadata
          ? { metadataUpdateRequested: true as const }
          : {
              updatedFrom: query.updatedFrom,
              updatedTo: query.updatedTo,
              minDuration: query.minDuration,
              maxDuration: query.maxDuration,
              aspect: query.aspect,
            };
}

/** The list request for a video query, with no sort while searching. */
export function videoListRequest(
  query: VideoMediaLocationQuery,
  { sourceId, cursor, uploader }: { sourceId: string; cursor?: string; uploader: string | undefined },
): SourceMediaQuery {
  const request: SourceMediaQuery = {
    sourceId,
    q: query.q,
    cursor,
    limit: query.limit,
    ...videoListFilter(query, uploader),
  };
  // A search orders results by best match on the server, so it sends no sort.
  if (!query.q && query.sort !== "updated_desc") request.sort = query.sort;
  return request;
}

interface VideoToolbarControlsOptions {
  query: VideoMediaLocationQuery;
  selectedId: string | null;
  userId: string;
  syncKey: string;
  locked: boolean;
  /** Writes a whole query; false when the search text is too long. */
  write: (next: VideoMediaLocationQuery, replace?: boolean) => boolean;
  /** Writes a sort change, keeping the typed search draft. */
  applySort: (sort: VideoMediaSort) => void;
  /** The search field's typed text, kept across filter changes. */
  searchDraft: { current: string };
  tag: {
    value: string;
    error: string;
    onChange: (value: string) => void;
    onError: (error: string) => void;
  };
  tagOptions: readonly string[];
  uploaderNames: ReadonlyMap<string, string>;
  onClearAll: () => void;
  searchId?: string;
}

/** Search, filter and sort for every video list: the library's Videos tab and the post picker. */
export function videoToolbarControls({
  query,
  selectedId,
  userId,
  syncKey,
  locked,
  write,
  applySort,
  searchDraft,
  tag,
  tagOptions,
  uploaderNames,
  onClearAll,
  searchId = "video-search",
}: VideoToolbarControlsOptions): Pick<VideoToolbar, "search" | "filter" | "sort"> {
  const filterState = { query, selectedId };
  const writeFilter = (filter: VideoStructuredFilter | null) =>
    write({ ...setVideoStructuredFilter(filterState, filter).query, q: searchDraft.current });
  const changeStructuredFilter = (property: string, value: string) => {
    if (property === "aspect") {
      writeFilter({ bounds: { aspect: query.aspect === value ? undefined : mediaAspect(value) } });
      return;
    }
    if (property !== "tag" && property !== "by" && property !== "rights" && property !== "metadata") return;
    if (property === "tag" && !value.trim()) {
      tag.onError("Enter a tag or choose another filter.");
      return;
    }
    tag.onError("");
    const current = query[property];
    writeFilter(property !== "tag" && current === value ? null : ({ field: property, value } as VideoStructuredFilter));
  };
  const currentSort = query.q ? "name_asc" : query.sort;
  return {
    search: {
      value: query.q,
      onCommit: (value) => {
        if (!locked) write({ ...query, q: value }, true);
      },
      onSubmit: (value) => {
        if (!locked) write({ ...query, q: value });
      },
      onDraftChange: (value) => {
        searchDraft.current = value;
      },
      syncKey,
      locked,
      id: searchId,
      maxLength: 160,
      label: "Search video names, tags and descriptions",
      landmarkLabel: "Video search",
      placeholder: "Search videos",
      title: "Search video names, tags and descriptions · /",
    },
    filter: {
      properties: videoFilterProperties(query, {
        tagOptions,
        uploaderNames,
        userId,
        tag: {
          value: tag.value,
          error: tag.error,
          onChange: (value) => {
            tag.onChange(value);
            tag.onError("");
          },
        },
        applyRange: (bounds) => writeFilter({ bounds }),
      }),
      chips: videoFilterChips(filterState, (id) =>
        id === userId ? "Me" : (uploaderNames.get(id) ?? "Staff uploader"),
      ),
      note: "Videos filter by one property at a time.",
      onSelect: changeStructuredFilter,
      onRemove: () => writeFilter(null),
      onClearAll,
    },
    sort: {
      model: {
        value: currentSort === "size_asc" ? "size_desc" : currentSort,
        direction: videoListSort(currentSort).direction,
        options: [...VIDEO_SORT_OPTIONS],
        locked: query.q
          ? { label: "Best match while searching", reason: "Clear search to choose another sort" }
          : undefined,
      },
      onChange: ({ value, direction }) => {
        if (!query.q) applySort(value === "size_desc" && direction === "asc" ? "size_asc" : (value as VideoMediaSort));
      },
    },
  };
}
