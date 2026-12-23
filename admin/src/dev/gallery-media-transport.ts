import type { AssignedMediaComment, MediaAlert } from "../lib/media-feedback";
import { useEffect, useState } from "react";
import type { BinnedMediaAsset, MediaAssetSummary } from "../lib/functions";
import { commentThreads, threadMatches, type CommentFilter } from "../lib/media-comment-threads";
import {
  collectionListScope,
  type BinnedMediaCollection,
  type MediaCollectionGrant,
  type MediaCollectionItem,
  type MediaCollectionItemPage,
  type MediaCollectionPage,
  type MediaCollectionPermission,
  type MediaCollectionSummary,
  type SharingPerson,
} from "../lib/media-collections";
import type { MediaSearchPage, MediaSearchRecord, SourceMediaAssetSummary } from "../lib/source-media";
import { GALLERY_MEDIA } from "./gallery-media-fixtures";
import { GALLERY_REPORTS, galleryReport } from "./report-fixtures";

const GALLERY_MIXED_IMAGE: MediaAssetSummary = {
  ...GALLERY_MEDIA[0],
  id: "gallery-mixed-image",
  name: "Statehouse newsroom still",
  originalName: "statehouse-newsroom-still.svg",
  category: "news",
  categories: ["news"],
  tags: ["newsroom", "statehouse"],
  description: "A local image fixture in a mixed media set.",
  altText: "Blue circles arranged over a navy field",
  mimeType: "image/svg+xml",
  sizeBytes: 48_210,
  width: 960,
  height: 540,
  url: `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540"><rect width="960" height="540" fill="#123354"/><circle cx="360" cy="270" r="116" fill="#67b7df"/><circle cx="600" cy="270" r="116" fill="#ffffff" opacity=".88"/></svg>')}`,
};
const GALLERY_MIXED_DOCUMENT: MediaAssetSummary = {
  ...GALLERY_MEDIA.find((asset) => asset.kind === "document")!,
  id: "gallery-mixed-document",
  name: "Field production guide",
  originalName: "field-production-guide.pdf",
  description: "A local PDF fixture in a mixed media set.",
  url: "#gallery-mixed-document",
};
const GALLERY_MIXED_VIDEO: SourceMediaAssetSummary = {
  id: "gallery-mixed-video",
  sourceId: "archive",
  name: "Archive interview excerpt",
  description: "A local private-video fixture in a mixed media set.",
  originalName: "archive-interview.mov",
  mimeType: "video/quicktime",
  kind: "video",
  sizeBytes: 18_432_000,
  preview: "download_only",
  license: "NJ PBS owned",
  credit: "NJ PBS",
  tags: ["interview", "archive"],
  rightsStatus: "pending",
  version: 2,
  uploadedBy: { name: "Archive team" },
  createdAt: "2026-08-18T14:00:00.000Z",
  updatedAt: "2026-08-20T13:00:00.000Z",
};

export const GALLERY_COLLECTION_ID = "c".repeat(64);
export const GALLERY_NESTED_COLLECTION_ID = "7".repeat(64);
export const GALLERY_COLLECTION_IMAGE: MediaAssetSummary = {
  ...GALLERY_MEDIA[0],
  id: "gallery-collection-image",
  name: "Statehouse newsroom still",
  originalName: "statehouse-newsroom-still.svg",
  category: "news",
  categories: ["news"],
  tags: ["newsroom", "statehouse"],
  description: "A local image fixture in a mixed collection.",
  altText: "Blue circles arranged over a navy field",
  mimeType: "image/svg+xml",
  sizeBytes: 48_210,
  width: 960,
  height: 540,
  url: `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540"><rect width="960" height="540" fill="#123354"/><circle cx="360" cy="270" r="116" fill="#67b7df"/><circle cx="600" cy="270" r="116" fill="#ffffff" opacity=".88"/></svg>')}`,
};
export const GALLERY_COLLECTION_DOCUMENT: MediaAssetSummary = {
  ...GALLERY_MEDIA.find((asset) => asset.kind === "document")!,
  id: "gallery-collection-document",
  name: "Field production guide",
  originalName: "field-production-guide.pdf",
  description: "A local PDF fixture in a mixed collection.",
  url: "#gallery-collection-document",
};
export const GALLERY_AVAILABLE_ORIGINAL = {
  state: "available",
  checkedAt: "2026-08-20T14:00:00.000Z",
  archiveTier: null,
} as const;
const galleryRangeVideo = new URL("../../tests/visual/fixtures/media-frame-preview.mp4", import.meta.url).href;

