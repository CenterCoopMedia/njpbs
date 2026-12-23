"use strict";

const { FieldPath, FieldValue, Timestamp } = require("firebase-admin/firestore");
const logger = require("firebase-functions/logger");
const { cmsOnRequest } = require("./lib/cms-edge");
const { db } = require("./lib/firebase");
const { requirePrincipal, verifyAppCheckToken } = require("./lib/auth");
const { isApprovedActiveAccount } = require("./lib/active-account");
const { registeredPrincipalFromUserDoc } = require("./lib/principal");
const { can, hasCapability } = require("./lib/rbac");
const { JsonRequestError, validateBoundedJsonRequest } = require("./lib/http-json");
const { adminLogEntry, AUDIT_COLLECTIONS } = require("./lib/audit");
const { canonicalMediaAssetRef } = require("./lib/media-asset-ref");
const {
  assertMediaAssetAvailable,
  MediaAssetUnavailableError,
  resolveMediaAssets,
} = require("./lib/media-asset-resolver");
const { canUseCollections } = require("./lib/media-access");
const { writeCollectionSharedAlert } = require("./lib/media-alerts");
const { authorizeMediaSource } = require("./lib/media-sources");
const { staffNames } = require("./lib/source-media-uploader");
const {
  COLLECTION_PERMISSIONS,
  COLLECTION_SCHEMA_VERSION,
  MAX_COLLECTION_DEPTH,
  MAX_COLLECTION_ITEM_BATCH,
  MAX_COLLECTION_ITEM_SCAN,
  MAX_COLLECTION_SHARES,
  MediaCollectionValidationError,
  accessChangeKey,
  accessChanges,
  canDeleteCollection,
  canonicalCollectionItemRef,
  collectionDocumentId,
  collectionItemDocumentId,
  collectionPermission,
  collectionRequestDocumentId,
  encodeCursor,
  grantedPermission,
  heldPermission,
  itemCursorBinding,
  parseCollectionItemRef,
  parseListCollectionItemsRequest,
  parseListCollectionsRequest,
  parseMutateCollectionRequest,
  parseSetCollectionItemsRequest,
  requestFingerprint,
  sameCollectionName,
  storedCollection,
  storedCollectionItem,
  timestampIso,
  timestampParts,
} = require("./lib/media-collections");
const { runReadOnlyTransaction } = require("./lib/read-only-transaction");
const { listSharingStaff, readStaffAccounts } = require("./lib/staff-directory");
const {
  assertCurrentSubclip,
  canAccessSubclipSource,
  presentCollectionSubclip,
  readOwnedCollectionSubclip,
  storedCollectionSubclip,
  subclipSourceRef,
} = require("./lib/media-collection-subclips");
const { MAX_SORTED_COLLECTION_ITEMS, sortCollectionItems } = require("./lib/media-collection-sort");

const COLLECTIONS_COLLECTION = "mediaCollections";
const COLLECTION_ITEMS_COLLECTION = "items";
const COLLECTION_REQUESTS_COLLECTION = "requests";
const MAX_COLLECTIONS_JSON_BYTES = 64 * 1024;
const ACCESS_DENIED_MESSAGE = "Media collection access denied";
const COLLECTION_NOT_FOUND_MESSAGE = "Media collection not found";
const COLLECTION_CONFLICT_MESSAGE = "Media collection changed. Reload and try again";
const ITEM_UNAVAILABLE_MESSAGE = "Media collection item is unavailable";

