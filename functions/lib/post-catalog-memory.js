"use strict";

const { OWNER_COLLECTION, validateState } = require("./no-build-post-ownership");
const { postRoutePath } = require("./post-slug-contract");

/** The last full catalog of each Firestore client. A publication changes one Post, so the next catalog reads only that
 * Post. A kept catalog lasts as long as a stored catalog reply; the read after that is a full one. */
const keptCatalogs = new WeakMap();
const hasKeptCatalog = (firestore) => keptCatalogs.has(firestore);

/** Everything outside the Posts that a receipt depends on, except the context revision. */
async function catalogControls({ rendererSha, pointer, capability, admission, readHome }) {
  const { updateTime } = await readHome();
  return JSON.stringify([rendererSha, pointer, capability, admission, updateTime?.seconds, updateTime?.nanoseconds]);
}

const servesOnePointer = ({ pointer, candidate }) => !candidate && pointer.state === "idle";

/** Keeps a catalog that a full read built. One with a damaged, static or single owner is always read in full. */
async function keepCatalog(context, { owners, catalog }) {
  const plain = owners.length > 1 && owners.every(({ state }) => state.mode !== "static");
  if (!plain || catalog.refusedPosts || !servesOnePointer(context)) return;
  keptCatalogs.set(context.firestore, {
    readAt: Date.now(),
    controls: await catalogControls(context),
    revision: context.revision,
    receipts: new Map(catalog.posts.map((receipt) => [receipt.postId, receipt])),
  });
}

/** The owners behind every context change after `since`, or null when another kind of change is among them.
 * Each Post publication or withdrawal writes the context revision that it makes into its owner. */
async function readChangedOwners({ firestore, transaction, revision }, since) {
  if (since === revision) return [];
  if (since > revision) return null;
  const rows = await transaction.get(firestore.collection(OWNER_COLLECTION).where("contextRevision", ">", since));
  const revisions = new Set(rows.docs.map((row) => row.data().contextRevision));
  const complete =
    rows.size === revision - since &&
    revisions.size === rows.size &&
    [...revisions].every((made) => Number.isSafeInteger(made) && made <= revision);
  if (!complete) return null;
  try {
    const changed = rows.docs.map((row) => ({ ref: row.ref, state: validateState(row.data()) }));
    const plain = ({ ref, state }) => state.postId === ref.id && state.operationId && state.mode !== "static";
    return changed.every(plain) ? changed : null;
  } catch {
    // The full read leaves out a damaged owner and keeps its address claims.
    return null;
  }
}

/** The kept catalog with the changed Posts read again, or null when only a full read can answer. */
async function refreshKeptCatalog(context, readOwnedPostDecision) {
  const { firestore, pointer, admission, rendererSha, revision, contextDigest } = context;
  const { POST_CATALOG_TTL_MS } = require("./public-decision-cache");
  const kept = keptCatalogs.get(firestore);
  if (!kept || !servesOnePointer(context) || Date.now() - kept.readAt >= POST_CATALOG_TTL_MS) return null;
  if (kept.controls !== (await catalogControls(context))) return null;
  const owners = await readChangedOwners(context, kept.revision);
  if (!owners) return null;
  const replies = await Promise.all(
    owners.map((owner) =>
      readOwnedPostDecision({
        ...context,
        owner,
        path: postRoutePath(owner.state.slug, false),
        catalog: true,
        canSkipUnverifiedSnapshot: true,
      }),
    ),
  );
  if (replies.some((reply) => reply.kind === "unverified-snapshot")) return null;
  const receipts = new Map(kept.receipts);
  for (const { receipt } of replies) receipts.set(receipt.postId, receipt);
  // A slower read of an older revision never replaces a newer catalog.
  if (keptCatalogs.get(firestore) === kept) keptCatalogs.set(firestore, { ...kept, revision, receipts });
  const posts = [...receipts.values()]
    .map((receipt) => ({ ...receipt, contextDigest }))
    .sort((left, right) => left.postId.localeCompare(right.postId));
  return {
    schemaVersion: 1,
    rendererSha,
    admissionRevision: admission.admissionRevision,
    contextDigest,
    generation: Math.max(pointer.activeGeneration, ...posts.map((receipt) => receipt.generation)),
    posts,
  };
}

module.exports = { hasKeptCatalog, keepCatalog, refreshKeptCatalog };