export const GALLERY_COLLECTION_VIDEO: SourceMediaAssetSummary = {
  id: "gallery-collection-video",
  sourceId: "archive",
  name: "Archive interview excerpt",
  description: "A local private-video fixture in a mixed collection.",
  originalName: "archive-interview.mov",
  mimeType: "video/quicktime",
  kind: "video",
  sizeBytes: 18_432_000,
  preview: "download_only",
  original: GALLERY_AVAILABLE_ORIGINAL,
  license: "NJ PBS owned",
  credit: "NJ PBS",
  tags: ["interview", "archive"],
  rightsStatus: "pending",
  version: 2,
  uploadedBy: { name: "Archive team" },
  createdAt: "2026-08-18T14:00:00.000Z",
  updatedAt: "2026-08-20T13:00:00.000Z",
};
const GALLERY_COLLECTION: MediaCollectionSummary = {
  id: GALLERY_COLLECTION_ID,
  scope: "private",
  name: "Statehouse reporting package",
  description: "Images, documents and private video for the reporting team.",
  color: "blue",
  lifecycle: "active",
  version: 4,
  membershipVersion: 7,
  cover: GALLERY_COLLECTION_IMAGE,
  canEdit: true,
  access: "manage_sharing",
  parentId: null,
  createdAt: "2026-08-15T14:00:00.000Z",
  updatedAt: "2026-08-20T14:00:00.000Z",
  itemCount: 4,
};
const GALLERY_COLLECTIONS: readonly MediaCollectionSummary[] = [
  GALLERY_COLLECTION,
  {
    ...GALLERY_COLLECTION,
    id: "1".repeat(64),
    scope: "all_staff",
    name: "Reporting team selects",
    description: "An all-staff active package.",
    color: "purple",
    itemCount: undefined,
  },
  {
    ...GALLERY_COLLECTION,
    id: "2".repeat(64),
    scope: "all_staff",
    lifecycle: "archived",
    name: "Archived pledge drive",
    description: "Shared stills and clips from the spring drive.",
    color: "gold",
    itemCount: undefined,
  },
  {
    ...GALLERY_COLLECTION,
    id: "3".repeat(64),
    scope: "all_staff",
    lifecycle: "archived",
    name: "Retired station IDs",
    description: "Older station identity files kept for reference.",
    color: "slate",
    itemCount: undefined,
  },
  {
    ...GALLERY_COLLECTION,
    id: "4".repeat(64),
    scope: "private",
    lifecycle: "archived",
    name: "Old draft package",
    description: "A private archived package.",
    color: "red",
    itemCount: 2,
  },
  {
    ...GALLERY_COLLECTION,
    id: "5".repeat(64),
    name: "New reporting package",
    description: "",
    cover: null,
    itemCount: 0,
  },
  {
    ...GALLERY_COLLECTION,
    id: GALLERY_NESTED_COLLECTION_ID,
    parentId: GALLERY_COLLECTION_ID,
    name: "Budget hearing",
    description: "Stills and clips from the hearing room.",
    color: "green",
    itemCount: 4,
  },
  {
    ...GALLERY_COLLECTION,
    id: "8".repeat(64),
    parentId: GALLERY_NESTED_COLLECTION_ID,
    name: "Witness interviews",
    description: "",
    color: "gold",
    itemCount: 0,
  },
  {
    ...GALLERY_COLLECTION,
    id: "9".repeat(64),
    name: "Pinelands fire coverage",
    description: "Stills and clips for the evening package.",
    color: "purple",
    access: "organize",
    shared: true,
    ownerName: "Sam Ortiz",
    parentId: undefined,
    itemCount: undefined,
  },
];
const GALLERY_STAFF: SharingPerson[] = [
  { uid: "gallery-staff-1", name: "Jordan Avery", accessTier: "editor" },
  { uid: "gallery-staff-2", name: "Morgan Lee", accessTier: "publisher" },
  { uid: "gallery-staff-3", name: "Riley Chen", accessTier: "contributor" },
  { uid: "gallery-staff-4", name: "Sam Ortiz", accessTier: "editor" },
];

const GALLERY_INHERITED_GRANTS = [
  {
    ...GALLERY_STAFF[1],
    active: true,
    permission: "organize",
    from: { id: GALLERY_COLLECTION_ID, name: GALLERY_COLLECTION.name },
  },
  {
    ...GALLERY_STAFF[2],
    active: true,
    permission: "view",
    from: { id: GALLERY_COLLECTION_ID, name: GALLERY_COLLECTION.name },
  },
];
const GALLERY_ACCESS_CHANGE = {
  key: "a".repeat(64),
  changes: [
    { ...GALLERY_STAFF[0], before: null, after: "view" },
    { ...GALLERY_STAFF[1], before: "organize", after: null },
    { ...GALLERY_STAFF[2], before: "view", after: "organize" },
  ],
};

function galleryCollectionPath(
  collections: readonly MediaCollectionSummary[],
  collection: MediaCollectionSummary,
): { id: string; name: string }[] {
  const parent = collections.find((item) => item.id === collection.parentId);
  return parent ? [...galleryCollectionPath(collections, parent), { id: parent.id, name: parent.name }] : [];
}
const GALLERY_COLLECTION_ITEMS_PAGE: MediaCollectionItemPage = {
  success: true,
  collection: GALLERY_COLLECTION,
  items: [
    {
      ref: { backend: "r2", id: GALLERY_COLLECTION_IMAGE.id },
      addedAt: "2026-08-20T12:00:00.000Z",
      available: true,
      asset: GALLERY_COLLECTION_IMAGE,
    },
    {
      ref: { backend: "s3", sourceId: GALLERY_COLLECTION_VIDEO.sourceId, id: GALLERY_COLLECTION_VIDEO.id },
      addedAt: "2026-08-20T11:00:00.000Z",
      available: true,
      asset: GALLERY_COLLECTION_VIDEO,
    },
    {
      ref: { backend: "r2", id: GALLERY_COLLECTION_DOCUMENT.id },
      addedAt: "2026-08-20T10:00:00.000Z",
      available: true,
      asset: GALLERY_COLLECTION_DOCUMENT,
    },
    {
      ref: { backend: "s3", sourceId: "archive", id: "missing-collection-video" },
      addedAt: "2026-08-20T09:00:00.000Z",
      available: false,
    },
  ],
  nextCursor: null,
  hasMore: false,
};

/** Sorts the loaded items as the server does, for the orders the gallery can show. */
function sortedGalleryItems(items: MediaCollectionItem[], request: Record<string, unknown>): MediaCollectionItem[] {
  const kinds = ["image", "video", "audio", "document"];
  const key = (item: MediaCollectionItem): string => {
    if (request.sort === undefined || request.sort === "added") return item.addedAt;
    if (!item.available) return "";
    if (request.sort === "name") return item.asset.name.toLowerCase();
    if (request.sort === "type") return String(kinds.indexOf(item.asset.kind));
    return item.asset.updatedAt ?? item.addedAt;
  };
  const sign = request.direction === "asc" ? 1 : -1;
  return [...items].sort(
    (left, right) =>
      (request.sort ? Number(right.available) - Number(left.available) : 0) ||
      sign * key(left).localeCompare(key(right)),
  );
}

