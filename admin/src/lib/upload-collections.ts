// Adds an uploaded file to the collection chosen for it. Images, PDFs and audio, files that were
// already in the library, and the retry for every kind (videos too) use this one path. A new video
// is placed by the server when its upload completes. The server checks that the account may
// organize the collection and that it is not archived, so nothing here grants access.
import { HttpError, type MediaAssetSummary } from "./functions";
import { listMediaCollectionItems, setMediaCollectionItems, type MediaCollectionItemRef } from "./media-collections";
import type { MediaAssetRef } from "./media-identity";
import { failureMessage } from "./upload-failure";
import { updateUploadRow, uploadSession, type UploadCollection, type UploadPlacement } from "./upload-batch-store";

type GetIdToken = () => Promise<string>;

const additions = new Map<string, number>();
const listeners = new Set<() => void>();

/** Counts the uploads added to a collection in this tab, so its open page can show them. */
export function collectionAdditions(collectionId: string): number {
  return additions.get(collectionId) ?? 0;
}

export function subscribeCollectionAdditions(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function noteCollectionAddition(collectionId: string) {
  additions.set(collectionId, collectionAdditions(collectionId) + 1);
  for (const listener of listeners) listener();
}

/** The membership version in a conflict answer: someone else changed the collection's items first. */
function conflictVersion(error: unknown): number | null {
  if (!(error instanceof HttpError) || error.data.code !== "media_collection_conflict") return null;
  const version = (error.data.collection as { membershipVersion?: unknown } | undefined)?.membershipVersion;
  return typeof version === "number" && Number.isSafeInteger(version) && version > 0 ? version : null;
}

async function addToCollection(getIdToken: GetIdToken, collectionId: string, ref: MediaAssetRef) {
  const { collection } = await listMediaCollectionItems(await getIdToken(), { collectionId, limit: 1 });
  await addRefsToCollection(getIdToken, collectionId, [ref], collection.membershipVersion);
}

/**
 * Tokens for the account signed in now. `getIdToken` answers for whoever is signed in when it is
 * called, so work with several requests must stop when that account changes.
 */
export function sessionTokenGetter(getIdToken: GetIdToken, message: string): GetIdToken {
  const session = uploadSession();
  return async () => {
    const token = await getIdToken();
    if (uploadSession() !== session) throw new Error(message);
    return token;
  };
}

/**
 * Adds or removes up to 30 items. The change does not depend on the other items, so after a
 * conflict it goes again on the version that the server sent. A repeat changes nothing.
 * `retried` says that the collection had other changes, so a list on screen is out of date.
 */
export async function setCollectionRefs(
  getIdToken: GetIdToken,
  change: Parameters<typeof setMediaCollectionItems>[1],
  saveRetry?: (request: Parameters<typeof setMediaCollectionItems>[1]) => void,
): Promise<Awaited<ReturnType<typeof setMediaCollectionItems>> & { retried: boolean }> {
  let request = change;
  for (;;) {
    try {
      return { ...(await setMediaCollectionItems(await getIdToken(), request)), retried: request !== change };
    } catch (error) {
      const version = conflictVersion(error);
      if (version === null || version <= request.baseMembershipVersion) throw error;
      request = {
        ...request,
        requestId: crypto.randomUUID().replaceAll("-", ""),
        baseMembershipVersion: version,
      };
      saveRetry?.(request);
    }
  }
}

export async function addRefsToCollection(
  getIdToken: GetIdToken,
  collectionId: string,
  refs: readonly MediaCollectionItemRef[],
  membershipVersion: number,
) {
  await setCollectionRefs(getIdToken, {
    collectionId,
    requestId: crypto.randomUUID().replaceAll("-", ""),
    baseMembershipVersion: membershipVersion,
    present: true,
    refs: [...refs],
  });
  noteCollectionAddition(collectionId);
}

// One add at a time, so the files of one batch do not conflict with each other.
let lastAdd: Promise<unknown> = Promise.resolve();

/** Adds the file and reports each state. A failure carries its own retry; nothing is thrown. */
export function placeUpload(
  getIdToken: GetIdToken,
  collection: UploadCollection,
  ref: MediaAssetRef,
  report: (placement: UploadPlacement) => void,
) {
  const getSessionToken = sessionTokenGetter(getIdToken, "Sign in again to add this file.");
  report({ collection, state: "adding" });
  lastAdd = lastAdd.then(async () => {
    try {
      await addToCollection(getSessionToken, collection.id, ref);
      report({ collection, state: "added" });
    } catch (error) {
      report({
        collection,
        state: "failed",
        error: failureMessage(error, "Try again."),
        retry: () => placeUpload(getIdToken, collection, ref, report),
      });
    }
  });
}

/** Places a library upload and keeps its tray row current. */
export function placeLibraryUpload(
  getIdToken: GetIdToken,
  owner: string,
  id: string,
  asset: MediaAssetSummary,
  collection: UploadCollection,
) {
  placeUpload(getIdToken, collection, { backend: "r2", id: asset.id }, (placement) =>
    updateUploadRow(owner, id, { placement }),
  );
}
