"use strict";

const { createHash, randomUUID } = require("node:crypto");
const { db } = require("./lib/firebase");
const { cmsOnRequest } = require("./lib/cms-edge");
const { requirePrincipal } = require("./lib/auth");
const { principalFromUserDoc, registeredPrincipalFromUserDoc } = require("./lib/principal");
const { accessTierReadsActive, userDocUsesAccessTier } = require("./lib/access-tier-activation");
const { can, canEditContent } = require("./lib/rbac");
const { mayReachContentRead } = require("./lib/content-authorization");
const { validateBoundedJsonRequest } = require("./lib/http-json");
const { adminLogEntry, AUDIT_COLLECTIONS } = require("./lib/audit");
const { readApprovedDatasetProjection } = require("./lib/dataset-dependencies");
const { captureDatasetRefresh, affectedUse, siteWideUpdateRunning } = require("./lib/dataset-refresh");
const { fingerprint, writeApprovedRelease } = require("./lib/dataset-release-approval");
const {
  DATASET_COLLECTION,
  MAX_TABLE_BYTES,
  DatasetError,
  validDatasetId,
  validateAnyDatasetRelease,
  isTableRelease,
  tableStructureChanges,
  datasetDownloadBeforeUse,
} = require("./lib/datasets");

const MUTATION_ACTIONS = Object.freeze(["assign", "save", "discard", "restore", "review", "approve", "archive"]);
const DISCARDED_DRAFTS_PAGE = 20;
const MAX_DISCARD_REASON = 500;
/** The approver that plugin publication records (functions/lib/plugin-connections.js). */
const PLUGIN_ACTOR = "system:plugin:";
/** The request with the largest release. The release has its own limit, which is lower for a measure than for a table. */
const MAX_REQUEST_BYTES = MAX_TABLE_BYTES + 4096;
const hash = (value) => createHash("sha256").update(value).digest("hex");
const fail = (message, status = 400) => {
  throw new DatasetError(message, status);
};
const resource = (record) => ({ ownerId: record.ownerUid, unassignedDraft: true });
/** Drafts from before this field name their creator only while their first save is also the last one. */
const createdBy = (record) => record.createdBy ?? (record.version === 1 ? record.updatedBy : null);
const neverApproved = (record) => !record.approvedReleaseId && ["draft", "review"].includes(record.state);
const mayApprove = (principal) => can(principal, "datasets.approve", {});
/**
 * Whether approval can change what the public already reads or downloads. Those approvals need the publisher right.
 * Any other approval only freezes a version for a Page or Story, so whoever may edit the dataset may do it.
 */
