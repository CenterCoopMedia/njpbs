import type { AccessTier } from "../../../packages/content-core/src/rbac";
import { HttpError, postFunction, type MediaAssetSummary } from "./functions";
import type { MediaAssetRef } from "./media-identity";
import type { SourceMediaAssetSummary } from "./source-media";

export const MEDIA_COLLECTION_COLORS = ["slate", "blue", "green", "gold", "red", "purple"] as const;
export type MediaCollectionColor = (typeof MEDIA_COLLECTION_COLORS)[number];
export type MediaCollectionScope = "private" | "all_staff";
/** A list can also ask for the private collections that colleagues shared with the account. */
export type MediaCollectionListScope = MediaCollectionScope | "shared";
export const MEDIA_COLLECTION_LIST_SCOPES = ["private", "shared", "all_staff"] as const;
export type MediaCollectionLifecycle = "active" | "archived";
export type MediaCollectionPermission = "view" | "organize" | "manage_sharing";
export type MediaCollectionAsset = MediaAssetSummary | SourceMediaAssetSummary;
export type MediaCollectionSubclipRef = { backend: "subclip"; id: string };
export type MediaCollectionItemRef = MediaAssetRef | MediaCollectionSubclipRef;

export function mediaCollectionRefKey(ref: MediaCollectionItemRef): string {
  return ref.backend === "s3"
    ? JSON.stringify([ref.backend, ref.sourceId, ref.id])
    : JSON.stringify([ref.backend, ref.id]);
}

/** An older or incomplete response cannot prove which requested refs changed. */
export function confirmedCollectionChangedRefs<Ref extends MediaCollectionItemRef>(
  result: { changed: boolean; replayed: boolean; changedRefs?: MediaCollectionItemRef[] },
  requested: readonly Ref[],
): Ref[] | null {
  if (!result.changed || result.replayed || !Array.isArray(result.changedRefs) || result.changedRefs.length === 0)
    return null;
  const requestedRefs = new Map(requested.map((ref) => [mediaCollectionRefKey(ref), ref]));
  const seen = new Set<string>();
  const refs: Ref[] = [];
  for (const candidate of result.changedRefs) {
    if (
      !candidate ||
      typeof candidate.id !== "string" ||
      !candidate.id ||
      !["r2", "s3", "subclip"].includes(candidate.backend) ||
      (candidate.backend === "s3" && (typeof candidate.sourceId !== "string" || !candidate.sourceId))
    )
      return null;
    const key = mediaCollectionRefKey(candidate);
    const ref = requestedRefs.get(key);
    if (!ref || seen.has(key)) return null;
    seen.add(key);
    refs.push(ref);
  }
  return refs;
}

export interface MediaCollectionSummary {
  id: string;
  scope: MediaCollectionScope;
  name: string;
  description: string;
  color?: MediaCollectionColor;
  lifecycle: MediaCollectionLifecycle;
  version: number;
  membershipVersion: number;
  cover: MediaCollectionAsset | null;
  canEdit: boolean;
  access?: MediaCollectionPermission;
  shared?: true;
  /** Present only when a colleague owns the collection. Null when that account has no name. */
  ownerName?: string | null;
  /** The collection this one is inside, or null at the top level. Absent when the account cannot open that one. */
  parentId?: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  /** Only the owner of a private collection receives its count. */
  itemCount?: number;
  /** Present when the account may delete the collection. The files it counts stay in the library. */
  deletion?: { itemCount: number };
}

/** A deleted collection in the recycle bin. Its files, sharing and pins are kept for a restore. */
export interface BinnedMediaCollection {
  id: string;
  scope: MediaCollectionScope;
  name: string;
  version: number;
  itemCount: number;
  deletedAt: string;
  deletedByName: string;
}

export interface MediaCollectionGrant {
  uid: string;
  name: string | null;
  active: boolean;
  permission: MediaCollectionPermission;
}

export const COLLECTION_PERMISSIONS: { value: MediaCollectionPermission; label: string; result: string }[] = [
  { value: "view", label: "Can view", result: "can view" },
  { value: "organize", label: "Can organize", result: "can view and organize" },
  { value: "manage_sharing", label: "Can organize and share", result: "can organize and share" },
];
export const UNNAMED_STAFF = "Staff member without a name";

export function collectionPermissionLabel(permission: MediaCollectionPermission): string {
  return COLLECTION_PERMISSIONS.find(({ value }) => value === permission)?.label ?? permission;
}

/** Access from a collection above this one. `from` is null when the account cannot open that collection. */
export interface MediaCollectionInheritedGrant extends MediaCollectionGrant {
  from: { id: string; name: string } | null;
}