class MediaCollectionRejection extends Error {
  constructor(status, message, code = null, data = null) {
    super(message);
    this.name = "MediaCollectionRejection";
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

function privateNoStore(res) {
  res.set("Cache-Control", "private, no-store");
}

function requirePost(req, res) {
  privateNoStore(res);
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed" });
    return false;
  }
  validateBoundedJsonRequest(req, MAX_COLLECTIONS_JSON_BYTES);
  return true;
}

function defaultRegistry() {
  return require("./source-media").runtimeRegistry();
}

function collectionReference(firestore, collectionId) {
  return firestore.collection(COLLECTIONS_COLLECTION).doc(collectionId);
}

function itemReference(collectionRef, ref) {
  return collectionRef.collection(COLLECTION_ITEMS_COLLECTION).doc(collectionItemDocumentId(ref));
}

function requestReference(collectionRef, actorUid, requestId) {
  return collectionRef.collection(COLLECTION_REQUESTS_COLLECTION).doc(collectionRequestDocumentId(actorUid, requestId));
}

async function readSnapshots(firestore, references) {
  if (references.length === 0) return [];
  if (typeof firestore.getAll === "function") return firestore.getAll(...references);
  return Promise.all(references.map((reference) => reference.get()));
}

async function transactionSnapshots(transaction, references) {
  if (references.length === 0) return [];
  if (typeof transaction.getAll === "function") return transaction.getAll(...references);
  return Promise.all(references.map((reference) => transaction.get(reference)));
}

async function requireCollectionActor(firestore, req, requirePrincipalFn, isActiveFn) {
  const actor = await requirePrincipalFn(req, { includeAccountStatus: true });
  const approvedActive =
    typeof actor.approvedActive === "boolean" ? actor.approvedActive : await isActiveFn(firestore, actor.uid);
  if (!approvedActive || !canUseCollections(actor.principal)) {
    throw new MediaCollectionRejection(403, ACCESS_DENIED_MESSAGE);
  }
  return { ...actor, approvedActive };
}

async function assertActiveCollectionActor(transaction, firestore, actor) {
  // Current media authority joins each attempt's read set, including receipt replays.
  const snapshot = await transaction.get(firestore.collection("users").doc(actor.uid));
  const principal = await registeredPrincipalFromUserDoc(firestore, actor.uid, snapshot.data(), transaction);
  if (!snapshot.exists || !canUseCollections(principal)) {
    throw new MediaCollectionRejection(403, ACCESS_DENIED_MESSAGE);
  }
  return principal;
}

function assertCollectionAccess(actor, collection, required = "view") {
  const permission = collectionPermission(actor.uid, collection);
  if (
    collection?.lifecycle === "deleted" &&
    (canDeleteCollection(actor, collection) || heldPermission(actor.uid, collection))
  ) {
    throw new MediaCollectionRejection(404, "This collection was deleted", "media_collection_deleted", {
      canRestore: canDeleteCollection(actor, collection),
    });
  }
  if (!permission) {
    throw new MediaCollectionRejection(404, COLLECTION_NOT_FOUND_MESSAGE);
  }
  if (
    (required === "manage_sharing" && permission !== required) ||
    (required === "organize" && permission === "view")
  ) {
    throw new MediaCollectionRejection(403, ACCESS_DENIED_MESSAGE);
  }
  return collection;
}

function currentSummary(actor, collectionId, collection) {
  const access = collectionPermission(actor.uid, collection);
  return {
    id: collectionId,
    scope: collection.scope,
    name: collection.name,
    description: collection.description,
    color: collection.color || "slate",
    lifecycle: collection.lifecycle,
    version: collection.version,
    membershipVersion: collection.membershipVersion,
    cover: null,
    canEdit: access !== "view",
    access,
    ...(collection.sharing.length + collection.inherited.length > 0 ? { shared: true } : {}),
    // A delegate learns where the collection sits only when a grant above it opens that place.
    ...(collection.parentId &&
    collection.ownerUid !== undefined &&
    collection.ownerUid !== actor.uid &&
    !grantedPermission(collection.inherited, actor.uid)
      ? {}
      : { parentId: collection.parentId }),
    createdAt: timestampIso(collection.createdAt),
    updatedAt: timestampIso(collection.updatedAt),
    ...(collection.ownerUid === actor.uid ? { itemCount: collection.itemCount } : {}),
    // Only a person who can delete the collection reads how many items the delete leaves in the library.
    ...(canDeleteCollection(actor, collection) ? { deletion: { itemCount: collection.itemCount } } : {}),
  };
}

/** The grants with names. An account that is no longer active stays in the list, so its grant can be removed. */
async function presentSharing(firestore, collection) {
  const accounts = await readStaffAccounts(
    firestore,
    collection.sharing.map((grant) => grant.uid),
  );
  return collection.sharing.map(({ uid, permission }) => ({ uid, permission, ...accounts.get(uid) }));
}

/** The access that comes from collections above. A person who cannot open that place does not get its name. */
async function presentInherited(firestore, actor, collection) {
  const { inherited } = collection;
  const accounts = await readStaffAccounts(
    firestore,
    inherited.map((grant) => grant.uid),
  );
  const isOwner = collection.ownerUid === actor.uid;
  return [...accounts].map(([uid, account]) => {
    const permission = grantedPermission(inherited, uid);
    const index = inherited.findIndex((grant) => grant.uid === uid && grant.permission === permission);
    const { from } = inherited[index];
    // Grants are nearest first, so one from this place or above it opens this place.
    const above = inherited.slice(inherited.findIndex((grant) => grant.from.id === from.id));
    return {
      uid,
      permission,
      ...account,
      from: isOwner || grantedPermission(above, actor.uid) ? from : null,
    };
  });
}

function conflict(actor, collectionId, collection, revision) {
  return new MediaCollectionRejection(409, COLLECTION_CONFLICT_MESSAGE, "media_collection_conflict", {
    revision,
    ...(collection.lifecycle === "deleted" ? {} : { collection: currentSummary(actor, collectionId, collection) }),
  });
}

function storedCollectionOrThrow(snapshot) {
  const collection = snapshot.exists ? storedCollection(snapshot.data()) : null;
  if (snapshot.exists && !collection) {
    throw new Error(`Media collection ${snapshot.id} has invalid stored data`);
  }
  return collection;
}

/**
 * Access depends on the collection and every collection above it. Separate reads could join two states that
 * never existed together, so `work` gets one `read` for references and queries that sees a single moment.
 */
function readAtOneMoment(firestore, work) {
  return runReadOnlyTransaction(firestore, (transaction) => work((target) => transaction.get(target)));
}

/** `read` must belong to one transaction, as in readAtOneMoment. */
async function readAuthorizedCollection(firestore, actor, collectionId, required, read) {
  const ref = collectionReference(firestore, collectionId);
  return (await readAccessibleCollection(firestore, actor, ref, read, required)).collection;
}

async function readAccessibleCollection(firestore, actor, ref, read, required = "view") {
  const snapshot = await read(ref);
  const collection = await withInheritedAccess(firestore, snapshot, read);
  return { snapshot, collection: assertCollectionAccess(actor, collection, required) };
}

function chainGrants(chain) {
  return chain.flatMap(({ id, collection }) =>
    collection.sharing.map((grant) => ({ ...grant, from: { id, name: collection.name } })),
  );
}

/** The stored collection with the grants on every collection above it, which apply to it too. */
async function withInheritedAccess(firestore, snapshot, read) {
  const collection = storedCollectionOrThrow(snapshot);
  if (!collection?.parentId || collection.scope === "all_staff") return collection;
  return { ...collection, inherited: chainGrants(await readCollectionChain(firestore, collection.parentId, read)) };
}

/** Collections on one page share parents, so each parent is read once. */
function readOnce(read) {
  const reads = new Map();
  return (ref) => {
    if (!reads.has(ref.id)) reads.set(ref.id, read(ref));
    return reads.get(ref.id);
  };
}

/** Read a collection and each one above it, nearest first. An unknown first id returns an empty list. */
async function readCollectionChain(firestore, collectionId, read) {
  const chain = [];
  for (let id = collectionId; id; id = chain.at(-1).collection.parentId) {
    const collection = storedCollectionOrThrow(await read(collectionReference(firestore, id)));
    if (!collection && chain.length === 0) break;
    if (!collection || chain.length === MAX_COLLECTION_DEPTH) {
      throw new Error(`Media collection ${collectionId} has invalid parents`);
    }
    chain.push({ id, collection });
  }
  return chain.map(({ id, collection }, index) => ({
    id,
    collection: { ...collection, inherited: chainGrants(chain.slice(index + 1)) },
  }));
}

/** The breadcrumb, top level first. It stops below the first collection the actor cannot open. */
async function readCollectionPath(firestore, actor, collection, read) {
  const chain = await readCollectionChain(firestore, collection.parentId, read);
  const hidden = chain.findIndex((entry) => !collectionPermission(actor.uid, entry.collection));
  return (hidden === -1 ? chain : chain.slice(0, hidden))
    .map((entry) => ({ id: entry.id, name: entry.collection.name }))
    .reverse();
}

function assertActiveCollection(collection) {
  if (collection.lifecycle !== "active") {
    throw new MediaCollectionRejection(409, "Archived collections cannot change items");
  }
  return collection;
}

async function requireActiveUploadCollection(firestore, actor, collectionId, read) {
  return assertActiveCollection(await readAuthorizedCollection(firestore, actor, collectionId, "organize", read));
}

function sameRef(left, right) {
  return (
    (left === null && right === null) ||
    (left !== null && right !== null && canonicalCollectionItemRef(left) === canonicalCollectionItemRef(right))
  );
}

async function resolveCollectionCovers({ firestore, actor, records, registryFn, authorizeFn }) {
  const memberships = await readSnapshots(
    firestore,
    records
      .map(({ document, collection }) =>
        collection.coverRef ? itemReference(document.ref, collection.coverRef) : null,
      )
      .filter(Boolean),
  );
  let membershipIndex = 0;
  const admitted = records.map(({ collection }) => {
    if (!collection.coverRef) return null;
    const snapshot = memberships[membershipIndex++];
    const ref = snapshot?.exists ? storedCollectionItem(snapshot.data()) : null;
    return ref && sameRef(ref, collection.coverRef) ? ref : null;
  });
  const unique = new Map();
  for (const ref of admitted) {
    if (ref) unique.set(canonicalMediaAssetRef(ref), ref);
  }
  const refs = [...unique.values()];
  const resolved = await resolveMediaAssets({
    firestore,
    actor,
    refs,
    registryFn,
    authorizeFn,
  });
  const byRef = new Map(
    resolved.map((record) => [canonicalMediaAssetRef(record.ref), record.available ? record.summary : null]),
  );
  return admitted.map((ref) => (ref ? (byRef.get(canonicalMediaAssetRef(ref)) ?? null) : null));
}

async function presentCollections({ firestore, actor, records, registryFn, authorizeFn }) {
  const covers = await resolveCollectionCovers({
    firestore,
    actor,
    records,
    registryFn,
    authorizeFn,
  });
  const colleagues = (collection) => collection.ownerUid !== undefined && collection.ownerUid !== actor.uid;
  const owners = await readStaffAccounts(
    firestore,
    records.flatMap(({ collection }) => (colleagues(collection) ? [collection.ownerUid] : [])),
  );
  return records.map(({ document, collection }, index) => ({
    ...currentSummary(actor, document.id, collection),
    cover: covers[index],
    ...(colleagues(collection) ? { ownerName: owners.get(collection.ownerUid).name } : {}),
  }));
}

// A stored grant is exactly these two fields, so an account's grant equals one of these values.
function whereGranted(query, uid) {
  return query.where(
    "sharing",
    "array-contains-any",
    COLLECTION_PERMISSIONS.map((permission) => ({ uid, permission })),
  );
}

// Firestore accepts at most 30 values for one "in" filter.
function queriesInside(firestore, parentIds) {
  const queries = [];
  for (let index = 0; index < parentIds.length; index += 30) {
    queries.push(
      firestore.collection(COLLECTIONS_COLLECTION).where("parentId", "in", parentIds.slice(index, index + 30)),
    );
  }
  return queries;
}

/** Every collection that a colleague's grant opens: the shared ones, and all levels inside them. */
async function readReachableCollections(firestore, uid, read) {
  const found = new Map();
  let { docs } = await read(whereGranted(firestore.collection(COLLECTIONS_COLLECTION), uid));
  while (docs.length > 0) {
    const added = docs.filter((document) => !found.has(document.id));
    for (const document of added) found.set(document.id, document);
    const pages = await Promise.all(
      queriesInside(
        firestore,
        added.map((document) => document.id),
      ).map((query) => read(query)),
    );
    docs = pages.flatMap((page) => page.docs);
  }
  return [...found.values()];
}

/** Newest first, with the id for a tie, as the queries order it. */
function comparePlaces(left, right) {
  return (
    right.seconds - left.seconds ||
    right.nanoseconds - left.nanoseconds ||
    (left.id < right.id ? 1 : left.id > right.id ? -1 : 0)
  );
}

// No query can match access from a collection above, so this reads the whole reach and pages it here.
async function readReachablePage(firestore, actor, request, read) {
  const place = (document) => ({ ...timestampParts(document, "updatedAt"), id: document.id });
  const listed = (await readReachableCollections(firestore, actor.uid, read))
    .filter((document) => storedCollectionOrThrow(document).lifecycle === request.lifecycle)
    .map((document) => ({ document, place: place(document) }))
    .filter((entry) => !request.cursor || comparePlaces(request.cursor, entry.place) < 0)
    .sort((left, right) => comparePlaces(left.place, right.place))
    .map((entry) => entry.document);
  return collectionPage(actor, request, listed);
}

function collectionPage(actor, request, found) {
  const { scope, lifecycle, parentId, limit } = request;
  const documents = found.slice(0, limit);
  const binding = { uid: actor.uid, scope, lifecycle, ...(parentId === undefined ? {} : { parentId }) };
  return {
    documents,
    nextCursor:
      found.length > limit ? encodeCursor({ ...binding, kind: "collections" }, documents.at(-1), "updatedAt") : null,
  };
}

async function readCollectionPage({ firestore, documentIdField, timestampFn }, actor, request, read) {
  const { parentId } = request;
  if (request.scope === "shared" && parentId === undefined) return readReachablePage(firestore, actor, request, read);
  let query = firestore.collection(COLLECTIONS_COLLECTION).where("lifecycle", "==", request.lifecycle);
  if (parentId) {
    // The caller checked the parent, which fixes the scope and owner of everything inside it.
    query = query.where("parentId", "==", parentId);
  } else if (request.scope === "shared") {
    query = whereGranted(query, actor.uid);
  } else {
    query = query.where("scope", "==", request.scope);
    if (request.scope === "private") query = query.where("ownerUid", "==", actor.uid);
  }
  query = query.orderBy("updatedAt", "desc").orderBy(documentIdField, "desc");
  // A query cannot match the missing parentId of an older record, so the top level filters after the read.
  const topLevel = parentId === null && request.scope !== "shared";
  const binned = request.lifecycle === "deleted";
  const matches = (document) => {
    const collection = storedCollectionOrThrow(document);
    return (!topLevel || !collection.parentId) && (!binned || canDeleteCollection(actor, collection));
  };
  const batchSize = topLevel || binned ? MAX_COLLECTION_ITEM_SCAN : request.limit + 1;
  const found = [];
  let next = request.cursor
    ? query.startAfter(timestampFn(request.cursor.seconds, request.cursor.nanoseconds), request.cursor.id)
    : query;
  while (next && found.length <= request.limit) {
    const { docs } = await read(next.limit(batchSize));
    found.push(...docs.filter(matches));
    next = docs.length === batchSize ? query.startAfter(docs.at(-1)) : null;
  }
  return collectionPage(actor, request, found);
}

/** The recycle bin. Nothing changes a deleted collection, so its last update is the delete. */
async function presentBinnedCollections(firestore, actor, documents) {
  const records = documents.map((document) => ({ id: document.id, collection: storedCollectionOrThrow(document) }));
  // Only staff who may see the staff list get a name, as in the bins for files.
  const names = hasCapability(actor.principal, "users.view")
    ? await staffNames(
        firestore,
        records.map(({ collection }) => collection.updatedBy),
      )
    : new Map();
  return records.map(({ id, collection }) => ({
    id,
    scope: collection.scope,
    name: collection.name,
    version: collection.version,
    itemCount: collection.itemCount,
    deletedAt: timestampIso(collection.updatedAt),
    deletedByName: names.get(collection.updatedBy) ?? "A staff member",
  }));
}

async function readPinnedCollections(firestore, actor, request, documents, read) {
  const listed = new Set(documents.map((document) => document.id));
  const snapshots = await Promise.all(
    request.pinnedIds.filter((id) => !listed.has(id)).map((id) => read(collectionReference(firestore, id))),
  );
  const pinned = await Promise.all(
    snapshots
      .filter((document) => document.exists && storedCollection(document.data()))
      .map(async (document) => ({ document, collection: await withInheritedAccess(firestore, document, read) })),
  );
  return pinned.filter(
    ({ collection }) => collectionPermission(actor.uid, collection) && collection.lifecycle === request.lifecycle,
  );
}

function collectionItemCandidate(document) {
  const ref = storedCollectionItem(document.data());
  const addedAt = timestampIso(document.data()?.addedAt);
  if (!ref || !addedAt) {
    throw new Error(`Media collection item ${document.id} has invalid stored data`);
  }
  const subclip = ref.backend === "subclip" ? storedCollectionSubclip(document.data()?.subclip) : null;
  return { document, ref, addedAt, subclip };
}

async function readCollectionItemCandidates(firestore, actor, collectionRef, request, documentIdField, timestampFn) {
  let query = collectionRef
    .collection(COLLECTION_ITEMS_COLLECTION)
    .orderBy("addedAt", request.direction)
    .orderBy(documentIdField, request.direction);
  if (request.cursor) {
    query = query.startAfter(timestampFn(request.cursor.seconds, request.cursor.nanoseconds), request.cursor.id);
  }
  const snapshot = await query.limit(MAX_COLLECTION_ITEM_SCAN + 1).get();
  const candidates = snapshot.docs.slice(0, MAX_COLLECTION_ITEM_SCAN).map(collectionItemCandidate);
  return {
    candidates,
    hasMoreCandidates: snapshot.docs.length > MAX_COLLECTION_ITEM_SCAN,
  };
}

async function resolveCollectionItems({ firestore, actor, collection, candidates, limit, registryFn, authorizeFn }) {
  const refs = candidates.map(({ ref, subclip }) => (subclip ? subclipSourceRef(subclip) : ref));
  const resolved = await resolveMediaAssets({
    firestore,
    actor,
    refs: [...new Map(refs.map((ref) => [canonicalMediaAssetRef(ref), ref])).values()],
    registryFn,
    authorizeFn,
  });
  const assetsByRef = new Map(resolved.map((asset) => [canonicalMediaAssetRef(asset.ref), asset]));
  let browseSubclips;
  const items = [];
  const subclips = [];
  let consumed = 0;
  let withheld = false;
  for (const [index, candidate] of candidates.entries()) {
    consumed = index + 1;
    const asset = assetsByRef.get(canonicalMediaAssetRef(refs[index]));
    if (candidate.subclip) {
      const item = { ref: candidate.ref, addedAt: candidate.addedAt };
      if (asset?.available) {
        subclips.push({
          ...item,
          available: true,
          subclip: presentCollectionSubclip(candidate.subclip, asset.summary),
          asset: asset.summary,
        });
      } else if (
        collection.ownerUid === actor.uid ||
        (collection.scope === "all_staff" &&
          (browseSubclips ??= await canAccessSubclipSource({ firestore, actor, registryFn, authorizeFn })))
      ) {
        subclips.push({ ...item, available: false });
      } else {
        withheld = true;
      }
    } else if (asset?.available) {
      items.push({
        ref: candidate.ref,
        addedAt: candidate.addedAt,
        available: true,
        asset: asset.summary,
      });
    } else if (collection.ownerUid === actor.uid) {
      items.push({
        ref: candidate.ref,
        addedAt: candidate.addedAt,
        available: false,
      });
    } else {
      withheld = true;
    }
    if (items.length + subclips.length === limit) break;
  }
  return { items, subclips, consumed, withheld };
}

function splitCollectionItems(records) {
  const isSubclip = (record) => record.ref.backend === "subclip";
  return { items: records.filter((record) => !isSubclip(record)), subclips: records.filter(isSubclip) };
}

/**
 * The first page in an order that the membership records do not hold. This reads, checks and sorts every
 * item once. The ids of the later items go back with it, so the later pages read only their own items.
 */
async function readSortedCollectionItems({ actor, collection, collectionRef, request, runtime }) {
  const snapshot = await collectionRef
    .collection(COLLECTION_ITEMS_COLLECTION)
    .orderBy("addedAt", "desc")
    .limit(MAX_SORTED_COLLECTION_ITEMS + 1)
    .get();
  if (snapshot.docs.length > MAX_SORTED_COLLECTION_ITEMS) {
    throw new MediaCollectionRejection(
      409,
      `A collection with more than ${MAX_SORTED_COLLECTION_ITEMS.toLocaleString("en-US")} items can only be sorted by date added`,
      "media_collection_sort_too_large",
    );
  }
  const candidates = snapshot.docs.map(collectionItemCandidate);
  const resolved = await resolveCollectionItems({ ...runtime, actor, collection, candidates, limit: Infinity });
  const documentIds = new Map(candidates.map(({ ref, document }) => [canonicalCollectionItemRef(ref), document.id]));
  // Only items this person can see are in the list, so the ids do not reveal hidden ones.
  const entries = sortCollectionItems(
    [...resolved.items, ...resolved.subclips].map((record) => ({
      documentId: documentIds.get(canonicalCollectionItemRef(record.ref)),
      record,
    })),
    request.sort,
    request.direction,
  );
  return {
    ...splitCollectionItems(entries.slice(0, request.limit).map((entry) => entry.record)),
    nextCursor: null,
    remainingIds: entries.slice(request.limit).map((entry) => entry.documentId),
    withheld: resolved.withheld,
  };
}

/** The items with these ids, in this order. Ones that left the collection are left out. */
async function readCollectionItemsById({ actor, collection, collectionRef, request, runtime }) {
  const items = collectionRef.collection(COLLECTION_ITEMS_COLLECTION);
  const snapshots = await readSnapshots(
    runtime.firestore,
    request.itemIds.map((id) => items.doc(id)),
  );
  const candidates = snapshots.filter((snapshot) => snapshot.exists).map(collectionItemCandidate);
  const page = await resolveCollectionItems({ ...runtime, actor, collection, candidates, limit: Infinity });
  return {
    items: page.items,
    subclips: page.subclips,
    nextCursor: null,
    remainingIds: null,
    withheld: page.withheld,
  };
}

/** One page by date added, which is the order the membership records are stored in. */
async function readAddedCollectionItems({ actor, collection, collectionRef, request, runtime }) {
  const candidatePage = await readCollectionItemCandidates(
    runtime.firestore,
    actor,
    collectionRef,
    request,
    runtime.documentIdField,
    runtime.timestampFn,
  );
  const page = await resolveCollectionItems({
    ...runtime,
    actor,
    collection,
    candidates: candidatePage.candidates,
    limit: request.limit,
  });
  const hasMore = page.consumed < candidatePage.candidates.length || candidatePage.hasMoreCandidates;
  const last = page.consumed > 0 ? candidatePage.candidates[page.consumed - 1].document : null;
  return {
    items: page.items,
    subclips: page.subclips,
    nextCursor: hasMore && last ? encodeCursor(itemCursorBinding(actor.uid, request), last, "addedAt") : null,
    remainingIds: null,
    withheld: page.withheld,
  };
}

async function openCollectionSubclip(runtime, actor, collectionRef, ref) {
  const snapshot = await itemReference(collectionRef, ref).get();
  const value = snapshot.data();
  if (!sameRef(storedCollectionItem(value), ref)) {
    throw new MediaCollectionRejection(404, "This collection subclip is no longer available.");
  }
  const saved = storedCollectionSubclip(value.subclip);
  const [asset] = await resolveMediaAssets({ ...runtime, actor, refs: [subclipSourceRef(saved)] });
  if (!asset.available) throw new MediaCollectionRejection(404, "This collection subclip is no longer available.");
  const subclip = presentCollectionSubclip(saved, asset.summary);
  assertCurrentSubclip(subclip.state);
  const canRequestProduction = await canAccessSubclipSource({ ...runtime, actor }, "transcript");
  return { success: true, subclip, asset: asset.summary, canRequestProduction };
}

async function assertItemsAvailable({ firestore, actor, refs, registryFn, authorizeFn }) {
  const resolved = await resolveMediaAssets({
    firestore,
    actor,
    refs,
    registryFn,
    authorizeFn,
  });
  if (resolved.some((record) => !record.available)) {
    throw new MediaCollectionRejection(404, ITEM_UNAVAILABLE_MESSAGE);
  }
  return resolved;
}

function storedReceiptChangedRefs(value) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > MAX_COLLECTION_ITEM_BATCH) {
    throw new Error("Media collection request receipt has invalid changed refs");
  }
  let refs;
  try {
    refs = value.map(parseCollectionItemRef);
  } catch {
    throw new Error("Media collection request receipt has invalid changed refs");
  }
  const canonical = refs.map(canonicalCollectionItemRef);
  const sorted = [...canonical].sort((left, right) => left.localeCompare(right));
  if (new Set(canonical).size !== canonical.length || canonical.some((ref, index) => ref !== sorted[index])) {
    throw new Error("Media collection request receipt has invalid changed refs");
  }
  return refs;
}