async function approvalReachesPublic(firestore, transaction, id, record) {
  if (datasetDownloadBeforeUse(record.workingRelease.reuse)) return true;
  if (neverApproved(record)) return false;
  const uses = await transaction.get(firestore.collection("cmsDatasetUses").where("datasetId", "==", id).limit(1));
  if (!uses.empty) return true;
  // The approval replaces the latest release, or the reporting release that a correction names.
  const replaced = new Set([record.approvedReleaseId, record.workingReleaseId].filter(validDatasetId));
  for (const releaseId of replaced) {
    const releaseRef = firestore.doc(`${DATASET_COLLECTION}/${id}/releases/${releaseId}`);
    const revision = (await transaction.get(releaseRef)).data()?.approvedRevision;
    if (!revision) continue;
    const shown = (await transaction.get(releaseRef.collection("revisions").doc(String(revision)))).data();
    if (!shown || datasetDownloadBeforeUse(shown.release.reuse)) return true;
  }
  return false;
}
/** A table whose rows or columns differ from the last approved release needs a reason in its change note. */
async function requireTableChangeNote(transaction, ref, record) {
  const release = record.workingRelease;
  if (!isTableRelease(release) || !record.approvedReleaseId || release.changeNote.trim()) return;
  const releaseRef = ref.collection("releases").doc(record.approvedReleaseId);
  const revision = (await transaction.get(releaseRef)).data()?.approvedRevision;
  const approved = revision
    ? (await transaction.get(releaseRef.collection("revisions").doc(String(revision)))).data()?.release
    : null;
  if (!approved) fail("The approved release is unavailable.", 409);
  const changes = tableStructureChanges(approved, release);
  if (changes.length)
    fail(
      `changeNote: The rows or columns differ from the last approved release. ${changes[0]}.${changes.length > 1 ? ` ${changes.length - 1} more.` : ""} Give the reason in the change note.`,
      409,
    );
}
async function canApproveRecord(firestore, transaction, id, record, principal) {
  if (record.archived || !canEditContent(principal, resource(record))) return false;
  return mayApprove(principal) || !(await approvalReachesPublic(firestore, transaction, id, record));
}
/** `canApprove` in a list answers from the record alone, so an approved dataset shows it to publishers only. */
function summary(id, record, principal) {
  return {
    id,
    title: record.title,
    ...(isTableRelease(record.workingRelease) ? { kind: "table" } : {}),
    ownerUid: record.ownerUid,
    ownerName: record.ownerName ?? "Staff owner",
    version: record.version,
    state: record.state,
    archived: record.archived,
    approvedReleaseId: record.approvedReleaseId,
    updatedAt: record.updatedAt,
    canEdit: !record.archived && canEditContent(principal, resource(record)),
    canApprove:
      !record.archived &&
      canEditContent(principal, resource(record)) &&
      (mayApprove(principal) || (neverApproved(record) && !datasetDownloadBeforeUse(record.workingRelease.reuse))),
    canArchive: !record.archived && mayApprove(principal),
    canDiscard:
      !record.archived &&
      ["draft", "review"].includes(record.state) &&
      canEditContent(principal, resource(record)) &&
      (Boolean(record.approvedReleaseId) || createdBy(record) === principal.id),
    canRestore: record.archived && neverApproved(record) && mayApprove(principal),
  };
}
async function staffPrincipal(firestore, transaction, actor) {
  if (!validDatasetId(actor?.uid)) fail("An active staff account is required.", 403);
  const user = await transaction.get(firestore.doc(`users/${actor.uid}`));
  const profile = user.data();
  const tiersActive = await userDocUsesAccessTier(firestore, profile, transaction);
  if (!user.exists || profile.active === false || (tiersActive && actor.emailVerified !== true))
    fail("An active staff account is required.", 403);
  const principal = await registeredPrincipalFromUserDoc(firestore, actor.uid, profile, transaction, tiersActive);
  if (!mayReachContentRead(principal)) fail("Editorial access is required.", 403);
  return {
    ...principal,
    displayName: typeof profile.displayName === "string" ? profile.displayName.slice(0, 120) : "Staff owner",
  };
}
function parseRequest(body) {
  const allowed = {
    list: ["action", "cursor", "approvedOnly"],
    get: ["action", "id"],
    releases: ["action", "id", "cursor"],
    release: ["action", "id", "releaseId", "revision"],
    discardedDrafts: ["action", "id", "before"],
    discardedDraft: ["action", "id", "draftVersion"],
    figure: ["action", "id", "version"],
    refresh: ["action", "id"],
    retry: ["action", "id"],
    owners: ["action", "cursor"],
    assign: ["action", "id", "baseVersion", "requestId", "ownerUid"],
    save: ["action", "id", "baseVersion", "requestId", "title", "release", "releaseId"],
    discard: ["action", "id", "baseVersion", "requestId", "reason"],
    restore: ["action", "id", "baseVersion", "requestId"],
    review: ["action", "id", "baseVersion", "requestId"],
    approve: ["action", "id", "baseVersion", "requestId", "expectedUseCount"],
    archive: ["action", "id", "baseVersion", "requestId", "expectedUseCount"],
  };
  if (!body || typeof body !== "object" || Array.isArray(body) || !Object.hasOwn(allowed, body.action))
    fail("Choose a dataset action.");
  if (Object.keys(body).some((key) => !allowed[body.action].includes(key))) fail("Unknown dataset request field.");
  if (["list", "owners"].includes(body.action)) {
    if (body.cursor !== undefined && !validDatasetId(body.cursor)) fail("Choose a valid dataset page.");
    if (body.approvedOnly !== undefined && typeof body.approvedOnly !== "boolean")
      fail("approvedOnly must be a boolean.");
    return body;
  }
  if (!(body.action === "save" && body.id === undefined) && !validDatasetId(body.id)) fail("Choose a valid dataset.");
  if (body.action === "releases" && body.cursor !== undefined && !validDatasetId(body.cursor))
    fail("Choose a valid reporting-release page.");
  if (body.action === "release" && !validDatasetId(body.releaseId)) fail("Choose a valid reporting release.");
  if (
    body.action === "release" &&
    body.revision !== undefined &&
    !(Number.isSafeInteger(body.revision) && body.revision > 0)
  )
    fail("Choose a valid revision of this reporting release.");
  if (
    body.action === "discardedDrafts" &&
    body.before !== undefined &&
    (!Number.isSafeInteger(body.before) || body.before < 1)
  )
    fail("Choose a valid page of discarded drafts.");
  if (body.action === "discardedDraft" && (!Number.isSafeInteger(body.draftVersion) || body.draftVersion < 1))
    fail("Choose a valid discarded draft.");
  if (
    ["get", "releases", "release", "discardedDrafts", "discardedDraft", "figure", "refresh", "retry"].includes(
      body.action,
    )
  )
    return body;
  if (!validDatasetId(body.requestId) || body.requestId.length < 16) fail("Use a unique request id.");
  if (body.id !== undefined && (!Number.isSafeInteger(body.baseVersion) || body.baseVersion < 1))
    fail("Reload the dataset before changing it.");
  if (body.id === undefined && body.baseVersion !== undefined) fail("A new dataset has no base version.");
  if (body.action === "save") {
    if (typeof body.title !== "string" || !body.title.trim() || body.title.length > 300)
      fail("Use a dataset title of 1 to 300 characters.");
    validateAnyDatasetRelease(body.release);
    if (body.releaseId !== undefined && !validDatasetId(body.releaseId)) fail("Choose a valid reporting release.");
    if (body.release.changeKind === "new_release" && body.releaseId !== undefined)
      fail("New reporting release ids are assigned by the server.");
  }
  if (
    ["approve", "archive"].includes(body.action) &&
    (!Number.isSafeInteger(body.expectedUseCount) || body.expectedUseCount < 0)
  )
    fail("Review the affected use count before approval.");
  if (body.action === "assign" && !validDatasetId(body.ownerUid)) fail("Choose a staff owner.");
  if (body.reason !== undefined && (typeof body.reason !== "string" || body.reason.length > MAX_DISCARD_REASON))
    fail(`Give the reason in ${MAX_DISCARD_REASON} characters or fewer.`);
  return body;
}
const discardedView = (draft) => ({
  version: draft.version,
  label: draft.release.label,
  period: draft.release.period.label,
  discardedAt: draft.discardedAt,
  discardedByName: draft.discardedByName,
  reason: draft.reason ?? "",
});