/** What a move does to one person's access. Null means no access. */
export interface MediaCollectionAccessChange {
  uid: string;
  name: string | null;
  before: MediaCollectionPermission | null;
  after: MediaCollectionPermission | null;
}

/** The server refuses a move that gives or takes access until the request returns this key. */
export function moveAccessChange(error: unknown): { key: string; changes: MediaCollectionAccessChange[] } | null {
  return error instanceof HttpError && error.data.code === "media_collection_access_change"
    ? (error.data.access as { key: string; changes: MediaCollectionAccessChange[] })
    : null;
}

export interface SharingPerson {
  uid: string;
  name: string;
  accessTier?: AccessTier;
  /** Present only when another person has the same name and access level. */
  email?: string;
}

export interface MediaCollectionSharing {
  success: true;
  version: number;
  ownerName: string | null;
  sharing: MediaCollectionGrant[];
  inherited: MediaCollectionInheritedGrant[];
  /** The people who can be chosen, without the owner. */
  staff: SharingPerson[];
}

/** The list that holds a collection. A collection from a colleague is private to its owner. */
export function collectionListScope(collection: MediaCollectionSummary): MediaCollectionListScope {
  return collection.ownerName === undefined ? collection.scope : "shared";
}

export const COLLECTION_BADGE_LABELS = { private: "Private", shared: "Shared", all_staff: "All staff" } as const;
export const COLLECTION_GROUP_LABELS = {
  private: "Private collections",
  shared: "Shared with me",
  all_staff: "Shared with all staff",
} as const;

/** The server refuses a deeper collection. The top level counts as one. */
export const MAX_COLLECTION_DEPTH = 5;

/** Moving a collection or making one inside it changes its owner's tree, so a sharing grant does not allow it. */
export function canArrangeCollection(collection: MediaCollectionSummary): boolean {
  return (
    collection.canEdit &&
    collection.lifecycle === "active" &&
    (collection.scope === "all_staff" || collection.itemCount !== undefined)
  );
}

/** Tells apart collections with the same name in a list that mixes levels. */
export function collectionPlaceLabel(
  collection: MediaCollectionSummary,
  records: readonly MediaCollectionSummary[],
): string | null {
  if (!collection.parentId) return null;
  const parent = records.find((record) => record.id === collection.parentId);
  return parent ? `Inside ${parent.name}` : "Inside another collection";
}

/** Who can bring back a deleted collection, or null when the error is about something else. */
export function deletedCollection(error: unknown): { canRestore: boolean } | null {
  return error instanceof HttpError && error.data.code === "media_collection_deleted"
    ? { canRestore: error.data.canRestore === true }
    : null;
}

/** True when someone else changed the collection first. A refusal with its own code explains itself. */
export type MediaCollectionItemSort = "added" | "name" | "modified" | "type";
export interface MediaCollectionItemOrder {
  sort: MediaCollectionItemSort;
  direction: "asc" | "desc";
}

/** The server sorts by name, modified date or type only up to a number of items. */
export function isCollectionSortTooLarge(error: unknown): boolean {
  return error instanceof HttpError && error.data.code === "media_collection_sort_too_large";
}

export function isCollectionConflict(error: unknown): boolean {
  return (
    error instanceof HttpError &&
    error.status === 409 &&
    (error.data.code === undefined || error.data.code === "media_collection_conflict")
  );
}

export type MediaCollectionItem =
  | {
      ref: MediaAssetRef;
      addedAt: string;
      available: true;
      asset: MediaCollectionAsset;
    }
  | {
      ref: MediaAssetRef;
      addedAt: string;
      available: false;
    };

type SavedRange = {
  name: string;
  fileVersion: string;
  inMs: number;
  outMs: number;
  state: "current" | "replaced" | "unavailable";
};

export type MediaCollectionSubclip = {
  ref: MediaCollectionSubclipRef;
  addedAt: string;
} & (
  | {
      available: true;
      subclip: SavedRange;
      /** The clip's source video, for its poster. */
      asset?: SourceMediaAssetSummary;
    }
  | { available: false }
);

export interface MediaCollectionPage {
  success: true;
  collections: MediaCollectionSummary[];
  pinnedCollections?: MediaCollectionSummary[];
  nextCursor: string | null;
  hasMore: boolean;
}

export interface MediaCollectionItemPage {
  success: true;
  collection: MediaCollectionSummary;
  /** The collections above this one that the account can open, top level first. First page only. */
  path?: { id: string; name: string }[];
  items: MediaCollectionItem[];
  subclips?: MediaCollectionSubclip[];
  /** Whether this page left out files that a colleague's collection holds and this account cannot open. */
  withheld?: boolean;
  nextCursor: string | null;
  /** The items after this page when sorted by name, modified date or type. The next pages ask for them by id. */
  remainingIds?: string[];
  hasMore: boolean;
}