function receiptResult(actor, receipt, collection, collectionId, kind) {
  if (receipt.kind !== kind) {
    throw new MediaCollectionRejection(409, "Request id was already used for a different collection action");
  }
  const currentRevision = kind === "metadata" ? collection.version : collection.membershipVersion;
  if (receipt.resultingRevision !== currentRevision) {
    throw conflict(actor, collectionId, collection, kind);
  }
  const changedRefs = kind === "membership" ? storedReceiptChangedRefs(receipt.changedRefs) : undefined;
  return {
    changed: receipt.changed === true,
    replayed: true,
    version: collection.version,
    membershipVersion: collection.membershipVersion,
    ...(changedRefs === undefined ? {} : { changedRefs }),
  };
}

function assertReceipt(receipt, fingerprint, action) {
  if (receipt.fingerprint !== fingerprint || receipt.action !== action) {
    throw new MediaCollectionRejection(409, "Request id was already used for different collection changes");
  }
}

function createAudit(transaction, firestore, actor, collectionId, action, before, after) {
  transaction.create(
    firestore.collection(AUDIT_COLLECTIONS.adminLogs).doc(),
    adminLogEntry({
      actorUid: actor.uid,
      actorEmail: actor.email ?? null,
      action,
      target: { collection: COLLECTIONS_COLLECTION, documentId: collectionId },
      before,
      after,
    }),
  );
}