const GALLERY_SHARED_RANGE = {
  name: "Opening interview",
  fileVersion: "gallery-file-version",
  inMs: 1_000,
  outMs: 4_000,
  state: "current" as const,
};
const GALLERY_PHOTOS = Object.values(
  import.meta.glob<string>("../../../site/public/brand/spotlight/*.jpg", {
    eager: true,
    query: "?url",
    import: "default",
  }),
);
const GALLERY_SHARED_VIDEO: SourceMediaAssetSummary = {
  ...GALLERY_COLLECTION_VIDEO,
  fileVersion: GALLERY_SHARED_RANGE.fileVersion,
  viewingCopy: { state: "ready", durationSeconds: 754 },
};
// A working amount of content, so a spacing fault shows.
const GALLERY_SHARED_PHOTO_NAMES = [
  "Statehouse steps before the vote",
  "Budget hearing, front row",
  "Governor at the podium",
  "Committee chair with witnesses",
  "Protesters on State Street",
  "Treasurer answers reporters after the long hearing on school aid",
  "Teachers in the gallery",
  "Senate chamber from the balcony",
  "Transit riders in Newark",
  "Shore flooding, Belmar",
  "Hospital workers rally",
];
const GALLERY_SHARED_CLIPS = [
  { name: "Opening interview", inMs: 1_000, outMs: 4_000 },
  { name: "Witness on school aid", inMs: 62_000, outMs: 95_000 },
  { name: "Treasurer answers the deficit question", inMs: 241_000, outMs: 305_000 },
  { name: "Closing statement", inMs: 690_000, outMs: 741_000 },
];
const GALLERY_SHARED_COLLECTION: MediaCollectionItemPage = {
  ...GALLERY_COLLECTION_ITEMS_PAGE,
  collection: {
    ...GALLERY_COLLECTION,
    id: "6".repeat(64),
    name: "Shared interview selects",
    access: "view",
    shared: true,
    ownerName: "Sam Ortiz",
    canEdit: false,
    parentId: undefined,
    itemCount: undefined,
  },
  items: [
    ...GALLERY_SHARED_PHOTO_NAMES.map((name, index) => ({
      ref: { backend: "r2" as const, id: `gallery-shared-photo-${index}` },
      addedAt: "2026-08-20T12:00:00.000Z",
      available: true as const,
      asset: {
        ...GALLERY_COLLECTION_IMAGE,
        id: `gallery-shared-photo-${index}`,
        name,
        mimeType: "image/jpeg",
        url: GALLERY_PHOTOS[index % GALLERY_PHOTOS.length],
      },
    })),
    {
      ref: { backend: "s3", sourceId: GALLERY_SHARED_VIDEO.sourceId, id: GALLERY_SHARED_VIDEO.id },
      addedAt: "2026-08-20T11:00:00.000Z",
      available: true,
      asset: GALLERY_SHARED_VIDEO,
    },
    {
      ref: { backend: "r2", id: GALLERY_COLLECTION_DOCUMENT.id },
      addedAt: "2026-08-20T10:00:00.000Z",
      available: true,
      asset: GALLERY_COLLECTION_DOCUMENT,
    },
  ],
  withheld: true,
  subclips: GALLERY_SHARED_CLIPS.map((clip, index) => ({
    ref: { backend: "subclip", id: `archive-range-${index}` },
    available: true,
    addedAt: "2026-08-20T09:00:00.000Z",
    subclip: { ...GALLERY_SHARED_RANGE, ...clip },
    asset: GALLERY_SHARED_VIDEO,
  })),
};

const GALLERY_BIN_NOW = Date.parse("2026-12-15T15:00:00.000Z");
const GALLERY_SEARCH_NAMES = ["at dawn", "ferry terminal", "pilots", "market", "storm wall repair, long view"];

/** Five fixture hits for each kind, and one for audio. The archive source fails until a search is tried again. */
function galleryMediaSearch(kinds: MediaSearchRecord["kind"][], archiveSearched: boolean): MediaSearchPage {
  const kind = kinds[0];
  const [id, label] =
    kind === "video"
      ? ["video-library", "Videos"]
      : kind === "audio"
        ? ["audio-library", "Audio"]
        : ["media-library", "Images and documents"];
  const sources: MediaSearchPage["sources"] = [
    {
      id,
      label,
      fields: ["name", "tags", "description"],
      status: "searched",
      total: kind === "video" ? 38 : kind === "audio" ? 1 : 76,
    },
  ];
  if (kind === "video" && new URLSearchParams(window.location.search).has("archives"))
    sources.push({
      id: "archive-working",
      label: "NJ Spotlight News archive working files",
      fields: ["name", "tags", "description"],
      status: "searched",
      total: 12,
    });
  if (kind === "video")
    sources.push({
      id: "archive-originals",
      label: "NJ Spotlight News archive originals",
      fields: ["name", "tags", "description"],
      status: archiveSearched ? "searched" : "unavailable",
      total: archiveSearched ? 3 : null,
    });
  return {
    success: true,
    records: GALLERY_SEARCH_NAMES.slice(0, kind === "audio" ? 1 : undefined).map((name, index) => ({
      id: `search-${kind}-${index}`,
      sourceId: id,
      kind: kind === "image" && index === 4 ? "document" : kind,
      name: `Harbor ${name}`,
      thumbnail: null,
    })),
    sources,
    nextCursor: null,
  };
}

function galleryBinDate(daysAgo: number, hour = 0) {
  return new Date(GALLERY_BIN_NOW - daysAgo * 86_400_000 - hour * 3_600_000).toISOString();
}

function galleryBinnedMedia(): BinnedMediaAsset[] {
  const image = (id: string, name: string, daysAgo: number, by: string | null): BinnedMediaAsset => ({
    ...GALLERY_MIXED_IMAGE,
    id,
    name,
    lifecycle: "tombstoned",
    tombstonedAt: galleryBinDate(daysAgo, 2),
    purgeAfter: new Date(Date.parse(galleryBinDate(daysAgo, 2)) + 30 * 86_400_000).toISOString(),
    tombstonedByName: by,
  });
  return [
    image("binned-marsh", "Marsh grass and solar array at dusk", 1, "Sam Ortiz"),
    image("binned-boardwalk", "Asbury Park boardwalk, winter", 12, null),
    {
      ...image("binned-voice", "Weekend weather promo, take 2", 4, "Jordan Avery"),
      kind: "audio",
      mimeType: "audio/wav",
      purgeAfter: null,
    },
  ];
}

function galleryBinnedCollections(): BinnedMediaCollection[] {
  return [
    {
      id: "d".repeat(64),
      scope: "all_staff",
      name: "Spring pledge selects",
      version: 6,
      itemCount: 14,
      deletedAt: galleryBinDate(6, 3),
      deletedByName: "Sam Ortiz",
    },
  ];
}

function galleryBinnedVideos() {
  return [
    {
      id: "binned-shore-erosion",
      name: "Shore erosion b-roll, Sea Bright",
      version: 4,
      deletedAt: galleryBinDate(0, 1),
      deletedByName: "Sample producer",
    },
    {
      id: "binned-council",
      name: "Trenton council meeting, full",
      version: 2,
      deletedAt: galleryBinDate(13, 5),
      deletedByName: null,
    },
  ];
}