export type MediaCollectionMutation =
  | {
      action: "create";
      requestId: string;
      scope: MediaCollectionScope;
      name: string;
      description?: string;
      color?: MediaCollectionColor;
      parentId?: string;
    }
  | {
      action: "move";
      requestId: string;
      collectionId: string;
      baseVersion: number;
      parentId: string | null;
      /** Accepts the access changes that the server listed. */
      accessKey?: string;
    }
  | {
      action: "update";
      requestId: string;
      collectionId: string;
      baseVersion: number;
      name?: string;
      description?: string;
      color?: MediaCollectionColor;
      coverRef?: MediaAssetRef | null;
    }
  | {
      action: "archive" | "restore";
      requestId: string;
      collectionId: string;
      baseVersion: number;
    }
  | {
      action: "set_sharing";
      requestId: string;
      collectionId: string;
      baseVersion: number;
      uid: string;
      /** Null removes the person. */
      permission: MediaCollectionPermission | null;
    };

export function listMediaCollections(
  token: string | null,
  query: {
    lifecycle: MediaCollectionLifecycle;
    cursor?: string;
    limit?: number;
    pinnedIds?: string[];
    /** Leave parentId out for every level. Null is the top level, or each collection that was shared directly. */
  } & ({ scope: MediaCollectionListScope; parentId?: null } | { scope?: undefined; parentId: string }),
) {
  return postFunction<MediaCollectionPage>("cmsListMediaCollections", token, query);
}

/** The deleted collections that the account may restore, newest first. */
export function listBinnedCollections(
  token: string | null,
  query: { scope: MediaCollectionScope; cursor?: string },
  signal?: AbortSignal,
) {
  return postFunction<{ success: true; collections: BinnedMediaCollection[]; nextCursor: string | null }>(
    "cmsListMediaCollections",
    token,
    { ...query, lifecycle: "deleted", limit: 30 },
    {},
    { signal },
  );
}

export function listMediaCollectionItems(
  token: string | null,
  query: { collectionId: string } & (
    | ({ cursor?: string; limit?: number; itemIds?: undefined } & Partial<MediaCollectionItemOrder>)
    | { itemIds: string[] }
  ),
) {
  return postFunction<MediaCollectionItemPage>("cmsListMediaCollectionItems", token, query);
}

/** Who can open the collection and who can be added. The server refuses an account that cannot share it. */
export function readMediaCollectionSharing(token: string | null, collectionId: string) {
  return postFunction<MediaCollectionSharing>("cmsListMediaCollectionItems", token, { collectionId, staff: true });
}

export function openMediaCollectionSubclip(
  token: string | null,
  collectionId: string,
  subclipId: string,
  signal: AbortSignal,
) {
  return postFunction<{
    success: true;
    subclip: SavedRange;
    asset: SourceMediaAssetSummary;
    canRequestProduction: boolean;
  }>("cmsListMediaCollectionItems", token, { collectionId, subclipId }, {}, { signal });
}

export function mutateMediaCollection(token: string | null, request: MediaCollectionMutation) {
  return postFunction<{
    success: true;
    changed: boolean;
    replayed: boolean;
    collection: MediaCollectionSummary;
    /** Present when the account can share the collection. */
    sharing?: MediaCollectionGrant[];
    inherited?: MediaCollectionInheritedGrant[];
  }>("cmsMutateMediaCollection", token, request, {}, { appCheck: true });
}

/** Moves the collection to the recycle bin. No file changes. The version is the one a restore needs. */
export function deleteMediaCollection(
  token: string | null,
  request: { requestId: string; collectionId: string; baseVersion: number },
) {
  return postFunction<{ success: true; changed: boolean; replayed: boolean; version: number }>(
    "cmsMutateMediaCollection",
    token,
    { action: "delete", ...request },
    {},
    { appCheck: true },
  );
}

export function setMediaCollectionItems(
  token: string | null,
  request: {
    collectionId: string;
    requestId: string;
    baseMembershipVersion: number;
    present: boolean;
    refs: MediaCollectionItemRef[];
    subclipAssetId?: string;
  },
) {
  return postFunction<{
    success: true;
    collectionId: string;
    changed: boolean;
    replayed: boolean;
    version: number;
    membershipVersion: number;
    changedRefs?: MediaCollectionItemRef[];
    hiddenChangedCount?: number;
  }>("cmsSetMediaCollectionItems", token, request, {}, { appCheck: true });
}