function createReceipt(
  transaction,
  receiptRef,
  { action, kind, fingerprint, changed, resultingRevision, createdAt, changedRefs = undefined },
) {
  transaction.create(receiptRef, {
    schemaVersion: COLLECTION_SCHEMA_VERSION,
    action,
    kind,
    fingerprint,
    changed,
    resultingRevision,
    createdAt,
    ...(changedRefs === undefined ? {} : { changedRefs }),
  });
}

function newCollection(actor, request, timestamp) {
  return {
    schemaVersion: COLLECTION_SCHEMA_VERSION,
    scope: request.scope,
    ...(request.scope === "private" ? { ownerUid: actor.uid } : {}),
    createdBy: actor.uid,
    name: request.name,
    description: request.description,
    color: request.color === undefined ? "slate" : request.color,
    ...(request.parentId ? { parentId: request.parentId } : {}),
    lifecycle: "active",
    version: 1,
    membershipVersion: 1,
    itemCount: 0,
    coverRef: null,
    createdAt: timestamp,
    updatedAt: timestamp,
    updatedBy: actor.uid,
  };
}

function createCollectionMutation({
  transaction,
  firestore,
  actor,
  request,
  collectionId,
  collectionRef,
  receiptRef,
  fingerprint,
  timestamp,
}) {
  transaction.create(collectionRef, newCollection(actor, request, timestamp));
  createReceipt(transaction, receiptRef, {
    action: request.action,
    kind: "metadata",
    fingerprint,
    changed: true,
    resultingRevision: 1,
    createdAt: timestamp,
  });
  if (request.scope === "all_staff") {
    createAudit(transaction, firestore, actor, collectionId, "media_collection_create", null, {
      scope: request.scope,
      version: 1,
      membershipVersion: 1,
      lifecycle: "active",
      ...(request.parentId ? { parentId: request.parentId } : {}),
    });
  }
  return {
    collectionId,
    changed: true,
    replayed: false,
    version: 1,
    membershipVersion: 1,
  };
}

function placementRejection(code, message) {
  return new MediaCollectionRejection(409, message, `media_collection_${code}`);
}

/** True when the collection and everything inside it, archived included, fit in `levels`. */
async function subtreeFits(transaction, firestore, collectionId, levels) {
  let ids = [collectionId];
  for (let used = 1; used <= levels; used += 1) {
    const pages = await Promise.all(queriesInside(firestore, ids).map((query) => transaction.get(query.select())));
    ids = pages.flatMap((page) => page.docs.map((document) => document.id));
    if (ids.length === 0) return true;
  }
  return false;
}

