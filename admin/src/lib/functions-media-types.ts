import type { MediaTabCounts } from "./media-session-cache";
import type { MediaMetadataBounds } from "./media-browse-metadata";
import type { MediaApprovalVersions } from "./source-media";
import type { MediaSearchMatch } from "./media-search-match";

/** The kinds the Images tab lists and filters. */
export type MediaKind = "image" | "document" | "audio";
/** Every stored media library kind. Audio appears only on the Audio tab. */
export type MediaAssetKind = MediaKind | "audio";
export type MediaSortField = "updatedAt" | "createdAt" | "name" | "sizeBytes";
export type MediaSortDirection = "asc" | "desc";

export interface MediaCategoryDefinition {
  id: string;
  label: string;
  description: string;
  order: number;
  active: boolean;
  reserved: boolean;
  version: number;
  etag: string;
  canUpload: boolean;
  canManage: boolean;
  createdAt: string | null;
  createdBy: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface ListMediaCategoriesResponse {
  success: true;
  categories: MediaCategoryDefinition[];
}

export interface MediaFocalPoint {
  x: number;
  y: number;
}

export interface MediaAssetSummary {
  id: string;
  name: string;
  originalName: string;
  category: string;
  categories: string[];
  tags: string[];
  description: string | null;
  altText: string | null;
  /** True when the nightly sweep wrote the alt text and no person has changed it. */
  altTextGenerated?: boolean;
  metadataUpdateRequested?: boolean;
  license: string | null;
  credit: string | null;
  /** The place a photo was shot, as staff typed it. Absent or null means not recorded (#832). */
  shootLocation?: string | null;
  /** The person or team that maintains the file. Absent means unassigned (#381). */
  steward?: string;
  /** Where new crops of this image start, as 0..1 fractions. Absent means center (#1490). */
  focalPoint?: MediaFocalPoint;
  mimeType: string;
  kind: MediaAssetKind;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  url: string;
  thumbnails?: { url: string; width: number; height: number }[];
  thumbnailFailed?: boolean;
  /** True when the stored file has more than one frame. Absent means unclassified. */
  animated?: boolean;
  /** A retained private original is recorded; availability is rechecked on download. */
  originalAvailable?: boolean;
  /** The retained original's file format, shown in the Download menu. */
  originalFormat?: "JPG" | "PNG" | "WEBP" | "AVIF" | "GIF";
  approvalVersions?: MediaApprovalVersions;
  source?: "upload" | "site_seed" | "voiceover" | null;
  voiceoverTakeId?: string;
  voiceover?: import("./voiceovers").VoiceoverTake & { manifestVersion: number; performer_name: string };
  lifecycle: "active";
  version: number;
  etag: string;
  createdAt: string | null;
  createdBy: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
  match?: MediaSearchMatch;
  /** When a replacement last put a new file behind this id. Absent when none is recorded. */
  fileReplacedAt?: string;
}

export interface ListMediaRequest extends MediaMetadataBounds {
  metadataUpdateRequested?: true;
  q?: string;
  assetIds?: string[];
  categories?: string[];
  kinds?: MediaAssetKind[];
  sort?: MediaSortField;
  direction?: MediaSortDirection;
  page?: number;
  /** Omit to keep the 30-row library page. The maximum is the active-library scan cap. */
  pageSize?: number;
  /** Opaque indexed-library continuation. Exact-id and self-profile reads stay on legacy paging. */
  paging?: "cursor";
  cursor?: string;
}

export interface BinnedMediaAsset extends Omit<MediaAssetSummary, "lifecycle"> {
  lifecycle: "tombstoned" | "purging";
  purgeAfter: string | null;
  tombstonedAt: string | null;
  tombstonedByName: string | null;
}

export type MediaUsageState = "working" | "published" | "deployed";

export interface MediaUsageItem {
  collection:
    | "cmsPages"
    | "cmsPosts"
    | "cmsSettings"
    | "cmsPostTemplates"
    | "cmsAuthorProfiles"
    | "cmsAuthorProfilesPublic"
    | "spotlightArchiveStories";
  documentId: string;
  /** The type of a cmsPosts record, which chooses its editor. */
  recordType?: string;
  title: string;
  /** Compares the file at the content's last save with the library's file now. */
  fileVersion?: "current" | "earlier" | "unrecorded";
  /** The filename at the last save, present only with an earlier version. */
  savedFileName?: string;
  /** True for a post or page in the recycle bin. */
  inRecycleBin?: true;
}

export interface MediaUsagePage {
  items: MediaUsageItem[];
  page: number;
  pageCount: number;
  /** How many items that this person may not open use the file. The working answer leaves out those whose published copy uses it. */
  hidden?: number;
}

export interface ListBinnedMediaResponse {
  success: true;
  canDeletePermanently?: boolean;
  records: BinnedMediaAsset[];
  total: number;
  page: number;
  pageCount: number;
}

/** Query used by the Images and Audio tabs. */
export type MediaListQuery = Required<Pick<ListMediaRequest, "q" | "categories" | "sort" | "direction" | "page">> &
  Omit<ListMediaRequest, "kinds"> & { kinds: MediaKind[] };

export interface SelfProfilePhotoListMediaRequest extends ListMediaRequest {
  /** Narrow self-service view: only this caller's staff profile images. */
  profilePhotoScope: "self";
}

interface ListMediaResponseBase {
  success: true;
  records: MediaAssetSummary[];
  page: number;
  /** Present only when the request asked with `counts: true`; never cached with the list. */
  counts?: MediaTabCounts;
  /** Favorite states for `records`, only when asked with `favorites: true`; never cached with the list. */
  favoriteStates?: { ref: { backend: "r2"; id: string }; favorite: boolean }[];
}

export type ListMediaResponse = ListMediaResponseBase &
  (
    | {
        paging?: undefined;
        total: number;
        allCount: number;
        pageCount: number;
        categoryCounts: Record<string, number>;
        kindCounts: Partial<Record<MediaKind, number>>;
        nextCursor?: undefined;
      }
    | {
        paging: "cursor";
        nextCursor: string | null;
        /** Exact only after the indexed scan reaches its terminal page. */
        total: number | null;
        /** Exact only for a terminal, unfiltered indexed scan. */
        allCount: number | null;
        pageCount: null;
        categoryCounts: null;
        kindCounts: null;
      }
  );

export interface MediaCorpusRequest {
  cursor?: string;
  limit?: number;
}

export interface MediaCorpusResponse {
  success: true;
  records: MediaAssetSummary[];
  nextCursor: string | null;
}