export function galleryJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function galleryWavBytes(): Uint8Array {
  const sampleRate = 48_000;
  const channels = 1;
  const bytesPerSample = 2;
  const dataBytes = sampleRate * channels * bytesPerSample;
  const bytes = new Uint8Array(44 + dataBytes);
  const view = new DataView(bytes.buffer);
  for (const [offset, value] of [
    [0, "RIFF"],
    [8, "WAVE"],
    [12, "fmt "],
    [36, "data"],
  ] as const) {
    for (let index = 0; index < value.length; index += 1) bytes[offset + index] = value.charCodeAt(index);
  }
  view.setUint32(4, bytes.length - 8, true);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * bytesPerSample, true);
  view.setUint16(32, channels * bytesPerSample, true);
  view.setUint16(34, bytesPerSample * 8, true);
  view.setUint32(40, dataBytes, true);
  return bytes;
}

const GALLERY_COMMENT_STAFF = [
  { uid: "gallery-audio", name: "Alex Rivera" },
  { uid: "producer", name: "Riley Chen" },
];
const GALLERY_ASSIGNED_COMMENT = {
  id: "c".repeat(64),
  authorUid: "producer",
  authorName: "Riley Chen",
  text: "The lower third covers the speaker's name. Use the clean version before this airs.",
  version: 2,
  createdAt: "2026-10-04T15:05:00.000Z",
  updatedAt: "2026-10-04T15:05:00.000Z",
  canEdit: false,
  canResolve: true,
  assignee: GALLERY_COMMENT_STAFF[0],
  assignedBy: GALLERY_COMMENT_STAFF[1],
  assignedAt: "2026-10-04T15:10:00.000Z",
};
const GALLERY_ASSIGNED_COMMENTS: AssignedMediaComment[] = [
  {
    ref: { backend: "s3", sourceId: "archive", id: GALLERY_COLLECTION_VIDEO.id },
    itemName: GALLERY_COLLECTION_VIDEO.name,
    itemKind: "video",
    itemThumbnail: null,
    comment: {
      ...GALLERY_ASSIGNED_COMMENT,
      file: { name: "archive-interview.mov", current: true, key: "e".repeat(16) },
    },
  },
  {
    ref: { backend: "r2", id: GALLERY_COLLECTION_IMAGE.id },
    itemName: GALLERY_COLLECTION_IMAGE.name,
    itemKind: "image",
    itemThumbnail: GALLERY_COLLECTION_IMAGE.url,
    comment: {
      ...GALLERY_ASSIGNED_COMMENT,
      id: "d".repeat(64),
      text: "Crop out the sign on the left.",
      file: { name: "council-meeting-first-version.jpg", current: false, key: "f".repeat(16) },
    },
  },
];

const [GALLERY_ASSIGNED_VIDEO, GALLERY_ASSIGNED_IMAGE] = GALLERY_ASSIGNED_COMMENTS;
const galleryAlert = (row: AssignedMediaComment, kind: "assignment" | "mention" | "reply" | "resolved", n: number) => ({
  id: String(n).repeat(64),
  kind,
  ref: row.ref,
  itemName: row.itemName,
  itemKind: row.itemKind,
  itemThumbnail: row.itemThumbnail,
  commentId: kind === "assignment" ? row.comment.id : String(n).repeat(64),
  text: row.comment.text,
  by: GALLERY_COMMENT_STAFF[1],
  createdAt: row.comment.assignedAt ?? row.comment.createdAt,
});
function galleryVideoVersionAlert(
  digit: string,
  version: Pick<Extract<MediaAlert, { kind: "video_version" }>, "outcome" | "scope" | "errorCode">,
): MediaAlert {
  return {
    id: digit.repeat(64),
    kind: "video_version",
    ref: { backend: "s3", sourceId: "video-library", id: "gallery-video" },
    itemName: "Shore erosion b-roll, Sea Bright",
    itemKind: "video",
    itemThumbnail: null,
    restores: false,
    by: { uid: "gallery", name: "Alex Rivera" },
    createdAt: "2026-10-04T13:30:00.000Z",
    ...version,
  };
}
// The first alert is about a comment in the assigned list, so that list marks it as new.
const GALLERY_MEDIA_ALERTS: MediaAlert[] = [
  galleryAlert(GALLERY_ASSIGNED_VIDEO, "assignment", 1),
  {
    ...galleryAlert(GALLERY_ASSIGNED_IMAGE, "reply", 2),
    text: "The new crop is in the library. Please check the left edge.",
  },
  {
    ...galleryAlert(GALLERY_ASSIGNED_VIDEO, "mention", 3),
    text: "@Alex Rivera can you confirm the spelling in this title?",
  },
  {
    id: "4".repeat(64),
    kind: "collection_shared",
    collectionId: "gallery-shared",
    itemName: "Pinelands fire coverage",
    by: GALLERY_COMMENT_STAFF[1],
    createdAt: "2026-10-04T14:00:00.000Z",
  },
  galleryVideoVersionAlert("6", { outcome: "failed", scope: "viewing_copy", errorCode: "original_archived" }),
  galleryVideoVersionAlert("7", { outcome: "in_use", scope: "file", errorCode: null }),
  { ...galleryAlert(GALLERY_ASSIGNED_IMAGE, "resolved", 5), text: "Use the wide version on the homepage." },
];