async function assertParentAccepts({ transaction, firestore, actor, collectionId, scope, ownerUid, parentId }) {
  const chain = await readCollectionChain(firestore, parentId, (ref) => transaction.get(ref));
  const parent = assertCollectionAccess(actor, chain[0]?.collection ?? null, "organize");
  if (parent.scope !== scope || parent.ownerUid !== ownerUid) {
    throw placementRejection(
      "parent_mismatch",
      "Choose a parent collection with the same owner and the same private or all-staff setting",
    );
  }
  if (parent.lifecycle !== "active") {
    throw placementRejection("parent_archived", "Restore the parent collection first");
  }
  if (chain.some((entry) => entry.id === collectionId)) {
    throw placementRejection("cycle", "A collection cannot go inside itself or a collection it contains");
  }
  if (!(await subtreeFits(transaction, firestore, collectionId, MAX_COLLECTION_DEPTH - chain.length))) {
    throw placementRejection("too_deep", `Collections can be nested up to ${MAX_COLLECTION_DEPTH} levels`);
  }
}

function activeCollectionsInside(firestore, parentId) {
  return firestore
    .collection(COLLECTIONS_COLLECTION)
    .where("parentId", "==", parentId)
    .where("lifecycle", "==", "active");
}

function activeCollectionsBeside(firestore, { scope, ownerUid, parentId }) {
  if (parentId) return activeCollectionsInside(firestore, parentId);
  // A query cannot match the missing parentId of an older record, so the top level is filtered after the read.
  const query = firestore
    .collection(COLLECTIONS_COLLECTION)
    .where("scope", "==", scope)
    .where("lifecycle", "==", "active");
  return scope === "private" ? query.where("ownerUid", "==", ownerUid) : query;
}

async function assertNameAvailable(transaction, firestore, collectionId, collection) {
  const beside = await transaction.get(activeCollectionsBeside(firestore, collection).select("name", "parentId"));
  const taken = beside.docs.some((document) => {
    const other = document.data();
    return (
      document.id !== collectionId &&
      (other.parentId || null) === (collection.parentId || null) &&
      sameCollectionName(other.name, collection.name)
    );
  });
  if (taken) {
    throw placementRejection("name_taken", "A collection with this name is already here. Choose another name");
  }
}

/** Refuse a delete that would take files or other collections out of view without a choice by staff. */
async function assertDeletable(transaction, firestore, collectionId, collection) {
  if (collection.lifecycle !== "archived" && collection.itemCount > 0) {
    throw placementRejection("has_items", "This collection has files. Archive it first, then delete it");
  }
  const inside = await transaction.get(
    firestore.collection(COLLECTIONS_COLLECTION).where("parentId", "==", collectionId).select("lifecycle"),
  );
  if (inside.docs.some((document) => document.data().lifecycle !== "deleted")) {
    throw placementRejection("not_empty", "Move or delete the collections inside this one first, archived ones too");
  }
}

/** Keep the tree valid. The transaction reads what it checks, so a concurrent change retries this. */
async function assertTreeAccepts({ transaction, firestore, actor, collectionId, collection, updates }) {
  const next = { ...collection, ...updates };
  if (updates.parentId) {
    await assertParentAccepts({
      transaction,
      firestore,
      actor,
      collectionId,
      scope: collection.scope,
      ownerUid: collection.ownerUid,
      parentId: updates.parentId,
    });
  }
  if (updates.lifecycle === "archived") {
    const inside = await transaction.get(activeCollectionsInside(firestore, collectionId).limit(1));
    if (!inside.empty) {
      throw placementRejection("not_empty", "Move or archive the collections inside this one first");
    }
  }
  if (updates.lifecycle === "deleted") await assertDeletable(transaction, firestore, collectionId, collection);
  const restored = updates.lifecycle === "active" || collection.lifecycle === "deleted";
  if (restored && next.parentId) {
    const parent = storedCollectionOrThrow(await transaction.get(collectionReference(firestore, next.parentId)));
    // An archived collection can stay inside an archived one, but nothing can be inside a deleted one.
    if (parent?.lifecycle !== "active" && (updates.lifecycle === "active" || parent?.lifecycle !== "archived")) {
      throw placementRejection("parent_archived", "Restore the parent collection first");
    }
  }
  if (next.lifecycle === "active" && (updates.name || "parentId" in updates || updates.lifecycle)) {
    // The name check reads every sibling, and a grant on this collection does not cover them.
    if (collection.scope === "private" && collection.ownerUid !== actor.uid) {
      // A grant can still rename a collection at the owner's top level, without a look at the others there.
      if (!next.parentId) return;
      throw new MediaCollectionRejection(
        403,
        "Only the owner can rename or restore this collection",
        "media_collection_owner_only",
      );
    }
    await assertNameAvailable(transaction, firestore, collectionId, next);
  }
}

function moveUpdates(actor, request, collection) {
  // Moving a private collection changes its owner's tree, so a grant does not allow it.
  if (collection.scope === "private" && collection.ownerUid !== actor.uid) {
    throw new MediaCollectionRejection(403, ACCESS_DENIED_MESSAGE);
  }
  if (collection.lifecycle !== "active") {
    throw new MediaCollectionRejection(409, "Restore this collection before you move it");
  }
  return request.parentId === collection.parentId ? {} : { parentId: request.parentId };
}

function metadataUpdates(actor, request, collection) {
  if (request.action === "move") return moveUpdates(actor, request, collection);
  if (request.action === "delete") {
    return collection.lifecycle === "deleted" ? {} : { lifecycle: "deleted", deletedFrom: collection.lifecycle };
  }
  if (collection.lifecycle === "deleted") {
    return { lifecycle: collection.deletedFrom, deletedFrom: FieldValue.delete() };
  }
  if (request.action !== "update") {
    const lifecycle = request.action === "archive" ? "archived" : "active";
    return collection.lifecycle === lifecycle ? {} : { lifecycle };
  }
  return {
    ...(request.name !== undefined && request.name !== collection.name ? { name: request.name } : {}),
    ...(request.description !== undefined && request.description !== collection.description
      ? { description: request.description }
      : {}),
    ...(request.color !== undefined && request.color !== (collection.color || "slate") ? { color: request.color } : {}),
    ...(request.coverRef !== undefined && !sameRef(request.coverRef, collection.coverRef)
      ? { coverRef: request.coverRef }
      : {}),
  };
}

async function sharingUpdates(transaction, firestore, actor, request, collection) {
  const previous = collection.sharing.find((grant) => grant.uid === request.uid)?.permission ?? null;
  if (
    request.uid === collection.ownerUid ||
    (actor.uid !== collection.ownerUid && (previous === "manage_sharing" || request.permission === "manage_sharing"))
  ) {
    throw new MediaCollectionRejection(403, ACCESS_DENIED_MESSAGE);
  }
  if (previous === request.permission) return {};
  const sharing = collection.sharing.filter((grant) => grant.uid !== request.uid);
  if (request.permission !== null) {
    if (sharing.length === MAX_COLLECTION_SHARES) {
      throw new MediaCollectionValidationError("This collection has reached its sharing limit");
    }
    const target = await transaction.get(firestore.collection("users").doc(request.uid));
    if (!target.exists || target.data()?.active === false) {
      throw new MediaCollectionValidationError("Choose an active staff account");
    }
    sharing.push({ uid: request.uid, permission: request.permission });
  }
  return { sharing };
}

/** What a move does to the access of each person, from the grants above the old place and the new one. */
async function moveAccessChanges(transaction, firestore, collection, updates) {
  if (collection.scope !== "private" || !("parentId" in updates)) return [];
  const above = await readCollectionChain(firestore, updates.parentId, (ref) => transaction.get(ref));
  return accessChanges(
    [...collection.sharing, ...collection.inherited],
    [...collection.sharing, ...chainGrants(above)],
  );
}

/** Refuse a move that gives or takes access until the request names exactly those changes. */
async function assertAccessChangeAccepted(firestore, request, changes) {
  if (changes.length === 0) return;
  const key = accessChangeKey(changes);
  if (request.accessKey === key) return;
  const accounts = await readStaffAccounts(
    firestore,
    changes.map(({ uid }) => uid),
  );
  throw new MediaCollectionRejection(
    409,
    "This move changes who can open the collection. Reload the page, then move it again to see the changes",
    "media_collection_access_change",
    { access: { key, changes: changes.map((change) => ({ ...change, ...accounts.get(change.uid) })) } },
  );
}

async function assertCoverMembership(transaction, collectionRef, request) {
  if (request.action !== "update" || !request.coverRef) return;
  const snapshot = await transaction.get(itemReference(collectionRef, request.coverRef));
  const memberRef = snapshot.exists ? storedCollectionItem(snapshot.data()) : null;
  if (!memberRef || !sameRef(memberRef, request.coverRef)) {
    throw new MediaCollectionRejection(409, "Collection cover must be a current item");
  }
}