/**
 * Who approved the current revision of each release, when, and the note they approved. The revisions hold
 * these facts. A plugin's feed names the plugin, because no staff member approved that release by hand.
 */
async function withApprovals(firestore, transaction, datasetRef, releases) {
  if (!releases.length) return releases;
  const revisions = await transaction.getAll(
    ...releases.map(({ id, approvedRevision }) =>
      datasetRef.collection("releases").doc(id).collection("revisions").doc(String(approvedRevision)),
    ),
    { fieldMask: ["approvedBy", "approvedAt", "release.changeNote"] },
  );
  const approvals = revisions.map((row) => row.data() ?? {});
  const staff = [...new Set(approvals.map(({ approvedBy }) => approvedBy).filter(validDatasetId))];
  const profiles = staff.length
    ? await transaction.getAll(...staff.map((uid) => firestore.doc(`users/${uid}`)), { fieldMask: ["displayName"] })
    : [];
  const names = new Map(profiles.map((row) => [row.id, row.data()?.displayName]));
  return releases.map((item, index) => {
    const { approvedBy = "", approvedAt = null, release } = approvals[index];
    const name = names.get(approvedBy);
    const plugin = approvedBy.startsWith(PLUGIN_ACTOR) ? approvedBy.slice(PLUGIN_ACTOR.length) : null;
    return {
      ...item,
      approvedAt,
      approvedByName: plugin
        ? `the ${plugin} plugin`
        : typeof name === "string" && name
          ? name.slice(0, 120)
          : "a staff member",
      changeNote: release?.changeNote ?? "",
    };
  });
}