export function useGalleryMediaTransport(): () => Promise<string> {
  const [transport] = useState(() => {
    const originalFetch = window.fetch;
    let installed = false;
    // A move changes these for the rest of the visit, as it does on the server.
    let collections: readonly MediaCollectionSummary[] = GALLERY_COLLECTIONS.map((item) => ({
      ...item,
      // Another person's private collection is not the viewer's to delete.
      deletion: item.ownerName === undefined ? { itemCount: item.itemCount ?? 3 } : undefined,
    }));
    let grants: MediaCollectionGrant[] = [];
    const privateWav = galleryWavBytes();
    const favoriteIds = new Set<string>(["voiceover-soft-spoken-station-id-01"]);
    let voiceoverReview = {
      favorite: true,
      moreLikeThis: false,
      notes: "Use this warm station identification.",
      version: 1,
      updatedAt: "2026-09-12T12:00:00.000Z",
    };
    const mediaReviews = new Map<
      string,
      { moreLikeThis: boolean; notes: string; version: number; updatedAt: string | null }
    >();
    const commentsByRef = new Map<
      string,
      Array<{
        id: string;
        authorUid: string;
        authorName: string;
        text: string;
        version: number;
        createdAt: string;
        updatedAt: string;
        canEdit: boolean;
        canResolve?: boolean;
        assignee?: { uid: string; name: string } | null;
      }>
    >();
    let mediaAlerts = GALLERY_MEDIA_ALERTS;
    const commentIdsByRequest = new Map<string, string>();
    let createdCommentCount = 0;
    const feedbackKey = (ref: unknown) => JSON.stringify(ref);
    const commentsFor = (ref: unknown) => {
      const key = feedbackKey(ref);
      const existing = commentsByRef.get(key);
      if (existing) return existing;
      const seeded = [
        {
          id: "a".repeat(64),
          authorUid: "gallery-audio",
          authorName: "Alex Rivera",
          text: "The clean opening works well for promos.",
          version: 1,
          createdAt: "2026-10-04T14:30:00.000Z",
          updatedAt: "2026-10-04T14:30:00.000Z",
          canEdit: true,
          // ?comments shows the first thread with each of its actions.
          ...(new URLSearchParams(window.location.search).has("comments") ? { canResolve: true, assignee: null } : {}),
        },
        {
          id: "b".repeat(64),
          authorUid: "producer",
          authorName: "Riley Chen",
          text: "Keep the room tone at the end for a smoother edit.",
          version: 1,
          createdAt: "2026-10-04T15:05:00.000Z",
          updatedAt: "2026-10-04T15:05:00.000Z",
          canEdit: false,
        },
      ];
      commentsByRef.set(key, seeded);
      return seeded;
    };
    const audioRecords: MediaAssetSummary[] = [
      {
        ...GALLERY_MIXED_DOCUMENT,
        id: "station-interview",
        name: "Station interview",
        originalName: "station-interview.wav",
        category: "news",
        categories: ["news"],
        tags: ["interview"],
        altText: null,
        mimeType: "audio/wav",
        kind: "audio",
        source: "upload",
        license: null,
        credit: null,
        url: "https://media.example.test/station-interview.wav",
        sizeBytes: 96_044,
        etag: '"media.station-interview.1"',
        description: "A station interview uploaded by staff.",
      },
      {
        ...GALLERY_MIXED_DOCUMENT,
        id: "voiceover-soft-spoken-station-id-01",
        name: "Station identification",
        originalName: "soft-spoken-station-id-01.wav",
        category: "news",
        categories: ["news"],
        tags: ["voiceover", "soft-spoken"],
        description: "You're watching NJ PBS.",
        altText: null,
        mimeType: "audio/wav",
        kind: "audio",
        source: "voiceover",
        license: null,
        credit: "Jordan Avery",
        sizeBytes: privateWav.byteLength,
        url: "https://admin.njpbs.org/media/voiceovers?asset=voiceover-soft-spoken-station-id-01",
        etag: '"media.voiceover-soft-spoken-station-id-01.1"',
        voiceoverTakeId: "soft-spoken-station-id-01",
        voiceover: {
          manifestVersion: 1,
          id: "soft-spoken-station-id-01",
          family_id: "station-id",
          family: "Station identification",
          take: 1,
          style: "soft-spoken",
          performer_id: "jordan-avery",
          performer_name: "Jordan Avery",
          text: "You're watching NJ PBS.",
          display_text: "You're watching NJ PBS.",
          complete: true,
          flags: [],
          duration_seconds: 1,
        },
      },
    ];
    // Recycle bin fixtures: ?binEmpty shows an empty bin. Restores remove the local row.
    const binEmpty = new URLSearchParams(window.location.search).has("binEmpty");
    const binnedMedia = binEmpty ? [] : galleryBinnedMedia();
    const binnedVideos = binEmpty ? [] : galleryBinnedVideos();
    const binnedCollections = binEmpty ? [] : galleryBinnedCollections();
    const deletedCollections = new Map<string, MediaCollectionSummary>();
    const deletedAudio = new Map<string, { asset: MediaAssetSummary; index: number }>();
    let archiveSearched = false;
    const fixtureFetch: typeof window.fetch = async (input, init) => {
      const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const url = new URL(rawUrl, window.location.href);
      const endpoint = url.pathname.split("/").pop();
      let request: Record<string, unknown> = {};
      if (typeof init?.body === "string") {
        try {
          request = JSON.parse(init.body) as Record<string, unknown>;
        } catch {
          return galleryJsonResponse({ error: "Invalid gallery fixture request." }, 400);
        }
      }
      if (endpoint === "cmsListBugReports" || endpoint === "cmsGetBugReport") {
        const delay = Number(new URLSearchParams(window.location.search).get("delay"));
        // The list arrives last, so a page that lets it push the open report down fails the shift check.
        const wait = endpoint === "cmsListBugReports" ? delay * 1.2 : delay;
        if (wait > 0) await new Promise((resolve) => window.setTimeout(resolve, wait));
        if (endpoint === "cmsListBugReports")
          return galleryJsonResponse({
            success: true,
            view: request.view,
            reports: GALLERY_REPORTS,
            truncated: false,
            sharedReportsActive: true,
          });
        const report = galleryReport(request.reportId);
        return report
          ? galleryJsonResponse({ success: true, report, audit: [], auditTruncated: false, canAdminister: false })
          : galleryJsonResponse({ error: "Report not found" }, 404);
      }
      if (endpoint === "cmsSourceMediaOriginal")
        return galleryJsonResponse({
          success: true,
          original: { state: "available", archiveTier: null, checkedAt: "2026-08-20T19:00:00.000Z" },
          notices: [],
        });
      if (endpoint === "cmsListMedia") {
        const availableRecords = [GALLERY_MIXED_IMAGE, GALLERY_MIXED_DOCUMENT, ...audioRecords];
        const requestedIds = Array.isArray(request.assetIds)
          ? new Set(request.assetIds.filter((id): id is string => typeof id === "string"))
          : null;
        const requestedKinds = Array.isArray(request.kinds)
          ? new Set(
              request.kinds.filter(
                (kind): kind is MediaAssetSummary["kind"] =>
                  kind === "image" || kind === "audio" || kind === "document",
              ),
            )
          : null;
        const listed = requestedIds
          ? availableRecords.filter((asset) => requestedIds.has(asset.id))
          : requestedKinds
            ? availableRecords.filter((asset) => requestedKinds.has(asset.kind))
            : availableRecords;
        // A search for "quarry" finds nothing here. Any other search quotes its words on the first record.
        const words = typeof request.q === "string" ? request.q : "";
        const records =
          words === "quarry"
            ? []
            : listed.map((asset, index) =>
                words && index === 0
                  ? {
                      ...asset,
                      match: {
                        field: "description",
                        excerpt: [
                          { text: "…at the " },
                          { text: words, match: true as const },
                          { text: " ferry terminal before the first boat of the morning…" },
                        ],
                      },
                    }
                  : asset,
              );
        return galleryJsonResponse({
          success: true,
          records,
          paging: "cursor",
          nextCursor: null,
          total: records.length,
          allCount: records.length,
          categoryCounts: null,
          kindCounts: null,
          page: 1,
          pageCount: null,
          ...(request.counts === true
            ? {
                counts: {
                  images: 1,
                  audio: audioRecords.length,
                  favorites: favoriteIds.size,
                  sources: {},
                },
              }
            : {}),
          ...(request.favorites === true
            ? {
                favoriteStates: records.map((asset) => ({
                  ref: { backend: "r2", id: asset.id },
                  favorite: favoriteIds.has(asset.id),
                })),
              }
            : {}),
        });
      }
      if (endpoint === "cmsSearchMedia") {
        const delay = Number(new URLSearchParams(window.location.search).get("delay"));
        await new Promise((resolve) => window.setTimeout(resolve, delay));
        const page = galleryMediaSearch(request.kinds as MediaSearchRecord["kind"][], archiveSearched);
        if (page.records[0]?.kind === "video") archiveSearched = true;
        return galleryJsonResponse(page);
      }
      if (endpoint === "cmsListSourceMedia")
        return galleryJsonResponse({
          success: true,
          records: [{ ...GALLERY_MIXED_VIDEO, sourceId: request.sourceId ?? "video-library" }],
          nextCursor: null,
          hasMore: false,
          total: 1,
        });
      if (endpoint === "cmsUploadMedia" && init?.body instanceof FormData) {
        const file = init.body.get("file") as File;
        const uploaded: MediaAssetSummary = {
          ...audioRecords[0],
          id: `uploaded-${audioRecords.length}`,
          name: String(init.body.get("name") ?? file.name),
          originalName: file.name,
          sizeBytes: file.size,
          category: String(init.body.get("category")),
          license: null,
          etag: `"media.uploaded-${audioRecords.length}.1"`,
          url: "https://media.example.test/uploaded.wav",
        };
        audioRecords.push(uploaded);
        return galleryJsonResponse({ success: true, asset: uploaded }, 201);
      }
      // A library delete moves the audio row to the bin; its Undo puts it back in place.
      if (endpoint === "cmsUpdateMediaMetadata" && request.action === "delete") {
        const index = audioRecords.findIndex((asset) => asset.id === request.assetId);
        if (index < 0) return galleryJsonResponse({ error: "This media asset changed since you opened it." }, 412);
        const [asset] = audioRecords.splice(index, 1);
        deletedAudio.set(asset.id, { asset, index });
        binnedMedia.push({
          ...asset,
          lifecycle: "tombstoned",
          tombstonedAt: "2026-08-20T19:00:00.000Z",
          purgeAfter: null,
          tombstonedByName: "Ed",
        });
        return galleryJsonResponse({
          success: true,
          changed: true,
          deleted: true,
          asset: { id: asset.id, lifecycle: "tombstoned", version: 2, etag: `"media.${asset.id}.2"` },
        });
      }
      if (endpoint === "cmsListMediaFavorites") {
        const refs = Array.isArray(request.refs) ? request.refs : [];
        return galleryJsonResponse({
          success: true,
          states: refs.map((ref) => {
            const id = typeof ref === "object" && ref !== null && "id" in ref ? String(ref.id) : "";
            return { ref, favorite: favoriteIds.has(id) };
          }),
        });
      }
      if (endpoint === "cmsSetMediaFavorite") {
        const ref = request.ref as { backend: "r2"; id: string };
        const favorite = request.favorite === true;
        const changed = favoriteIds.has(ref.id) !== favorite;
        if (favorite) favoriteIds.add(ref.id);
        else favoriteIds.delete(ref.id);
        return galleryJsonResponse({ success: true, ref, favorite, changed });
      }
      if (endpoint === "cmsSetMediaFavorites") {
        const refs = request.refs as { backend: "r2"; id: string }[];
        const favorite = request.favorite === true;
        const results = refs.map((ref) => {
          const changed = favoriteIds.has(ref.id) !== favorite;
          if (favorite) favoriteIds.add(ref.id);
          else favoriteIds.delete(ref.id);
          return { ref, favorite, changed };
        });
        return galleryJsonResponse({ success: true, favorite, results });
      }
      if (endpoint === "cmsGetMediaReview") {
        const key = feedbackKey(request.ref);
        const current = mediaReviews.get(key) ?? {
          moreLikeThis: false,
          notes: "Use this warm station identification.",
          version: 1,
          updatedAt: "2026-09-12T12:00:00.000Z",
        };
        mediaReviews.set(key, current);
        return galleryJsonResponse({ success: true, review: current });
      }
      if (endpoint === "cmsSaveMediaReview") {
        const key = feedbackKey(request.ref);
        const prior = mediaReviews.get(key);
        const current = {
          moreLikeThis: request.moreLikeThis === true,
          notes: String(request.notes ?? ""),
          version: (prior?.version ?? 0) + 1,
          updatedAt: "2026-10-05T14:00:00.000Z",
        };
        mediaReviews.set(key, current);
        return galleryJsonResponse({ success: true, review: current });
      }
      if (endpoint === "cmsListMediaComments") {
        if (request.alerts === true) {
          // ?mediaAlerts adds alerts, so the other comment specimens keep their list.
          const shown = new URLSearchParams(window.location.search).has("mediaAlerts");
          return galleryJsonResponse({ success: true, alerts: shown ? mediaAlerts : [], more: false });
        }
        if (request.assigned === true) {
          return galleryJsonResponse({ success: true, assigned: GALLERY_ASSIGNED_COMMENTS, nextCursor: null });
        }
        if (request.staff === true) return galleryJsonResponse({ success: true, staff: GALLERY_COMMENT_STAFF });
        if (typeof request.export === "string") {
          const comments = commentThreads(commentsFor(request.ref))
            .filter((thread) => threadMatches(thread, request.export as CommentFilter))
            .flatMap((thread) => [thread.comment, ...thread.replies]);
          return galleryJsonResponse({ success: true, exported: true, comments });
        }
        return galleryJsonResponse({ success: true, comments: commentsFor(request.ref), nextCursor: null });
      }
      if (endpoint === "cmsMutateMediaComment") {
        const cleared = request.clearAlerts;
        if (Array.isArray(cleared)) {
          mediaAlerts = mediaAlerts.filter(({ id }) => !cleared.includes(id));
          return galleryJsonResponse({ success: true });
        }
        const comments = commentsFor(request.ref);
        if (request.action === "create") {
          const requestKey = `${feedbackKey(request.ref)}:${String(request.requestId)}`;
          const priorId = commentIdsByRequest.get(requestKey);
          if (priorId) {
            return galleryJsonResponse({
              success: true,
              comment: comments.find((comment) => comment.id === priorId) ?? null,
            });
          }
          createdCommentCount += 1;
          const id = createdCommentCount.toString(16).padStart(64, "0");
          commentIdsByRequest.set(requestKey, id);
          const comment = {
            id,
            authorUid: "gallery-audio",
            authorName: "Alex Rivera",
            text: String(request.text ?? ""),
            version: 1,
            createdAt: "2026-10-05T14:15:00.000Z",
            updatedAt: "2026-10-05T14:15:00.000Z",
            canEdit: true,
          };
          comments.push(comment);
          return galleryJsonResponse({ success: true, comment });
        }
        const index = comments.findIndex((comment) => comment.id === request.commentId);
        if (request.action === "edit" && index >= 0) {
          const comment = {
            ...comments[index],
            text: String(request.text ?? ""),
            version: comments[index].version + 1,
            updatedAt: "2026-10-05T14:20:00.000Z",
          };
          comments[index] = comment;
          return galleryJsonResponse({ success: true, comment });
        }
        if (request.action === "delete" && index >= 0) comments.splice(index, 1);
        return galleryJsonResponse({ success: true, comment: null });
      }
      if (endpoint === "cmsVoiceoverReview" && request.action === "get-media") {
        return galleryJsonResponse({ success: true, review: voiceoverReview });
      }
      if (endpoint === "cmsVoiceoverReview" && request.action === "save-media") {
        voiceoverReview = {
          ...voiceoverReview,
          moreLikeThis: request.moreLikeThis === true,
          notes: String(request.notes ?? ""),
          version: voiceoverReview.version + 1,
          updatedAt: "2026-10-04T16:00:00.000Z",
        };
        return galleryJsonResponse({ success: true, review: voiceoverReview });
      }
      if (endpoint === "cmsGetVoiceoverAudio") {
        return new Response(new Uint8Array(privateWav).buffer, {
          status: 200,
          headers: {
            "Content-Type": "audio/wav",
            "Content-Length": String(privateWav.byteLength),
          },
        });
      }
      if (
        endpoint === "cmsCreateSourceMediaRead" &&
        request.assetId === GALLERY_COLLECTION_VIDEO.id &&
        request.action === "poster"
      ) {
        return galleryJsonResponse({
          success: true,
          access: {
            action: "poster",
            url: new URL(GALLERY_PHOTOS[0], window.location.href).href,
            expiresAt: "2036-08-20T14:00:00.000Z",
            mimeType: "image/jpeg",
            disposition: "inline",
            supportsRange: false,
            fileVersion: GALLERY_SHARED_RANGE.fileVersion,
          },
        });
      }
      if (
        endpoint === "cmsCreateSourceMediaRead" &&
        request.assetId === GALLERY_COLLECTION_VIDEO.id &&
        request.action === "preview"
      ) {
        return galleryJsonResponse({
          success: true,
          access: {
            action: "preview",
            url: galleryRangeVideo,
            expiresAt: "2036-08-20T14:00:00.000Z",
            mimeType: "video/mp4",
            disposition: "inline",
            supportsRange: true,
            fileVersion: GALLERY_SHARED_RANGE.fileVersion,
          },
        });
      }
      if (
        (endpoint === "cmsMediaMetadataBatch" || endpoint === "cmsSourceMediaMetadataBatch") &&
        request.action === "inspect"
      ) {
        return galleryJsonResponse({ batch: null });
      }
      if (endpoint === "cmsListMediaCollections" || endpoint === "cmsListMediaCollectionItems") {
        const delay = Number(new URLSearchParams(window.location.search).get("delay"));
        if (delay > 0) await new Promise((resolve) => window.setTimeout(resolve, delay));
      }
      if (endpoint === "cmsListMediaCollections" && request.lifecycle === "deleted") {
        const records = binnedCollections.filter(({ scope }) => scope === request.scope);
        return galleryJsonResponse({ success: true, collections: records, nextCursor: null, hasMore: false });
      }
      if (endpoint === "cmsMutateMediaCollection" && request.action === "delete") {
        const collection = collections.find((item) => item.id === request.collectionId);
        if (!collection) return galleryJsonResponse({ error: "Media collection not found" }, 404);
        collections = collections.filter((item) => item !== collection);
        const version = collection.version + 1;
        binnedCollections.unshift({
          id: collection.id,
          scope: collection.scope,
          name: collection.name,
          version,
          itemCount: collection.deletion?.itemCount ?? 0,
          deletedAt: galleryBinDate(0, 0),
          deletedByName: "Casey Morgan",
        });
        deletedCollections.set(collection.id, { ...collection, version: version + 1 });
        return galleryJsonResponse({ success: true, changed: true, replayed: false, version });
      }
      if (endpoint === "cmsMutateMediaCollection" && request.action === "restore") {
        const index = binnedCollections.findIndex((item) => item.id === request.collectionId);
        if (index >= 0) {
          const [binned] = binnedCollections.splice(index, 1);
          const collection = deletedCollections.get(binned.id) ?? {
            ...GALLERY_COLLECTION,
            ...binned,
            lifecycle: "archived" as const,
            version: binned.version + 1,
          };
          collections = [...collections, collection];
          return galleryJsonResponse({ success: true, changed: true, replayed: false, collection });
        }
      }
      if (endpoint === "cmsListMediaCollections") {
        const page: MediaCollectionPage = {
          success: true,
          collections: collections.filter(
            (collection) =>
              collection.lifecycle === request.lifecycle &&
              (request.scope === undefined || collectionListScope(collection) === request.scope) &&
              (request.parentId === undefined ||
                (request.scope === "shared" && request.parentId === null) ||
                collection.parentId === request.parentId),
          ),
          nextCursor: null,
          hasMore: false,
        };
        return galleryJsonResponse(page);
      }
      if (endpoint === "cmsMutateMediaCollection" && request.action === "move") {
        const collection = collections.find((item) => item.id === request.collectionId);
        if (!collection) return galleryJsonResponse({ error: "Media collection not found" }, 404);
        if (request.parentId === "5".repeat(64) && request.accessKey !== GALLERY_ACCESS_CHANGE.key) {
          return galleryJsonResponse(
            {
              error: "This move changes who can open the collection.",
              code: "media_collection_access_change",
              access: GALLERY_ACCESS_CHANGE,
            },
            409,
          );
        }
        const moved = {
          ...collection,
          parentId: request.parentId as string | null,
          version: collection.version + 1,
        };
        collections = collections.map((item) => (item.id === moved.id ? moved : item));
        return galleryJsonResponse({ success: true, changed: true, replayed: false, collection: moved });
      }
      if (endpoint === "cmsMutateMediaCollection" && request.action === "set_sharing") {
        const collection = collections.find((item) => item.id === request.collectionId);
        const person = GALLERY_STAFF.find(({ uid }) => uid === request.uid);
        if (!collection || !person) return galleryJsonResponse({ error: "Media collection not found" }, 404);
        const permission = request.permission as MediaCollectionPermission | null;
        const grant = permission && { ...person, active: true, permission };
        grants = grants.some(({ uid }) => uid === person.uid)
          ? grants.flatMap((item) => (item.uid !== person.uid ? [item] : grant ? [grant] : []))
          : [...grants, ...(grant ? [grant] : [])];
        const saved = {
          ...collection,
          version: collection.version + 1,
          shared: grants.length ? true : undefined,
        } as const;
        collections = collections.map((item) => (item.id === saved.id ? saved : item));
        return galleryJsonResponse({
          success: true,
          changed: true,
          replayed: false,
          collection: saved,
          sharing: grants,
          inherited: collection.parentId ? GALLERY_INHERITED_GRANTS : [],
        });
      }
      if (endpoint === "cmsListMediaCollectionItems" && request.staff) {
        const collection = collections.find((item) => item.id === request.collectionId);
        return galleryJsonResponse({
          success: true,
          version: collection?.version ?? 1,
          ownerName: "Casey Morgan",
          sharing: grants,
          inherited: collection?.parentId ? GALLERY_INHERITED_GRANTS : [],
          staff: GALLERY_STAFF,
        });
      }
      if (endpoint === "cmsListMediaCollectionItems") {
        if (request.collectionId === GALLERY_SHARED_COLLECTION.collection.id) {
          return galleryJsonResponse(
            request.subclipId
              ? {
                  success: true,
                  subclip: GALLERY_SHARED_RANGE,
                  canRequestProduction: false,
                  asset: {
                    ...GALLERY_COLLECTION_VIDEO,
                    fileVersion: GALLERY_SHARED_RANGE.fileVersion,
                    viewingCopy: { state: "ready", durationSeconds: 60 },
                  },
                }
              : GALLERY_SHARED_COLLECTION,
          );
        }
        const items = sortedGalleryItems(GALLERY_COLLECTION_ITEMS_PAGE.items, request);
        if (request.collectionId === GALLERY_COLLECTION_ID) {
          return galleryJsonResponse({ ...GALLERY_COLLECTION_ITEMS_PAGE, items });
        }
        const collection = collections.find((item) => item.id === request.collectionId);
        return collection
          ? galleryJsonResponse({
              ...GALLERY_COLLECTION_ITEMS_PAGE,
              collection,
              path: galleryCollectionPath(collections, collection),
              items: collection.id === GALLERY_NESTED_COLLECTION_ID ? items : [],
            })
          : binnedCollections.some((item) => item.id === request.collectionId)
            ? galleryJsonResponse(
                { error: "This collection was deleted", code: "media_collection_deleted", canRestore: true },
                404,
              )
            : galleryJsonResponse({ error: "Media collection unavailable" }, 404);
      }
      if (endpoint === "cmsListBinnedMedia") {
        const records = binnedMedia.filter((asset) => asset.kind === (request.kind === "audio" ? "audio" : "image"));
        return galleryJsonResponse({
          success: true,
          canDeletePermanently: true,
          records,
          total: records.length,
          page: 1,
          pageCount: 1,
        });
      }
      if (endpoint === "cmsRestoreMedia") {
        const index = binnedMedia.findIndex((asset) => asset.id === request.assetId);
        if (index < 0) return galleryJsonResponse({ error: "This media asset changed since you opened it." }, 412);
        binnedMedia.splice(index, 1);
        const deleted = deletedAudio.get(String(request.assetId));
        if (deleted) {
          deletedAudio.delete(deleted.asset.id);
          audioRecords.splice(deleted.index, 0, deleted.asset);
        }
        return galleryJsonResponse({
          success: true,
          changed: true,
          asset: { id: request.assetId, lifecycle: "active", version: 3, etag: '"gallery.3"' },
        });
      }
      if (endpoint === "cmsSourceVideoBin" && request.action === "list")
        return galleryJsonResponse({ records: binnedVideos, nextCursor: null });
      if (endpoint === "cmsSourceVideoBin" && request.action === "usage")
        return galleryJsonResponse({
          items:
            request.assetId === "binned-shore-erosion"
              ? [
                  {
                    collection: "cmsPosts",
                    documentId: "gallery-post",
                    title: "Shore towns brace for winter storms",
                    working: true,
                    published: true,
                  },
                ]
              : [],
          nextCursor: null,
          incomplete: false,
        });
      if (endpoint === "cmsSourceVideoBin" && request.action === "restore") {
        const index = binnedVideos.findIndex((video) => video.id === request.assetId);
        if (index < 0) return galleryJsonResponse({ error: "This video changed. Reload and try again." }, 409);
        binnedVideos.splice(index, 1);
        return galleryJsonResponse({});
      }
      if (endpoint === "cmsListMediaSources")
        return galleryJsonResponse({
          success: true,
          sources: [
            {
              id: "archive",
              label: "Archive",
              description: "Local gallery fixture",
              mediaKind: "video",
              canBrowse: true,
              canUpload: false,
              canEditMetadata: false,
              canRequestProduction: false,
              canDelete: false,
            },
          ],
        });
      if (url.hostname === "127.0.0.1" && url.port === "5001") {
        return galleryJsonResponse({ error: `No gallery fixture for ${endpoint ?? "this request"}.` }, 501);
      }
      return originalFetch(input, init);
    };
    return {
      getIdToken: async () => {
        if (!installed) {
          window.fetch = fixtureFetch;
          installed = true;
        }
        return "local-gallery-fixture";
      },
      restore: () => {
        if (window.fetch === fixtureFetch) window.fetch = originalFetch;
        installed = false;
      },
    };
  });
  useEffect(() => transport.restore, [transport]);
  return transport.getIdToken;
}