async function updateCollectionMutation({
  transaction,
  firestore,
  actor,
  request,
  collection,
  collectionId,
  collectionRef,
  receiptRef,
  fingerprint,
  timestamp,
}) {
  if (collection.version !== request.baseVersion) {
    throw conflict(actor, collectionId, collection, "metadata");
  }
  await assertCoverMembership(transaction, collectionRef, request);
  const updates =
    request.action === "set_sharing"
      ? await sharingUpdates(transaction, firestore, actor, request, collection)
      : metadataUpdates(actor, request, collection);
  await assertTreeAccepts({ transaction, firestore, actor, collectionId, collection, updates });
  const access = await moveAccessChanges(transaction, firestore, collection, updates);
  await assertAccessChangeAccepted(firestore, request, access);
  const changed = Object.keys(updates).length > 0;
  const resultingVersion = changed ? collection.version + 1 : collection.version;
  if (changed) {
    transaction.update(collectionRef, {
      ...updates,
      version: resultingVersion,
      updatedAt: timestamp,
      updatedBy: actor.uid,
    });
  }
  createReceipt(transaction, receiptRef, {
    action: request.action,
    kind: "metadata",
    fingerprint,
    changed,
    resultingRevision: resultingVersion,
    createdAt: timestamp,
  });
  if (changed && request.action === "set_sharing") {
    const previous = collection.sharing.find((grant) => grant.uid === request.uid)?.permission ?? null;
    // Only a new grant is news. A changed level or a removal sends no alert.
    if (previous === null) {
      writeCollectionSharedAlert({
        firestore,
        transaction,
        uid: request.uid,
        eventId: receiptRef.id,
        actorUid: actor.uid,
        collectionId,
        timestamp,
      });
    }
    createAudit(
      transaction,
      firestore,
      actor,
      collectionId,
      "media_collection_set_sharing",
      { uid: request.uid, permission: previous },
      { uid: request.uid, permission: request.permission },
    );
  } else if (
    changed &&
    (collection.ownerUid !== actor.uid ||
      access.length > 0 ||
      request.action === "delete" ||
      collection.lifecycle === "deleted")
  ) {
    createAudit(
      transaction,
      firestore,
      actor,
      collectionId,
      `media_collection_${request.action}`,
      {
        version: collection.version,
        lifecycle: collection.lifecycle,
        ...("parentId" in updates ? { parentId: collection.parentId } : {}),
      },
      {
        version: resultingVersion,
        lifecycle: ("lifecycle" in updates ? updates.lifecycle : undefined) ?? collection.lifecycle,
        ...("parentId" in updates ? { parentId: updates.parentId } : {}),
        ...(access.length > 0 ? { access } : {}),
      },
    );
  }
  return {
    collectionId,
    changed,
    replayed: false,
    version: resultingVersion,
    membershipVersion: collection.membershipVersion,
  };
}

function assertMutationAccess(actor, collection, action) {
  // The recycle bin: a restore, or the same delete sent again.
  const inBin = collection?.lifecycle === "deleted" && (action === "restore" || action === "delete");
  if (!inBin) {
    assertCollectionAccess(actor, collection, action === "set_sharing" ? "manage_sharing" : "organize");
    if (action !== "delete") return;
  }
  if (!canDeleteCollection(actor, collection)) {
    throw inBin
      ? new MediaCollectionRejection(404, COLLECTION_NOT_FOUND_MESSAGE)
      : new MediaCollectionRejection(
          403,
          collection.scope === "private"
            ? "Only the owner can delete this collection"
            : "Only the person who made this collection or a media manager can delete it",
          "media_collection_delete_denied",
        );
  }
}

async function mutateCollection({ firestore, actor, request, serverTimestampFn = () => FieldValue.serverTimestamp() }) {
  const collectionId =
    request.action === "create" ? collectionDocumentId(actor.uid, request.requestId) : request.collectionId;
  const collectionRef = collectionReference(firestore, collectionId);
  const receiptRef = requestReference(collectionRef, actor.uid, request.requestId);
  const fingerprint = requestFingerprint(request);
  return firestore.runTransaction(async (transaction) => {
    const principal = await assertActiveCollectionActor(transaction, firestore, actor);
    const collectionSnapshot = await transaction.get(collectionRef);
    const receiptSnapshot = await transaction.get(receiptRef);
    const collection = await withInheritedAccess(firestore, collectionSnapshot, (ref) => transaction.get(ref));
    if (request.action !== "create" || receiptSnapshot.exists) {
      assertMutationAccess({ ...actor, principal }, collection, request.action);
    }
    if (receiptSnapshot.exists) {
      const receipt = receiptSnapshot.data();
      assertReceipt(receipt, fingerprint, request.action);
      return {
        collectionId,
        ...receiptResult(actor, receipt, collection, collectionId, "metadata"),
      };
    }
    if (request.action === "create") {
      if (collectionSnapshot.exists) {
        throw new MediaCollectionRejection(409, "Collection create state is uncertain");
      }
      const { scope, parentId, name } = request;
      const ownerUid = scope === "private" ? actor.uid : undefined;
      if (parentId) {
        await assertParentAccepts({ transaction, firestore, actor, collectionId, scope, ownerUid, parentId });
      }
      await assertNameAvailable(transaction, firestore, collectionId, { scope, ownerUid, parentId, name });
      const timestamp = serverTimestampFn();
      return createCollectionMutation({
        transaction,
        firestore,
        actor,
        request,
        collectionId,
        collectionRef,
        receiptRef,
        fingerprint,
        timestamp,
      });
    }
    return updateCollectionMutation({
      transaction,
      firestore,
      actor,
      request,
      collection,
      collectionId,
      collectionRef,
      receiptRef,
      fingerprint,
      timestamp: serverTimestampFn(),
    });
  });
}

function membershipChanges(request, itemRefs, snapshots) {
  const changes = [];
  for (const [index, ref] of request.refs.entries()) {
    const snapshot = snapshots[index];
    const existingRef = snapshot.exists ? storedCollectionItem(snapshot.data()) : null;
    if (snapshot.exists && (!existingRef || !sameRef(existingRef, ref))) {
      throw new Error(`Media collection item identity collision at ${snapshot.id}`);
    }
    if (snapshot.exists !== request.present) {
      changes.push({ ref, reference: itemRefs[index] });
    }
  }
  return changes;
}

async function assertDelegatedCollectionItems({
  firestore,
  transaction,
  actor,
  request,
  snapshots,
  registryFn,
  authorizeFn,
}) {
  const refs = request.refs.map((ref, index) => {
    if (ref.backend !== "subclip") return ref;
    if (!snapshots[index].exists) throw new MediaCollectionRejection(404, ITEM_UNAVAILABLE_MESSAGE);
    return subclipSourceRef(storedCollectionSubclip(snapshots[index].data().subclip));
  });
  try {
    await Promise.all(
      refs.map((ref) =>
        assertMediaAssetAvailable({
          firestore,
          transaction,
          actor,
          ref,
          registryFn,
          authorizeFn,
        }),
      ),
    );
  } catch (error) {
    if (error instanceof MediaAssetUnavailableError) {
      throw new MediaCollectionRejection(404, ITEM_UNAVAILABLE_MESSAGE);
    }
    throw error;
  }
}

function writeMembershipChanges(transaction, actor, changes, present, timestamp) {
  for (const change of changes) {
    if (!present) {
      transaction.delete(change.reference);
      continue;
    }
    transaction.create(change.reference, {
      schemaVersion: COLLECTION_SCHEMA_VERSION,
      ref: change.ref,
      canonicalRef: canonicalCollectionItemRef(change.ref),
      ...(change.subclip ? { subclip: change.subclip } : {}),
      addedBy: actor.uid,
      addedAt: timestamp,
    });
  }
}

function applyCollectionMembership({
  transaction,
  firestore,
  actor,
  collectionRef,
  collection,
  changes,
  present,
  timestamp,
}) {
  if (!changes.length) return collection.membershipVersion;
  const itemCount = collection.itemCount + (present ? changes.length : -changes.length);
  if (!Number.isSafeInteger(itemCount) || itemCount < 0) {
    throw new Error(`Media collection ${collectionRef.id} has an invalid item count`);
  }
  const membershipVersion = collection.membershipVersion + 1;
  writeMembershipChanges(transaction, actor, changes, present, timestamp);
  transaction.update(collectionRef, { membershipVersion, itemCount, updatedAt: timestamp, updatedBy: actor.uid });
  if (collection.ownerUid !== actor.uid) {
    createAudit(
      transaction,
      firestore,
      actor,
      collectionRef.id,
      `media_collection_items_${present ? "add" : "remove"}`,
      { membershipVersion: collection.membershipVersion },
      { membershipVersion },
    );
  }
  return membershipVersion;
}