/** Approval never reads a working Page/Post or publishes its newer edits. */
async function mutateDataset(firestore, actor, request) {
  if (!MUTATION_ACTIONS.includes(request.action)) fail("Choose a dataset action.");
  const id = request.id ?? hash(`${actor.uid}:${request.requestId}`).slice(0, 32);
  const ref = firestore.collection(DATASET_COLLECTION).doc(id);
  const receiptRef = ref.collection("requests").doc(hash(`${actor.uid}:${request.requestId}`));
  return firestore.runTransaction(async (transaction) => {
    const principal = await staffPrincipal(firestore, transaction, actor);
    const before = (await transaction.get(ref)).data();
    if (!before && request.id !== undefined) fail("This dataset is unavailable.", 404);
    if (!before && !can(principal, "content.create", { ownerId: actor.uid, unassignedDraft: true }))
      fail("You cannot create datasets.", 403);
    if (before && !canEditContent(principal, resource(before))) fail("You cannot change this dataset.", 403);
    if (request.action === "assign" && !can(principal, "content.edit.any", {}))
      fail("Global editorial access is required to change an owner.", 403);
    if (["archive", "restore"].includes(request.action) && !mayApprove(principal))
      fail("Dataset approval permission is required.", 403);
    const receipt = (await transaction.get(receiptRef)).data();
    if (receipt) {
      if (receipt.fingerprint !== fingerprint(request) || before?.version !== receipt.version)
        fail("The request or dataset changed. Reload it.", 409);
      return { dataset: { ...summary(id, before, principal), ...before, id }, replayed: true };
    }
    if (["approve", "archive"].includes(request.action) && before?.refreshJobId) {
      const refresh = (await transaction.get(firestore.doc(`cmsDatasetRefreshJobs/${before.refreshJobId}`))).data();
      if (refresh?.status !== "success")
        fail("Complete the current dataset refresh before another approval or archive.", 409);
    }
    if (request.action === "restore" ? !before.archived : before?.archived)
      fail(
        before.archived ? "This dataset is archived. Its history is retained." : "This dataset is not archived.",
        409,
      );
    if (before && (request.id === undefined || before.version !== request.baseVersion))
      fail("This dataset changed. Reload it before saving.", 409);
    if (
      request.action === "approve" &&
      !before.archived &&
      !(await canApproveRecord(firestore, transaction, id, before, principal))
    )
      fail("Public pages or public downloads use this dataset. Ask a publisher to approve this version.", 403);
    let after = {
      ...before,
      title: before?.title ?? request.title.trim(),
      ownerUid: before?.ownerUid ?? actor.uid,
      createdBy: before ? createdBy(before) : actor.uid,
      ownerName: before?.ownerName ?? principal.displayName,
      version: (before?.version ?? 0) + 1,
      archived: false,
      approvedReleaseId: before?.approvedReleaseId ?? null,
      updatedBy: actor.uid,
      updatedAt: new Date().toISOString(),
    };
    if (request.action === "assign") {
      const profile = (await transaction.get(firestore.doc(`users/${request.ownerUid}`))).data();
      const tiersActive = await userDocUsesAccessTier(firestore, profile, transaction);
      const target = await registeredPrincipalFromUserDoc(
        firestore,
        request.ownerUid,
        profile,
        transaction,
        tiersActive,
      );
      if (
        !profile ||
        profile.active === false ||
        !can(target, "content.create", { ownerId: request.ownerUid, unassignedDraft: true })
      )
        fail("Choose an active staff author.");
      after.ownerUid = request.ownerUid;
      after.ownerName = typeof profile.displayName === "string" ? profile.displayName.slice(0, 120) : "Staff owner";
    }
    if (request.action === "save") {
      // Figures, plugins and downloads read a dataset by its kind.
      if (before && isTableRelease(before.workingRelease) !== isTableRelease(request.release))
        fail("A table and a measure cannot replace each other. Create a new dataset.", 409);
      let releaseId = before?.state !== "approved" ? before?.workingReleaseId : undefined;
      if (request.release.changeKind === "correction") {
        releaseId =
          request.releaseId ??
          (before?.workingRelease?.changeKind === "correction" ? before.workingReleaseId : before?.approvedReleaseId);
        if (!validDatasetId(releaseId)) fail("Select an approved reporting release to correct.");
        const release = (await transaction.get(ref.collection("releases").doc(releaseId))).data();
        if (!release || !Number.isSafeInteger(release.approvedRevision))
          fail("This reporting release is not approved.", 409);
      } else if (before?.workingRelease?.changeKind === "correction") releaseId = undefined;
      after = {
        ...after,
        title: request.title.trim(),
        state: "draft",
        workingRelease: request.release,
        workingReleaseId: releaseId ?? randomUUID(),
      };
    }
    if (request.action === "restore") {
      if (!neverApproved(before)) fail("Only a dataset that was never approved can come back.", 409);
      after.state = "draft";
    }
    // Nothing public uses a dataset that was never approved, so its creator can archive it without an approver.
    if (request.action === "discard" && neverApproved(before)) {
      if (createdBy(before) !== actor.uid)
        fail(
          "Only the person who created this dataset can discard it. Ask a publisher or an admin to archive it.",
          403,
        );
      after.archived = true;
    } else if (request.action === "discard") {
      if (!["draft", "review"].includes(before.state)) fail("This dataset has no draft to discard.", 409);
      if (!request.reason?.trim()) fail("Say why you discard this draft.");
      // The working copy goes back to the approved release. Releases, figures and refresh jobs do not change.
      const releaseRef = ref.collection("releases").doc(before.approvedReleaseId);
      const revision = (await transaction.get(releaseRef)).data()?.approvedRevision;
      const approved = revision
        ? (await transaction.get(releaseRef.collection("revisions").doc(String(revision)))).data()?.release
        : null;
      if (!approved) fail("The approved release is unavailable.", 409);
      // The draft moves to the dataset's private history in the same write.
      transaction.create(ref.collection("discardedDrafts").doc(String(before.version)), {
        version: before.version,
        state: before.state,
        title: before.title,
        release: before.workingRelease,
        releaseId: before.workingReleaseId,
        discardedBy: actor.uid,
        discardedByName: principal.displayName,
        discardedAt: after.updatedAt,
        reason: request.reason.trim(),
      });
      after = {
        ...after,
        state: "approved",
        discardedDraftCount: (before.discardedDraftCount ?? 0) + 1,
        workingRelease: approved,
        workingReleaseId: before.approvedReleaseId,
      };
    }
    if (request.action === "review") {
      if (before.state !== "draft") fail("Save a draft before requesting review.", 409);
      validateAnyDatasetRelease(before.workingRelease, { complete: true });
      await requireTableChangeNote(transaction, ref, before);
      after.state = "review";
    }
    if (["approve", "archive"].includes(request.action)) {
      let refresh;
      if (request.action === "approve") {
        if (!["draft", "review"].includes(before.state)) fail("This dataset has no draft to approve.", 409);
        await requireTableChangeNote(transaction, ref, before);
        ({ refresh } = await writeApprovedRelease({
          firestore,
          transaction,
          datasetRef: ref,
          release: before.workingRelease,
          releaseId: before.workingReleaseId,
          expectedUseCount: request.expectedUseCount,
          requestId: request.requestId,
          approval: { approvedBy: actor.uid, approvedAt: after.updatedAt },
        }));
        after.state = "approved";
        if (before.workingRelease.changeKind === "new_release") after.approvedReleaseId = before.workingReleaseId;
      } else {
        refresh = await captureDatasetRefresh({
          firestore,
          transaction,
          datasetId: id,
          action: "archive",
          expectedUseCount: request.expectedUseCount,
          requestId: request.requestId,
        });
        after.archived = true;
      }
      after.refreshJobId = refresh.ref.id;
      refresh.write();
    }
    // These steps have written nothing yet, so the transaction can still read.
    const readsAllowed = ["assign", "save", "restore", "review"].includes(request.action);
    const canApprove = readsAllowed
      ? await canApproveRecord(firestore, transaction, id, after, principal)
      : summary(id, after, principal).canApprove;
    transaction.set(ref, after);
    transaction.create(receiptRef, { fingerprint: fingerprint(request), version: after.version });
    transaction.create(
      firestore.collection(AUDIT_COLLECTIONS.adminLogs).doc(),
      adminLogEntry({
        actorUid: actor.uid,
        actorEmail: actor.email ?? null,
        action: `dataset.${request.action}`,
        target: ref.path,
        before: before ? { version: before.version, state: before.state } : null,
        after: {
          version: after.version,
          state: after.state,
          archived: after.archived,
          ...(request.reason?.trim() ? { reason: request.reason.trim() } : {}),
        },
      }),
    );
    return { dataset: { ...after, ...summary(id, after, principal), canApprove }, replayed: false };
  });
}
function createDatasetsHandler({ firestore = db, requirePrincipalFn = requirePrincipal } = {}) {
  return async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
    try {
      const actor = await requirePrincipalFn(req, { includeAccountStatus: true });
      validateBoundedJsonRequest(req, MAX_REQUEST_BYTES);
      if (Buffer.byteLength(JSON.stringify(req.body) ?? "") > MAX_REQUEST_BYTES)
        fail("The dataset request is too large.", 413);
      const request = parseRequest(req.body);
      let result;
      if (!MUTATION_ACTIONS.includes(request.action)) {
        result = await firestore.runTransaction(async (transaction) => {
          const principal = await staffPrincipal(firestore, transaction, actor);
          const datasets = firestore.collection(DATASET_COLLECTION);
          if (request.action === "owners") {
            if (!can(principal, "content.edit.any", {}))
              fail("Global editorial access is required to choose an owner.", 403);
            let query = firestore.collection("users").orderBy("__name__").limit(51);
            if (request.cursor) query = query.startAfter(request.cursor);
            const rows = await transaction.get(query);
            const owners = [];
            const tiersActive = rows.docs.some((row) => Object.hasOwn(row.data(), "accessTier"))
              ? await accessTierReadsActive(firestore, transaction)
              : false;
            for (const row of rows.docs.slice(0, 50)) {
              const profile = row.data();
              const target = principalFromUserDoc(row.id, profile, tiersActive);
              if (profile.active !== false && can(target, "content.create", { ownerId: row.id, unassignedDraft: true }))
                owners.push({
                  uid: row.id,
                  name: typeof profile.displayName === "string" ? profile.displayName.slice(0, 120) : "Staff owner",
                });
            }
            return { owners, nextCursor: rows.size > 50 ? rows.docs[49].id : null };
          }
          if (request.action === "list") {
            let query = datasets.orderBy("__name__").limit(51);
            if (request.cursor) query = query.startAfter(request.cursor);
            const rows = await transaction.get(query);
            return {
              datasets: rows.docs
                .slice(0, 50)
                .filter((row) => !request.approvedOnly || (!row.data().archived && row.data().approvedReleaseId))
                .map((row) => summary(row.id, row.data(), principal)),
              nextCursor: rows.size > 50 ? rows.docs[49].id : null,
            };
          }
          const ref = datasets.doc(request.id);
          const record = (await transaction.get(ref)).data();
          if (!record) fail("This dataset is unavailable.", 404);
          if (request.action === "figure")
            return {
              figure: await readApprovedDatasetProjection({
                firestore,
                transaction,
                datasetId: request.id,
                version: request.version,
              }),
            };
          if (["refresh", "retry"].includes(request.action)) {
            if (request.action === "retry" && (!mayApprove(principal) || !canEditContent(principal, resource(record))))
              fail("Dataset approval permission is required.", 403);
            const refresh = record.refreshJobId
              ? (await transaction.get(firestore.doc(`cmsDatasetRefreshJobs/${record.refreshJobId}`))).data()
              : null;
            const owners = refresh
              ? await transaction.get(
                  firestore
                    .collection(`cmsDatasetRefreshJobs/${record.refreshJobId}/owners`)
                    .orderBy("__name__")
                    .limit(501),
                )
              : null;
            return {
              refresh: refresh
                ? {
                    id: record.refreshJobId,
                    status: refresh.status,
                    siteWideRunning: await siteWideUpdateRunning({
                      firestore,
                      transaction,
                      refresh,
                      owners: owners.docs.map((row) => row.data()),
                    }),
                    owners: owners.docs.map((row) => ({
                      title: row.data().capture.ownerTitle ?? "Published content",
                      status: row.data().status,
                      error: row.data().error ?? null,
                    })),
                    expectedUseCount: refresh.expectedUseCount,
                    expectedOwnerCount: refresh.expectedOwnerCount,
                    verifiedOwnerCount: refresh.verifiedOwnerCount,
                    supersededOwnerCount: refresh.supersededOwnerCount,
                    failedOwnerCount: refresh.failedOwnerCount,
                    receipt: refresh.receipt ?? null,
                  }
                : null,
            };
          }
          if (request.action === "release") {
            const releaseRef = ref.collection("releases").doc(request.releaseId);
            const head = (await transaction.get(releaseRef)).data();
            if (!head || !Number.isSafeInteger(head.approvedRevision))
              fail("This reporting release is unavailable.", 404);
            const wanted = request.revision ?? head.approvedRevision;
            if (wanted > head.approvedRevision) fail("This revision of the reporting release is unavailable.", 404);
            const revision = (await transaction.get(releaseRef.collection("revisions").doc(String(wanted)))).data();
            if (
              !revision ||
              (wanted === head.approvedRevision && revision.digest !== head.approvedDigest) ||
              fingerprint(revision.release) !== revision.digest
            )
              fail("This reporting release needs repair.", 409);
            return { release: revision.release };
          }
          if (request.action === "discardedDrafts") {
            let query = ref
              .collection("discardedDrafts")
              .orderBy("version", "desc")
              .select("version", "release.label", "release.period.label", "discardedAt", "discardedByName", "reason")
              .limit(DISCARDED_DRAFTS_PAGE + 1);
            if (request.before) query = query.startAfter(request.before);
            const rows = await transaction.get(query);
            const drafts = rows.docs.slice(0, DISCARDED_DRAFTS_PAGE).map((row) => discardedView(row.data()));
            return { drafts, nextBefore: rows.size > DISCARDED_DRAFTS_PAGE ? drafts.at(-1).version : null };
          }
          if (request.action === "discardedDraft") {
            const draft = (
              await transaction.get(ref.collection("discardedDrafts").doc(String(request.draftVersion)))
            ).data();
            if (!draft) fail("This discarded draft is unavailable.", 404);
            return { title: draft.title, release: draft.release };
          }
          if (request.action === "releases") {
            let query = ref.collection("releases").orderBy("__name__").limit(101);
            if (request.cursor) query = query.startAfter(request.cursor);
            const releases = await transaction.get(query);
            return {
              releases: await withApprovals(
                firestore,
                transaction,
                ref,
                releases.docs.slice(0, 100).map((row) => ({ id: row.id, ...row.data() })),
              ),
              hasMore: releases.size > 100,
              nextCursor: releases.size > 100 ? releases.docs[99].id : null,
            };
          }
          const uses = await transaction.get(
            firestore.collection("cmsDatasetUses").where("datasetId", "==", ref.id).limit(501),
          );
          if (uses.size > 500) fail("This dataset exceeds the supported use count.", 409);
          return {
            dataset: {
              ...record,
              ...summary(ref.id, record, principal),
              canApprove: await canApproveRecord(firestore, transaction, ref.id, record, principal),
            },
            useCount: uses.size,
            affectedUseCount: uses.docs.filter((row) =>
              affectedUse(row.data(), record.workingRelease.changeKind, record.workingReleaseId),
            ).length,
            uses: uses.docs.map((row) => {
              const use = row.data();
              return {
                title: use.ownerTitle ?? "Published content",
                publicPath: use.publicPath,
                policy: use.releasePolicy === "pinned" ? "Pinned release" : "Latest approved release",
              };
            }),
          };
        });
      } else result = await mutateDataset(firestore, actor, request);
      if (request.action === "retry" && result.refresh)
        await require("./lib/dataset-refresh").retryDatasetRefreshJob({ firestore, jobId: result.refresh.id, actor });
      return res.status(200).json({ success: true, ...result });
    } catch (error) {
      const status = error.status ?? 500;
      if (status >= 500)
        console.error("Dataset request failed", {
          code:
            Number.isInteger(error.code) && error.code >= 0 && error.code <= 16
              ? error.code
              : typeof error.code === "string" && /^[a-z0-9_/-]{1,80}$/i.test(error.code)
                ? error.code
                : "unknown",
        });
      return res.status(status).json({ error: status >= 500 ? "Datasets are unavailable. Try again." : error.message });
    }
  };
}
module.exports = {
  MUTATION_ACTIONS,
  createDatasetsHandler,
  mutateDataset,
  parseRequest,
  fingerprint,
  cmsDatasets: cmsOnRequest({ cors: true }, createDatasetsHandler()),
};