async function placeUploadedVideo(transaction, firestore, actor, collectionId, ref) {
  const principal = await assertActiveCollectionActor(transaction, firestore, actor);
  if (!hasCapability(principal, "media.video.read") || !can(principal, "media.upload", {})) {
    throw new MediaCollectionRejection(403, ACCESS_DENIED_MESSAGE);
  }
  const collectionRef = collectionReference(firestore, collectionId);
  const itemRef = itemReference(collectionRef, ref);
  const [collectionSnapshot, itemSnapshot] = await Promise.all([
    transaction.get(collectionRef),
    transaction.get(itemRef),
  ]);
  const collection = assertActiveCollection(
    assertCollectionAccess(
      actor,
      await withInheritedAccess(firestore, collectionSnapshot, (ref) => transaction.get(ref)),
      "organize",
    ),
  );
  const changes = membershipChanges({ refs: [ref], present: true }, [itemRef], [itemSnapshot]);
  applyCollectionMembership({
    transaction,
    firestore,
    actor,
    collectionRef,
    collection,
    changes,
    present: true,
    timestamp: FieldValue.serverTimestamp(),
  });
}

async function mutateCollectionItems({
  firestore,
  actor,
  request,
  registryFn,
  authorizeFn,
  serverTimestampFn = () => FieldValue.serverTimestamp(),
}) {
  const collectionRef = collectionReference(firestore, request.collectionId);
  const receiptRef = requestReference(collectionRef, actor.uid, request.requestId);
  const fingerprint = requestFingerprint(request);
  return firestore.runTransaction(async (transaction) => {
    const principal = await assertActiveCollectionActor(transaction, firestore, actor);
    const collectionSnapshot = await transaction.get(collectionRef);
    const receiptSnapshot = await transaction.get(receiptRef);
    const collection = assertCollectionAccess(
      actor,
      await withInheritedAccess(firestore, collectionSnapshot, (ref) => transaction.get(ref)),
      "organize",
    );
    if (receiptSnapshot.exists) {
      const receipt = receiptSnapshot.data();
      assertReceipt(receipt, fingerprint, request.present ? "add" : "remove");
      return {
        collectionId: request.collectionId,
        ...receiptResult(actor, receipt, collection, request.collectionId, "membership"),
      };
    }
    assertActiveCollection(collection);
    if (collection.membershipVersion !== request.baseMembershipVersion) {
      throw conflict(actor, request.collectionId, collection, "membership");
    }
    const itemRefs = request.refs.map((ref) => itemReference(collectionRef, ref));
    const snapshots = await transactionSnapshots(transaction, itemRefs);
    const changes = membershipChanges(request, itemRefs, snapshots);
    if (collection.scope === "private" && collection.ownerUid !== actor.uid && !request.subclipAssetId) {
      await assertDelegatedCollectionItems({
        firestore,
        transaction,
        actor: { ...actor, principal },
        request,
        snapshots,
        registryFn,
        authorizeFn,
      });
    }
    const subclip = request.subclipAssetId
      ? await readOwnedCollectionSubclip({
          transaction,
          firestore,
          actor: { ...actor, principal },
          request,
          registryFn,
          authorizeFn,
        })
      : null;
    const writes = subclip ? changes.map((change) => ({ ...change, subclip })) : changes;
    const changedRefs = changes.map((change) => change.ref);
    const changed = changes.length > 0;
    const timestamp = serverTimestampFn();
    const resultingRevision = applyCollectionMembership({
      transaction,
      firestore,
      actor,
      collectionRef,
      collection,
      changes: writes,
      present: request.present,
      timestamp,
    });
    const action = request.present ? "add" : "remove";
    createReceipt(transaction, receiptRef, {
      action,
      kind: "membership",
      fingerprint,
      changed,
      resultingRevision,
      createdAt: timestamp,
      changedRefs,
    });
    return {
      collectionId: request.collectionId,
      changed,
      replayed: false,
      version: collection.version,
      membershipVersion: resultingRevision,
      changedRefs,
    };
  });
}

async function projectChangedRefs({ firestore, actor, changedRefs, resolved, addedSubclip, registryFn, authorizeFn }) {
  const records =
    resolved ??
    (await resolveMediaAssets({
      firestore,
      actor,
      refs: changedRefs.filter((ref) => ref.backend !== "subclip"),
      registryFn,
      authorizeFn,
    }));
  const available = new Set(
    records.flatMap((record) => (record.available ? [canonicalMediaAssetRef(record.ref)] : [])),
  );
  const projected = changedRefs.filter((ref) =>
    ref.backend === "subclip" ? addedSubclip : available.has(canonicalMediaAssetRef(ref)),
  );
  return {
    changedRefs: projected,
    hiddenChangedCount: changedRefs.length - projected.length,
  };
}

function expectedError(error) {
  return (
    error instanceof JsonRequestError ||
    error instanceof MediaCollectionValidationError ||
    error instanceof MediaCollectionRejection ||
    Number.isInteger(error?.status)
  );
}

function respondWithError(res, log, operation, error) {
  if (res.headersSent) return;
  const known = expectedError(error);
  const status = error?.status ?? 500;
  if (!known || status >= 500) log.error(`${operation} failed`, error);
  res.status(status).json({
    error: known ? error.message : `Failed to ${operation}`,
    ...(known && error.code ? { code: error.code } : {}),
    ...(known && error.data ? error.data : {}),
  });
}

function collectionDependencies(deps) {
  return {
    firestore: deps.firestore ?? db,
    requirePrincipalFn: deps.requirePrincipalFn ?? requirePrincipal,
    isActiveFn: deps.isActiveFn ?? isApprovedActiveAccount,
    registryFn: deps.registryFn ?? defaultRegistry,
    authorizeFn: deps.authorizeFn ?? authorizeMediaSource,
    documentIdField: deps.documentIdField ?? FieldPath.documentId(),
    timestampFn: deps.timestampFn ?? ((seconds, nanoseconds) => new Timestamp(seconds, nanoseconds)),
    log: deps.log ?? logger,
  };
}

function createCmsListMediaCollectionsHandler(deps = {}) {
  const runtime = collectionDependencies(deps);
  return async (req, res) => {
    try {
      if (!requirePost(req, res)) return;
      const actor = await requireCollectionActor(
        runtime.firestore,
        req,
        runtime.requirePrincipalFn,
        runtime.isActiveFn,
      );
      const request = parseListCollectionsRequest(req.body, actor.uid);
      if (request.lifecycle === "deleted") {
        const { documents, nextCursor } = await readAtOneMoment(runtime.firestore, (read) =>
          readCollectionPage(runtime, actor, request, read),
        );
        res.status(200).json({
          success: true,
          collections: await presentBinnedCollections(runtime.firestore, actor, documents),
          nextCursor,
          hasMore: nextCursor !== null,
        });
        return;
      }
      const { page, records, pinned } = await readAtOneMoment(runtime.firestore, async (read) => {
        if (request.parentId) {
          const parent = await readAuthorizedCollection(runtime.firestore, actor, request.parentId, "view", read);
          if (request.scope && parent.scope !== request.scope)
            throw new MediaCollectionRejection(404, COLLECTION_NOT_FOUND_MESSAGE);
        }
        const listed = await readCollectionPage(runtime, actor, request, read);
        const readParent = readOnce(read);
        return {
          page: listed,
          records: await Promise.all(
            listed.documents.map(async (document) => ({
              document,
              collection: assertCollectionAccess(
                actor,
                await withInheritedAccess(runtime.firestore, document, readParent),
              ),
            })),
          ),
          pinned: await readPinnedCollections(runtime.firestore, actor, request, listed.documents, readParent),
        };
      });
      const collections = await presentCollections({
        ...runtime,
        actor,
        records: [...records, ...pinned],
      });
      res.status(200).json({
        success: true,
        collections: collections.slice(0, records.length),
        ...(request.pinnedIds.length > 0 && { pinnedCollections: collections.slice(records.length) }),
        nextCursor: page.nextCursor,
        hasMore: page.nextCursor !== null,
      });
    } catch (error) {
      respondWithError(res, runtime.log, "list media collections", error);
    }
  };
}

function createCmsListMediaCollectionItemsHandler(deps = {}) {
  const runtime = collectionDependencies(deps);
  return async (req, res) => {
    try {
      if (!requirePost(req, res)) return;
      const actor = await requireCollectionActor(
        runtime.firestore,
        req,
        runtime.requirePrincipalFn,
        runtime.isActiveFn,
      );
      const request = parseListCollectionItemsRequest(req.body, actor.uid);
      const collectionRef = collectionReference(runtime.firestore, request.collectionId);
      const { snapshot, collection, path } = await readAtOneMoment(runtime.firestore, async (readNow) => {
        const read = readOnce(readNow);
        const opened = await readAccessibleCollection(runtime.firestore, actor, collectionRef, read);
        const firstPage = !request.staff && !request.subclipRef && !request.cursor && !request.itemIds;
        return firstPage
          ? { ...opened, path: await readCollectionPath(runtime.firestore, actor, opened.collection, read) }
          : opened;
      });
      if (request.staff) {
        assertCollectionAccess(actor, collection, "manage_sharing");
        const [sharing, inherited, staff, accounts] = await Promise.all([
          presentSharing(runtime.firestore, collection),
          presentInherited(runtime.firestore, actor, collection),
          listSharingStaff(runtime.firestore, { canViewUsers: hasCapability(actor.principal, "users.view") }),
          readStaffAccounts(runtime.firestore, [collection.ownerUid]),
        ]);
        res.status(200).json({
          success: true,
          version: collection.version,
          sharing,
          inherited,
          ownerName: accounts.get(collection.ownerUid).name,
          staff: staff.filter(({ uid }) => uid !== collection.ownerUid),
        });
        return;
      }
      if (request.subclipRef) {
        const opened = await openCollectionSubclip(runtime, actor, collectionRef, request.subclipRef);
        res.status(200).json(opened);
        return;
      }
      const readItems = request.itemIds
        ? readCollectionItemsById
        : request.sort === "added"
          ? readAddedCollectionItems
          : readSortedCollectionItems;
      const { items, subclips, nextCursor, remainingIds, withheld } = await readItems({
        runtime,
        actor,
        collection,
        collectionRef,
        request,
      });
      const [presentedCollection] = await presentCollections({
        ...runtime,
        actor,
        records: [{ document: snapshot, collection }],
      });
      res.status(200).json({
        success: true,
        collection: presentedCollection,
        ...(path ? { path } : {}),
        ...(presentedCollection.access === "manage_sharing"
          ? { sharing: await presentSharing(runtime.firestore, collection) }
          : {}),
        items,
        ...(subclips.length ? { subclips } : {}),
        // Without a count or a name: a file that this account cannot open, or that no longer exists.
        withheld,
        nextCursor,
        ...(remainingIds ? { remainingIds } : {}),
        hasMore: nextCursor !== null || Boolean(remainingIds?.length),
      });
    } catch (error) {
      respondWithError(res, runtime.log, "list media collection items", error);
    }
  };
}

function createCmsMutateMediaCollectionHandler(deps = {}) {
  const runtime = collectionDependencies(deps);
  const verifyAppCheckFn = deps.verifyAppCheckFn ?? verifyAppCheckToken;
  return async (req, res) => {
    try {
      if (!requirePost(req, res)) return;
      const request = parseMutateCollectionRequest(req.body);
      await verifyAppCheckFn(req.headers?.["x-firebase-appcheck"]);
      const actor = await requireCollectionActor(
        runtime.firestore,
        req,
        runtime.requirePrincipalFn,
        runtime.isActiveFn,
      );
      if (request.action === "update" && request.coverRef) {
        await readAtOneMoment(runtime.firestore, (read) =>
          readAuthorizedCollection(runtime.firestore, actor, request.collectionId, "organize", read),
        );
        await assertItemsAvailable({
          ...runtime,
          actor,
          refs: [request.coverRef],
        });
      }
      const result = await mutateCollection({
        firestore: runtime.firestore,
        actor,
        request,
        serverTimestampFn: deps.serverTimestampFn,
      });
      if (request.action === "delete") {
        const { changed, replayed, version } = result;
        res.status(200).json({ success: true, changed, replayed, version });
        return;
      }
      const { snapshot, collection } = await readAtOneMoment(runtime.firestore, (read) =>
        readAccessibleCollection(
          runtime.firestore,
          actor,
          collectionReference(runtime.firestore, result.collectionId),
          read,
        ),
      );
      const [presented] = await presentCollections({
        ...runtime,
        actor,
        records: [{ document: snapshot, collection }],
      });
      res.status(200).json({
        success: true,
        changed: result.changed,
        replayed: result.replayed,
        collection: presented,
        ...(presented.access === "manage_sharing"
          ? {
              sharing: await presentSharing(runtime.firestore, collection),
              inherited: await presentInherited(runtime.firestore, actor, collection),
            }
          : {}),
      });
    } catch (error) {
      respondWithError(res, runtime.log, "change media collection", error);
    }
  };
}

function createCmsSetMediaCollectionItemsHandler(deps = {}) {
  const runtime = collectionDependencies(deps);
  const verifyAppCheckFn = deps.verifyAppCheckFn ?? verifyAppCheckToken;
  return async (req, res) => {
    try {
      if (!requirePost(req, res)) return;
      const request = parseSetCollectionItemsRequest(req.body);
      await verifyAppCheckFn(req.headers?.["x-firebase-appcheck"]);
      const actor = await requireCollectionActor(
        runtime.firestore,
        req,
        runtime.requirePrincipalFn,
        runtime.isActiveFn,
      );
      let resolved;
      if (request.present && !request.subclipAssetId) {
        await readAtOneMoment(runtime.firestore, (read) =>
          readAuthorizedCollection(runtime.firestore, actor, request.collectionId, "organize", read),
        );
        resolved = await assertItemsAvailable({
          ...runtime,
          actor,
          refs: request.refs,
        });
      }
      const result = await mutateCollectionItems({
        ...runtime,
        actor,
        request,
        serverTimestampFn: deps.serverTimestampFn,
      });
      const { changedRefs, ...response } = result;
      let projection = {};
      try {
        if (changedRefs !== undefined)
          projection = await projectChangedRefs({
            ...runtime,
            actor,
            changedRefs,
            resolved,
            addedSubclip: Boolean(request.subclipAssetId && !result.replayed),
          });
      } catch (error) {
        // Membership has committed. Keep the success receipt but omit optional Undo details.
        runtime.log.error("Media collection changed refs unavailable", error);
      }
      res.status(200).json({ success: true, ...response, ...projection });
    } catch (error) {
      respondWithError(res, runtime.log, "change media collection items", error);
    }
  };
}

const functionOptions = { cors: true, maxInstances: 10, timeoutSeconds: 30 };
const cmsListMediaCollections = cmsOnRequest(
  { ...functionOptions, cpu: 1, concurrency: 80 },
  createCmsListMediaCollectionsHandler(),
);
const cmsListMediaCollectionItems = cmsOnRequest(
  { ...functionOptions, cpu: 1, concurrency: 80 },
  createCmsListMediaCollectionItemsHandler(),
);
const cmsMutateMediaCollection = cmsOnRequest(functionOptions, createCmsMutateMediaCollectionHandler());
const cmsSetMediaCollectionItems = cmsOnRequest(functionOptions, createCmsSetMediaCollectionItemsHandler());

module.exports = {
  ACCESS_DENIED_MESSAGE,
  COLLECTIONS_COLLECTION,
  COLLECTION_ITEMS_COLLECTION,
  COLLECTION_REQUESTS_COLLECTION,
  COLLECTION_CONFLICT_MESSAGE,
  COLLECTION_NOT_FOUND_MESSAGE,
  ITEM_UNAVAILABLE_MESSAGE,
  MAX_COLLECTIONS_JSON_BYTES,
  MediaCollectionRejection,
  assertCollectionAccess,
  assertItemsAvailable,
  cmsListMediaCollectionItems,
  cmsListMediaCollections,
  cmsMutateMediaCollection,
  cmsSetMediaCollectionItems,
  createCmsListMediaCollectionItemsHandler,
  createCmsListMediaCollectionsHandler,
  createCmsMutateMediaCollectionHandler,
  createCmsSetMediaCollectionItemsHandler,
  mutateCollection,
  mutateCollectionItems,
  placeUploadedVideo,
  presentCollections,
  readCollectionItemCandidates,
  readCollectionPage,
  resolveCollectionItems,
  requireActiveUploadCollection,
};
