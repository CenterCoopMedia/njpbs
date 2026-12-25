"use strict";
const { runReadOnlyTransaction } = require("./read-only-transaction");

const { createHash } = require("node:crypto");
const { FieldValue } = require("firebase-admin/firestore");
const {
  assertPublicDeploymentPointer,
  assertMediaPublicationReady,
  assertPublishedMediaReadiness,
} = require("./public-deployment-pointer");
const { assertPublishedAssetProjection } = require("./published-media-safety");
const { selectedAssets } = require("./public-content-projection");
const { mediaReplacementRef, mediaReplacementRuns } = require("./media-replacement");
const { publiclyVisible } = require("./public-video-references");
const { readFieldsInTransaction } = require("./transaction-field-read");
const { visibleLayoutBlocks } = require("./content-layout");
const { selectPublishedStoryCredits } = require("./published-story-credits");
const { useFullBuildForPausedPost } = require("./transitional-post-fallback");
const { collectPublishedMediaUsage } = require("./media-usage");
const { isPostRouteSlug, isSpanishPostSlug, postRoutePath, postSlugForPath } = require("./post-slug-contract");
const { createPostBackgroundOutputs } = require("./post-background-outputs");
const {
  bumpPublicContextRevision,
  publicContextDigest,
  readPublicContextInTransaction,
  readPublicContextRevisionInTransaction,
  readPublicBackgroundContextInTransaction,
} = require("./public-context-revision");

const { readNoBuildFamilyAdmission, selectsNoBuildPost } = require("./no-build-family-admission");
const {
  validateState,
  readNoBuildPostOwner,
  listNoBuildPostOwners,
  readNoBuildPostCapability,
  effectiveNoBuildPostState,
  candidateNoBuildContract,
  candidateSupportsPost,
  findNoBuildPostOwnersForSlug,
  CAPABILITY_PATH,
} = require("./no-build-post-ownership");
const { hasKeptCatalog, keepCatalog, refreshKeptCatalog } = require("./post-catalog-memory");
const { deploymentPublicationTarget, assertPublicationTarget } = require("./publication-target");
const {
  readCmsPublicationRuntimeControlInTransaction,
  assertCmsPublicationCloudAdmission,
} = require("./cms-publication-runtime-control");
const { fullBuildRetiredRefusal } = require("./build-free-refusal");
const { instantBlockAllowed, unsupportedPostBlockReason, joinedRecordIds } = require("./joined-records");
const { digest: canonicalDigest } = require("./no-build-page-ownership");
const { spotlightRouteFor } = require("./no-build-post-state");

const { publicationRuntime, runtimeFields } = require("./publication-runtime-owner");
const { homePostPlacements } = require("./home-source-catalog");
const { prepareHomePostRefreshInTransaction } = require("./no-build-home-ownership");
const STATE_PATH = "system/publicDeployment/noBuildPosts/current";
const TRANSPORT = "post-no-build-v1";
// The fields that the public Post decision reads. The other fields are larger:
// draft blocks, and the discovery data of a media asset.
const POST_DECISION_FIELDS = Object.freeze(["published", "publiclyVisible", "deleted", "status"]);
const MEDIA_DECISION_FIELDS = Object.freeze([
  "lifecycle",
  "source",
  "url",
  "altText",
  "credit",
  "mimeType",
  "width",
  "height",
  "animated",
  "thumbnails",
]);
const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
function refusal(message, scheduleDeferred) {
  return Object.assign(new Error(message), {
    status: 409,
    code: "post_publication_unavailable",
    ...(scheduleDeferred ? { scheduleDeferred: true } : {}),
  });
}
// Callers pass literal text; a reason built from Post content uses refusal() unmarked.
function refuse(message = "This Post cannot use instant publication.", scheduleDeferred = false) {
  throw refusal(message, scheduleDeferred);
}
function noBuildPostStateRef(firestore) {
  return firestore.doc(STATE_PATH);
}
function normalizeAdmission(config) {
  if (config.families) return config;
  return {
    ...config,
    valid: config.valid !== false && typeof config.postId === "string" && Boolean(config.postId),
    families: config.postId ? { posts: { mode: "ids", ids: [config.postId] } } : {},
  };
}
const LEGACY_HOME_CARD_REASON =
  "This Post is copied into a legacy Home card. Change that Home card to a Home source selection, then publish this Post again.";
const MEDIA_LIMIT_REASON = "This Post uses more than 100 media files. Remove some images, then publish again.";
// The public Post decision serves { kind: "post", receipt, published } under one
// 2 MiB limit (functions/public-content.js), so the reader gets what the envelope leaves.
const POST_DECISION_MAX_BYTES = 2 * 1024 * 1024;
function postReaderMaxBytes(receipt) {
  return (
    POST_DECISION_MAX_BYTES -
    Buffer.byteLength(JSON.stringify({ kind: "post", receipt, published: null })) +
    "null".length
  );
}
// Acceptance runs before the serving receipt exists. This receipt has the serving
// receipt's fields at their widest values, so a Post accepted here fits when served.
function widestPostReceipt({ postId, slug, ownedSlugs }) {
  const integer = Number.MAX_SAFE_INTEGER;
  const digest = "f".repeat(64);
  return {
    schemaVersion: 1,
    postId,
    operationId: "f".repeat(20),
    rendererSha: "f".repeat(40),
    sourceVersion: integer,
    slug,
    ownedSlugs,
    visible: true,
    admissionRevision: integer,
    contextDigest: digest,
    snapshotDigest: digest,
    datasetFiguresDigest: digest,
    generation: integer,
  };
}
const RESPONSE_SIZE_REASON =
  "This Post is too large to show on the public site with the programs, events, sponsors and newsletters it links. " +
  "Remove some linked cards or shorten the longest text, then publish again.";
/** The first reason a published Post cannot publish build-free, in words staff can act on. */
function unsupportedSnapshotReason(document) {
  const snapshot = document?.published;
  if (!snapshot || snapshot.metadata?.type !== "post") return "This record is not a Post with a published snapshot.";
  if (!isPostRouteSlug(snapshot.metadata.slug)) {
    return "This Post slug must use only lowercase letters, numbers and single hyphens. Change the slug, then publish again.";
  }
  if (!Number.isSafeInteger(snapshot.sourceVersion) || snapshot.sourceVersion < 1)
    return "This Post has no valid published version.";
  try {
    selectPublishedStoryCredits(snapshot.metadata.credits);
  } catch {
    return "This Post has a credit that is not a registered author or a custom name. Fix the credits, then publish again.";
  }
  if (joinedRecordIds(snapshot.blocks).length > 100) {
    return "This Post links more than 100 programs, events, sponsors or newsletters. Remove some, then publish again.";
  }
  const block = visibleLayoutBlocks(snapshot.blocks).find((block) => !instantBlockAllowed(block.type));
  if (block) return unsupportedPostBlockReason(block.type);
  return null;
}
function supportedSnapshot(document) {
  return unsupportedSnapshotReason(document) === null;
}
/** The reason is the answer staff see instead of a generic unavailability message. */
function refuseWithReason({ owned, fallback, reason }) {
  if (!owned && fallback) fallback.reason = reason;
  throw refusal(reason);
}
// Owners can share media in a catalog. Keep the paired snapshots and the
// replacement fence inside this transaction, including reads still in flight.
function createPostMediaReader(firestore, transaction) {
  const byId = new Map();
  return async (assetIds) => {
    const missing = assetIds.filter((id) => !byId.has(id));
    if (missing.length) {
      const batch = Promise.all([
        readFieldsInTransaction(
          transaction,
          missing.map((id) => firestore.doc(`media_assets/${id}`)),
          MEDIA_DECISION_FIELDS,
        ),
        // Public projections and replacements are compared in full.
        transaction.getAll(
          ...missing.flatMap((id) => [firestore.doc(`media_assets_public/${id}`), mediaReplacementRef(firestore, id)]),
        ),
      ]);
      missing.forEach((id, index) =>
        byId.set(
          id,
          batch.then(([privateAssets, assets]) => ({
            id,
            privateSnapshot: privateAssets[index],
            publicSnapshot: assets[index * 2],
            replacement: assets[index * 2 + 1],
          })),
        ),
      );
    }
    return Promise.all(assetIds.map((id) => byId.get(id)));
  };
}

const postAssetIds = (snapshot) => collectPublishedMediaUsage({ collection: "cmsPosts", snapshot }).assetIds;
function supportsPostMediaInTransaction(transaction, firestore, document, options) {
  return supportsMediaAssetsInTransaction(transaction, firestore, postAssetIds(document.published), options);
}
async function supportsMediaAssetsInTransaction(
  transaction,
  firestore,
  assetIds,
  { accepting = false, readMedia = createPostMediaReader(firestore, transaction), deployment = undefined } = {},
) {
  if (assetIds.length > 100) return false;
  const assets = await readMedia(assetIds);
  try {
    let uploadedMediaReady = false;
    if (assets.some((asset) => asset.privateSnapshot?.data()?.source === "upload")) {
      const pointer = deployment ?? (await transaction.get(firestore.doc("system/publicDeployment"))).data();
      if (accepting) assertMediaPublicationReady(pointer);
      else assertPublishedMediaReadiness(pointer);
      uploadedMediaReady = true;
    }
    const projections = new Map(
      assets.map(({ id, privateSnapshot, publicSnapshot, replacement }) => {
        if (mediaReplacementRuns(replacement)) refuse();
        return [
          id,
          assertPublishedAssetProjection({
            assetId: id,
            owner: "published Post",
            privateSnapshot,
            publicSnapshot,
            uploadedMediaReady,
          }),
        ];
      }),
    );
    // Use the public reader's origin, MIME and dimension contract at acceptance,
    // in addition to the save owner's exact projection and lifecycle fence.
    selectedAssets({ assetIds }, projections);
    return true;
  } catch (error) {
    if (error.status) refuse("This Post media is not ready for instant publication.");
    throw error;
  }
}
function postPlacements(snapshot, postId, slugs, metadata) {
  return homePostPlacements(
    { blocks: snapshot?.blocks, homeHero: snapshot?.metadata?.homeHero },
    postId,
    slugs,
    metadata,
  );
}
async function readHomePlacements(
  transaction,
  firestore,
  postId,
  slugs,
  metadata,
  previousMetadata,
  readHome = () => transaction.get(firestore.doc("cmsPages/home")),
) {
  const home = (await readHome()).data();
  if (!publiclyVisible(home)) return [];
  const placements = postPlacements(home.published, postId, slugs, metadata);
  const previous = previousMetadata ? postPlacements(home.published, postId, slugs, previousMetadata) : [];
  // A legacy body block can share an ID with the virtual hero section.
  return [
    ...new Map(
      [...previous, ...placements].map((section) => [JSON.stringify([section.section, section.blockId]), section]),
    ).values(),
  ];
}
function assertRefreshableHome(placements) {
  if (placements.some((section) => !section.refreshable)) refuse(LEGACY_HOME_CARD_REASON);
}
async function assertHomePilotExclusion(transaction, firestore, state, snapshot) {
  if (!state?.operationId || state.mode === "static") return;
  const post = (await transaction.get(firestore.doc(`cmsPosts/${state.postId}`))).data();
  assertRefreshableHome(postPlacements(snapshot, state.postId, state.ownedSlugs, post?.published?.metadata));
}
function prepareBackground(firestore, postId, runtime) {
  // Admission uses only this existing owner's transaction preparation. Generation
  // and immutable storage stay with the existing publication service, off-path.
  return createPostBackgroundOutputs({
    firestore,
    runtime,
    enabled: true,
    postIds: [postId],
    contentApiEnabled: true,
    readContextInTransaction: (transaction) => readPublicBackgroundContextInTransaction(transaction, firestore),
  });
}

/** Select and reserve before acceptance. The caller keeps auth, validation,
 * history and media writes in its existing transaction. A previously owned Post
 * never returns to the build strategy merely because serving/admission is off. */
async function prepareNoBuildPostPublication({
  firestore,
  transaction,
  collection,
  documentId,
  nextDocument,
  queueRef,
  actor,
  config,
  fallback,
  target,
  electionResultsRefresh,
  videoReplacementRefresh,
  validationOnly = false,
}) {
  if (collection !== "cmsPosts" && !(collection === "cmsPages" && documentId === "home")) return null;
  if (collection === "cmsPages") {
    for (const { state } of await listNoBuildPostOwners({ firestore, transaction })) {
      await assertHomePilotExclusion(transaction, firestore, state, nextDocument.published);
    }
    return null;
  }
  const owner = await readNoBuildPostOwner({ firestore, transaction, postId: documentId });
  const capability = await readNoBuildPostCapability({ firestore, transaction });
  let state = effectiveNoBuildPostState(owner.state, capability);
  if (state?.mode === "static") {
    if (state.postId === documentId && publiclyVisible(nextDocument)) {
      const pointer = assertPublicDeploymentPointer(
        (await transaction.get(firestore.doc("system/publicDeployment"))).data(),
      );
      if (pointer.state !== "idle")
        refuse("A public code release is in progress. Try this publication again shortly.", true);
    }
    return null;
  }
  config =
    config === undefined ? await readNoBuildFamilyAdmission({ firestore, transaction }) : normalizeAdmission(config);
  const owned = Boolean(owner.state?.operationId);
  const withdrawal = owned && !publiclyVisible(nextDocument);
  const selected = selectsNoBuildPost(config, documentId);
  if (owned && !withdrawal && !selected) refuse("Instant publication no longer admits this owned Post.");
  if (!selected && !withdrawal) return null;
  if (useFullBuildForPausedPost({ owned, admissionEnabled: config.enabled })) return null;
  if (
    !withdrawal &&
    (await listNoBuildPostOwners({ firestore, transaction, mode: "static" })).some((claim) => claim.state.visible)
  ) {
    refuse(
      "A retained static Post blocks family publication. Ask the operator to complete the approved Post cutover first.",
    );
  }
  if (!withdrawal && (!config.enabled || state?.servingEnabled === false || capability?.servingEnabled === false)) {
    refuse("Instant publication is paused. The owned public route stays protected.", true);
  }
  if (
    !withdrawal &&
    isSpanishPostSlug(nextDocument.published?.metadata?.slug) &&
    capability?.spanishPostVersion !== 1
  ) {
    refuse("The installed Post renderer does not support Spanish editions yet.");
  }
  if (!state) {
    if (capability?.schemaVersion !== 2) refuse("The active public renderer does not support Post family admission.");
    state = {
      schemaVersion: 1,
      postId: documentId,
      rendererSha: capability.rendererSha,
      servingEnabled: capability.servingEnabled,
      generation: capability.generation,
      ownedSlugs: [],
      operationId: null,
    };
  }
  if (
    publiclyVisible(nextDocument) &&
    !require("./election-results-compatibility").supportsElectionResults(nextDocument.published, capability)
  ) {
    refuse("The installed Post renderer does not support election results yet.");
  }
  if (
    publiclyVisible(nextDocument) &&
    require("./data-figure-compatibility").containsVisibleDataFigure(nextDocument.published) &&
    !require("./data-figure-compatibility").supportsDataFigures(capability, nextDocument.published)
  ) {
    refuse("The installed Post renderer does not support data figures yet.");
  }
  if (publiclyVisible(nextDocument)) {
    const reason =
      unsupportedSnapshotReason(nextDocument) ??
      ((await supportsPostMediaInTransaction(transaction, firestore, nextDocument, { accepting: true }))
        ? null
        : MEDIA_LIMIT_REASON);
    if (reason) {
      refuseWithReason({ owned, fallback, reason });
    }
  }
  const pointerRef = firestore.doc("system/publicDeployment");
  const pointer = assertPublicDeploymentPointer((await transaction.get(pointerRef)).data());
  if (!withdrawal && pointer.activeCommitSha !== state.rendererSha) {
    refuse("A public code release is in progress. Try this publication again shortly.", true);
  }
  if (
    publiclyVisible(nextDocument) &&
    !validationOnly &&
    pointer.state !== "idle" &&
    pointer.candidateCommitSha !== state.rendererSha
  ) {
    // The leased candidate can serve this Post before settle, and settle refuses a Post it cannot render.
    const candidate = (
      await transaction.get(
        firestore.doc(`system/publicDeployment/buildBatches/${pointer.candidateBuildBatchId}/candidates/worker`),
      )
    ).data();
    const contract = candidateNoBuildContract(candidate?.noBuildPost);
    const published = nextDocument.published;
    // A candidate returning this Post to static seals its current publication; settle refuses any newer one.
    if (
      !contract ||
      candidate?.noBuildStatic?.postId === documentId ||
      (await candidatePostRefusal({
        firestore,
        transaction,
        candidate: { commitSha: pointer.candidateCommitSha },
        contract,
        published,
        state: {
          postId: documentId,
          slug: published?.metadata?.slug,
          visible: true,
          ...(published?.datasetFigures ? { datasetFiguresDigest: canonicalDigest(published.datasetFigures) } : {}),
        },
      }))
    ) {
      refuse(
        "The site update in progress cannot show this Post yet. Keep your draft and publish again when the update finishes, in a few minutes.",
        true,
      );
    }
  }
  const snapshot = nextDocument.published;
  require("./dataset-dependencies").validateFrozenDatasetFigures(snapshot);
  if (!snapshot?.metadata || !Number.isSafeInteger(snapshot.sourceVersion)) refuse();
  const slugs = [
    ...new Set([...(state.ownedSlugs ?? []), snapshot.metadata.slug, ...(snapshot.metadata.previousSlugs ?? [])]),
  ];
  if (!withdrawal) {
    // Acceptance reads the response the public reader will serve, under the same size limit.
    let input;
    try {
      input = await require("../published-post-reader").readPublishedPost({
        firestore,
        transaction,
        documentId,
        nextDocument,
        slug: snapshot.metadata.slug,
        now: new Date(snapshot.publishedAt),
        maxBytes: postReaderMaxBytes(
          widestPostReceipt({ postId: documentId, slug: snapshot.metadata.slug, ownedSlugs: slugs }),
        ),
      });
    } catch (error) {
      if (error.tooLarge) refuse(RESPONSE_SIZE_REASON);
      if (snapshot.datasetFigures && error.readerCode)
        refuse("The Post and its data figures exceed the public input limit or use an unavailable dependency.");
      // A Post without data figures keeps its other reader refusals for serving; Firestore errors still end the transaction.
      if (snapshot.datasetFigures || typeof error.code === "number") throw error;
    }
    if (snapshot.datasetFigures && input.kind !== "published-post")
      refuse("The data figure Post has no valid public input.");
  }
  if (slugs.length > 100 || slugs.some((slug) => !isPostRouteSlug(slug))) {
    refuse(
      "This Post has more than 100 previous slugs, or a previous slug with letters, numbers and single hyphens only is missing.",
    );
  }
  const previousDocument = (await transaction.get(firestore.doc(`cmsPosts/${documentId}`))).data();
  if (videoReplacementRefresh)
    require("./source-video-replacement-publication").assertVideoReplacementRefresh(
      previousDocument,
      nextDocument,
      videoReplacementRefresh,
    );
  if (electionResultsRefresh) {
    require("./election-source-refresh").assertElectionSourceRefresh(
      previousDocument,
      nextDocument,
      electionResultsRefresh,
    );
  }
  const affectedHomeSections = await readHomePlacements(
    transaction,
    firestore,
    documentId,
    slugs,
    snapshot.metadata,
    publiclyVisible(previousDocument) ? previousDocument?.published?.metadata : undefined,
  );
  // A copied legacy Home card has no build-free refresh. An owned route cannot
  // silently switch transports or leave those copies stale.
  if (affectedHomeSections.some((section) => !section.refreshable)) {
    refuseWithReason({ owned, fallback, reason: LEGACY_HOME_CARD_REASON });
  }
  // An initialized complete context is a release prerequisite, not a constant
  // synthesized by the pilot. Every relevant producer advances it atomically.
  const contextRevision = (await readPublicContextRevisionInTransaction(transaction, firestore)) + 1;
  const previousQueueRef = state.operationId ? firestore.doc(`cmsPublishQueue/${state.operationId}`) : null;
  const previousQueue = previousQueueRef ? (await transaction.get(previousQueueRef)).data() : null;
  if (previousQueueRef && previousQueue?.transport !== TRANSPORT) refuse();
  const previousHomeReceipt = previousQueue?.homeFullBuild;
  let previousHomeRef = null;
  let supersedePreviousHome = false;
  if (previousHomeReceipt?.status === "reserved") {
    if (
      !/^[A-Za-z0-9]{20}$/.test(previousHomeReceipt.queueId ?? "") ||
      previousHomeReceipt.sourceOperationId !== state.operationId
    )
      refuse();
    previousHomeRef = firestore.doc(`cmsPublishQueue/${previousHomeReceipt.queueId}`);
    const previousHome = (await transaction.get(previousHomeRef)).data();
    if (
      !["serializer", "github"].includes(previousHome?.transport) ||
      previousHome.homeFullBuild?.sourceOperationId !== state.operationId
    )
      refuse();
    supersedePreviousHome = previousHome.status === "reserved";
  }
  const provider = owner.state
    ? publicationRuntime(owner.state.runtime ?? { owner: "node-compute", release: owner.state.rendererSha }).owner
    : "cloudflare";
  const runtime = publicationRuntime({ owner: provider, release: state.rendererSha });
  if (provider === "cloudflare") {
    target = assertPublicationTarget(target ?? deploymentPublicationTarget(firestore));
    const control = await readCmsPublicationRuntimeControlInTransaction({ firestore, transaction });
    assertCmsPublicationCloudAdmission(control, { commitSha: state.rendererSha, serializerId: target.serializerId });
    if (withdrawal && pointer.activeCommitSha !== state.rendererSha) {
      throw Object.assign(new Error("The active Post renderer changed. Try this removal again shortly."), {
        code: "failed-precondition",
      });
    }
  } else {
    throw fullBuildRetiredRefusal();
  }
  for (const slug of slugs) {
    const claims = await listNoBuildPostOwners({ firestore, transaction, slug });
    if (claims.some((claim) => claim.state.postId !== documentId)) refuse("Another Post owns this public route.");
  }
  const writeHomeRefresh = await prepareHomePostRefreshInTransaction({
    firestore,
    transaction,
    postId: documentId,
    nextDocument,
    queueId: queueRef.id,
    affectedSections: affectedHomeSections,
  });
  const writeBackground = await prepareBackground(firestore, documentId, runtime).prepareInTransaction({
    transaction,
    queueId: queueRef.id,
    postId: documentId,
    nextDocument,
    homePlacementPaths: affectedHomeSections.length ? ["/"] : [],
  });
  const generation = Math.max(pointer.lastReservedGeneration, state.generation) + 1;
  if (!Number.isSafeInteger(generation)) refuse();
  const contentRedirectUrl =
    snapshot.metadata?.contentLinkMode === "custom" ? new URL(snapshot.metadata.contentLinkUrl).href : null;
  if (contentRedirectUrl && require("./content-link").contentLinkError(snapshot.metadata))
    refuse("The custom content URL is invalid.");
  // The publish confirmation reads the Post at the address the active renderer serves.
  const spotlight = spotlightRouteFor(capability, snapshot.metadata);
  const operation = {
    schemaVersion: 1,
    ...(contentRedirectUrl || state?.contentRedirectUrl !== undefined ? { contentRedirectUrl } : {}),
    ...(spotlight || state?.spotlight !== undefined ? { spotlight } : {}),
    operationId: queueRef.id,
    generation,
    rendererSha: state.rendererSha,
    admissionRevision: config.admissionRevision ?? null,
    postId: documentId,
    sourceVersion: snapshot.sourceVersion,
    slug: snapshot.metadata.slug,
    ...([1, 2].includes(capability?.dataFigureVersion)
      ? { snapshotDigest: require("./dataset-dependencies").digest(snapshot) }
      : {}),
    ...(snapshot.datasetFigures
      ? { datasetFiguresDigest: require("./dataset-dependencies").digest(snapshot.datasetFigures) }
      : {}),
    visible: publiclyVisible(nextDocument),
    ownedSlugs: slugs,
  };
  const change = {
    collection,
    id: documentId,
    sourceVersion: snapshot.sourceVersion,
    ...(operation.visible ? {} : { operation: "withdraw" }),
  };
  const removalContext = operation.visible
    ? null
    : await readPublicBackgroundContextInTransaction(transaction, firestore);
  const withdrawalRevision = removalContext && removalContext.withdrawalRevision + 1;
  if (!operation.visible && (!Number.isSafeInteger(withdrawalRevision) || withdrawalRevision < 1)) refuse();
  const cloudWithdrawal = !operation.visible && provider === "cloudflare";
  if (cloudWithdrawal) {
    await require("./no-build-post-withdrawal").assertWithdrawalReady({ firestore, transaction });
  }
  // A cloud withdrawal whose background preparation failed keeps its failed
  // admission row; the staff retry repairs it under this same operation.
  if (!operation.visible && !cloudWithdrawal) {
    const { WITHDRAWAL_REPAIR_MESSAGE } = require("./transitional-post-withdrawal");
    throw fullBuildRetiredRefusal(WITHDRAWAL_REPAIR_MESSAGE);
  }
  const queue = {
    backgroundRuntime: runtime,
    status: "pending",
    transport: TRANSPORT,
    triggeredBy: actor.uid,
    triggeredByEmail: actor.email ?? null,
    triggeredAt: FieldValue.serverTimestamp(),
    completedAt: null,
    error: null,
    changes: [change],
    noBuildPost: operation,
    affectedHomeSections,
    homeAffected: affectedHomeSections.length > 0,
    // Confirmation recovery finds unsettled withdrawals by this marker only.
    ...(!operation.visible ? { withdrawalRevision, withdrawalOutputsPendingAt: FieldValue.serverTimestamp() } : {}),
    ...(cloudWithdrawal && writeBackground.preparationFailed ? { backgroundAdmissionFailed: true } : {}),
    nextAttemptAt: 0,
    attempts: 0,
    claim: null,
  };
  const warnings =
    !operation.visible && affectedHomeSections.length
      ? [
          `Home will lose a card in: ${affectedHomeSections.map((section) => section.title).join(", ")}. Review those sections.`,
          require("./no-build-post-withdrawal").HOME_OUTPUT_WITHDRAWAL_WARNING,
        ]
      : [];
  // Every listing output excludes noindex Posts, but the feed and Content API write a custom link's
  // destination into Posts that link to it. An owner without this field predates it and counts as listed.
  const everListed =
    (owner.state ? owner.state.everListed !== false : Boolean(previousDocument?.published)) ||
    (operation.visible &&
      (snapshot.metadata.seo?.noindex !== true || snapshot.metadata.contentLinkMode === "custom")) ||
    affectedHomeSections.length > 0;
  // A catalog finds the Posts that changed since its last read by this number (readChangedOwners).
  const nextOwner = { ...state, ...runtimeFields(runtime), ...operation, everListed, contextRevision };
  if (!operation.visible)
    nextOwner.durableWithdrawal = require("./no-build-post-ownership").postWithdrawalMarker(documentId, operation);
  if (!operation.datasetFiguresDigest) delete nextOwner.datasetFiguresDigest;
  if (!operation.snapshotDigest) delete nextOwner.snapshotDigest;
  return {
    transport: TRANSPORT,
    operation,
    requiresPrimaryAdmission: false,
    queueId: queueRef.id,
    contentQueueId: queueRef.id,
    homeFullBuildQueueId: null,
    affectedHomeSections,
    warnings,
    write() {
      const cancelPrevious = previousQueue && !["success", "cancelled"].includes(previousQueue.status);
      if (cancelPrevious || supersedePreviousHome) {
        transaction.update(previousQueueRef, {
          ...(cancelPrevious
            ? {
                status: "cancelled",
                completedAt: FieldValue.serverTimestamp(),
                claim: null,
                nextAttemptAt: null,
                error: "Superseded by a newer instant publication",
              }
            : {}),
          ...(supersedePreviousHome ? { homeFullBuild: { ...previousHomeReceipt, status: "superseded" } } : {}),
        });
      }
      if (supersedePreviousHome) {
        // Maintenance follows only the current operation. Settle the predecessor's
        // unpromoted reservation before replacing that operation, even if its
        // detail publication already succeeded. Already queued builds still drain.
        transaction.update(previousHomeRef, { status: "superseded", completedAt: FieldValue.serverTimestamp() });
      }
      transaction.create(queueRef, queue);
      transaction.set(owner.ref, nextOwner);
      bumpPublicContextRevision(transaction, firestore, {
        recordPublication: { family: "posts", contextRevision },
        withdrawal: !operation.visible,
        postWithdrawal: removalContext,
        withdrawnAddresses: { postId: documentId, slugs: operation.ownedSlugs },
        ...(removalContext && !everListed
          ? {
              unlistedWithdrawal: {
                revision: withdrawalRevision,
                listedRevision: removalContext.listedWithdrawalRevision,
              },
            }
          : {}),
      });
      writeBackground();
      writeHomeRefresh();
    },
  };
}

/** What a decision needs from one Post record. It depends on that record only, so a catalog keeps it for as long as
 * the record has the same update time. */
function postDecisionFacts(document) {
  const published = document?.published;
  const facts = {
    exists: document !== undefined,
    visible: publiclyVisible(document),
    published: published && { sourceVersion: published.sourceVersion, metadata: published.metadata },
    snapshotDigest: published ? canonicalDigest(published) : null,
    datasetFiguresDigest: published?.datasetFigures ? canonicalDigest(published.datasetFigures) : null,
  };
  // A withdrawn or damaged Post never reaches these checks, so their errors wait for the use.
  try {
    return { ...facts, assetIds: supportedSnapshot(document) ? postAssetIds(published) : null };
  } catch (error) {
    return { ...facts, error };
  }
}
const updateTimeOf = (record) => record.updateTime?.valueOf();
const readDecisionRecord = async (firestore, transaction, postId) =>
  (await readFieldsInTransaction(transaction, [firestore.doc(`cmsPosts/${postId}`)], POST_DECISION_FIELDS))[0];

/** Each Firestore client keeps the facts of the Posts in its last catalog. */
const catalogFacts = new WeakMap();

/** Reads the update time of each known record in this transaction, and in full only the new and changed records. */
async function readCatalogFacts({ firestore, transaction, postIds }) {
  const known = catalogFacts.get(firestore) ?? new Map();
  const knownIds = postIds.filter((postId) => known.has(postId));
  const refs = knownIds.map((postId) => firestore.doc(`cmsPosts/${postId}`));
  const records = refs.length ? await readFieldsInTransaction(transaction, refs, ["status"]) : [];
  const updateTimes = new Map(knownIds.map((postId, index) => [postId, updateTimeOf(records[index])]));
  const entries = await Promise.all(
    postIds.map(async (postId) => {
      const entry = known.get(postId);
      if (entry?.updateTime && entry.updateTime === updateTimes.get(postId)) return [postId, entry];
      const record = await readDecisionRecord(firestore, transaction, postId);
      return [postId, { updateTime: updateTimeOf(record), facts: postDecisionFacts(record.data()), home: null }];
    }),
  );
  const current = new Map(entries);
  catalogFacts.set(firestore, current);
  return current;
}

/** The controls of one decision, each read once in its transaction. */
async function readDecisionControls({ firestore, transaction, rendererSha, readLease }) {
  let home;
  const { pointer, candidate } = await readLease();
  const capability = await readNoBuildPostCapability({ firestore, transaction });
  const readHome = () => (home ??= transaction.get(firestore.doc("cmsPages/home")));
  return { firestore, transaction, pointer, candidate, capability, rendererSha, readHome };
}
async function readDecisionContext({ firestore, transaction }) {
  const admission = await readNoBuildFamilyAdmission({ firestore, transaction });
  const revision = await readPublicContextRevisionInTransaction(transaction, firestore);
  const readMedia = createPostMediaReader(firestore, transaction);
  return { admission, revision, contextDigest: publicContextDigest(revision), readMedia };
}

/** Version and visibility are checked in the same read transaction as ownership.
 * Nothing here selects an older static baseline for an owned path. */
async function readNoBuildPostDecision({ firestore, path, rendererSha, probe, log, authorityOnly = false }) {
  return runReadOnlyTransaction(firestore, (transaction) =>
    readNoBuildPostDecisionInTransaction({ firestore, transaction, path, rendererSha, probe, log, authorityOnly }),
  );
}
async function readNoBuildPostDecisionInTransaction({
  firestore,
  transaction,
  path,
  rendererSha,
  probe,
  log = console,
  authorityOnly = false,
}) {
  const slug = postSlugForPath(path);
  const receipts = ["/_publication.json", "/_content-status.json"].includes(path);
  const {
    backgroundOutputForPath: outputForPath,
    isBackgroundAssetPath,
    lastGood,
  } = require("./post-background-outputs");
  const { VIDEO_CATALOG_OUTPUT, recordOutputForPath, recordFamilyRegistered } = require("./no-build-record-namespace");
  const recordFamily = recordOutputForPath(path);
  if (recordFamily && !(await recordFamilyRegistered({ firestore, transaction, family: recordFamily })))
    return { kind: "pass" };
  const background = outputForPath(path) || isBackgroundAssetPath(path);
  if (!receipts && !background && !slug) return { kind: "pass" };
  const contextBackground =
    background &&
    (await require("./public-context-background-reader").readPublicContextBackgroundInTransaction({
      firestore,
      transaction,
      path,
      rendererSha,
    }));
  if (contextBackground) return contextBackground;
  if (background === VIDEO_CATALOG_OUTPUT) return { kind: "pass" };
  const readLease = async () => {
    const pointer = assertPublicDeploymentPointer(
      (await transaction.get(firestore.doc("system/publicDeployment"))).data(),
    );
    const candidate =
      pointer.state !== "idle" && rendererSha === pointer.candidateCommitSha
        ? (
            await transaction.get(
              firestore.doc(`system/publicDeployment/buildBatches/${pointer.candidateBuildBatchId}/candidates/worker`),
            )
          ).data()
        : null;
    return { pointer, candidate };
  };
  // The artifact probe asks only for the exact candidate lease. Lease
  // acquisition and settlement each qualify every Post owner in their own
  // transaction; reading every owner here too outlasts the Worker's reader
  // limit (476 reads for 183 Posts), so the probe would never answer.
  if (receipts && probe) {
    const { pointer, candidate } = await readLease();
    if (
      pointer.state === "idle" ||
      pointer.candidateBuildBatchId !== probe.buildBatchId ||
      candidate?.workerVersionId !== probe.versionId ||
      candidate.commitSha !== rendererSha
    )
      refuse();
    return { kind: "baseline-probe" };
  }
  // The post-serve check of an aggregate background reply compares only the
  // admission revision and bucket. The first read already qualified every
  // owner, so the second read does not read every Post again (#1140).
  if (authorityOnly) {
    if (!background || slug) throw new Error("An authority-only read is for an aggregate background output.");
    // A release switch during the serve still fences the bytes.
    const { pointer } = await readLease();
    if (pointer.state === "idle" && pointer.activeCommitSha !== rendererSha) refuse();
    if (background === "home" && !lastGood((await transaction.get(firestore.doc("cmsBackgroundOutputs/home"))).data()))
      return { kind: "pass" };
    const admission = await readNoBuildFamilyAdmission({ firestore, transaction });
    if (!admission.valid) refuse("Instant publication admission is unavailable.");
    const contextDigest = await readPublicContextInTransaction(transaction, firestore);
    return {
      kind: "background",
      catalog: { schemaVersion: 1, rendererSha, admissionRevision: admission.admissionRevision, contextDigest },
      backgroundBucket: admission.backgroundBucket,
    };
  }
  let controls;
  let shared;
  if (!slug && hasKeptCatalog(firestore)) {
    controls = await readDecisionControls({ firestore, transaction, rendererSha, readLease });
    shared = await readDecisionContext({ firestore, transaction });
    const catalog = await refreshKeptCatalog({ ...controls, ...shared }, readOwnedPostDecision);
    const { backgroundBucket } = shared.admission;
    if (catalog && background === "home") {
      const homeState = (await transaction.get(firestore.doc("cmsBackgroundOutputs/home"))).data();
      if (!lastGood(homeState)) return { kind: "pass" };
    }
    if (catalog) return background ? { kind: "background", catalog, backgroundBucket } : { kind: "receipts", catalog };
  }
  const malformedOwners = [];
  const owners = (
    slug
      ? await findNoBuildPostOwnersForSlug({ firestore, transaction, slug })
      : await listNoBuildPostOwners({
          firestore,
          transaction,
          onMalformedOwner: (owner) => malformedOwners.push(owner),
        })
  ).filter((owner) => owner.state.operationId);
  if (!owners.length && !malformedOwners.length) return { kind: "pass" };
  if (slug && owners.length !== 1) refuse("Two Posts claim the same public route.");
  controls ??= await readDecisionControls({ firestore, transaction, rendererSha, readLease });
  const { pointer, candidate } = controls;
  if (background === "home") {
    if (!malformedOwners.length && owners.every((owner) => owner.state.mode === "static")) return { kind: "pass" };
    const homeState = (await transaction.get(firestore.doc("cmsBackgroundOutputs/home"))).data();
    // Without a verified Home manifest, keep the existing static copy.
    if (!lastGood(homeState)) return { kind: "pass" };
  }
  shared ??= await readDecisionContext({ firestore, transaction });
  // Every owner checks the same Home document and media of this one transaction.
  const context = { ...controls, ...shared };
  const { admission, contextDigest, readMedia } = context;
  if (slug) return readOwnedPostDecision({ ...context, owner: owners[0], path, slug });
  // A held or reconciling lease changes nothing for the active renderer: it leaves out a
  // damaged Post, which keeps its route claim and answers 503. The leased candidate must
  // qualify every owner. Settle never takes a catalog as proof; it reads each Post route and
  // requires the candidate's renderer, and every catalog cache is keyed by renderer (#1053).
  const canSkipUnverifiedSnapshot = !candidate && pointer.activeCommitSha === rendererSha && admission.valid;
  if (!canSkipUnverifiedSnapshot && malformedOwners.length) refuse("Instant Post ownership is unavailable.");
  const posts = [];
  const refusedPosts = [];
  let generation = pointer.activeGeneration;
  const single = owners.length === 1 && !malformedOwners.length;
  const refuseOwner = ({ postId, ownedSlugs, generation: ownerGeneration = 0 }, reason) => {
    refusedPosts.push({ postId, ownedSlugs });
    if (Number.isSafeInteger(ownerGeneration)) generation = Math.max(generation, ownerGeneration);
    log.warn?.("Public Post catalog owner refused", { postId, reason });
  };
  for (const owner of malformedOwners) refuseOwner(owner, "malformed_owner");
  const factsById = await readCatalogFacts({
    firestore,
    transaction,
    postIds: owners.map(({ state }) => state.postId),
  });
  // One read for the media of all Posts. Each Post then takes its own files from it.
  await readMedia([
    ...new Set(owners.flatMap(({ state }) => (state.visible && factsById.get(state.postId).facts.assetIds) || [])),
  ]);
  // Reconcile every owner in one read transaction, all at once: a switch turns
  // the decision cache off, and the Worker ends a catalog read after 3 s. Eight
  // owners at a time took 3 s for 147 Posts, and newer Posts then answered 404.
  // Ordinary catalogs can omit a bad snapshot while preserving its route claims.
  const replies = await Promise.all(
    owners.map((owner) =>
      // A catalog read returns before the address matters; any address of the slug serves.
      readOwnedPostDecision({
        ...context,
        owner,
        path: single ? path : postRoutePath(owner.state.slug, false),
        catalog: !single,
        known: factsById.get(owner.state.postId),
        canSkipUnverifiedSnapshot,
      }),
    ),
  );
  for (const reply of replies) {
    if (reply.kind === "unverified-snapshot") {
      refuseOwner(reply, "snapshot_mismatch");
    } else {
      if (single) return reply;
      posts.push(reply.receipt);
      generation = Math.max(generation, reply.receipt.generation);
    }
  }
  if (!admission.valid) refuse("Instant publication admission is unavailable.");
  refusedPosts.sort((left, right) => left.postId.localeCompare(right.postId));
  const catalog = {
    schemaVersion: 1,
    rendererSha,
    admissionRevision: admission.admissionRevision,
    contextDigest,
    generation,
    posts,
    ...(refusedPosts.length ? { refusedPosts } : {}),
  };
  await keepCatalog(context, { owners, catalog });
  if (background) return { kind: "background", catalog, backgroundBucket: admission.backgroundBucket };
  // A distinct reply kind keeps deployed clients that do not understand the
  // omitted owners from mistaking their retained routes for unowned Assets.
  return { kind: refusedPosts.length ? "partial-receipts" : "receipts", catalog };
}

async function readOwnedPostDecision({
  firestore,
  transaction,
  owner,
  pointer,
  capability,
  candidate,
  rendererSha,
  admission,
  contextDigest,
  readHome,
  readMedia,
  path,
  slug = undefined,
  catalog = false,
  known = undefined,
  canSkipUnverifiedSnapshot = false,
}) {
  const state = effectiveNoBuildPostState(owner.state, capability);
  const staticCandidate = candidate?.noBuildStatic?.postId === state.postId ? candidate : null;
  if (state.mode === "static" || staticCandidate) {
    if (candidate) {
      const contract = candidateNoBuildContract(candidate.noBuildPost);
      if (
        !candidateSupportsPost(contract, state.postId) ||
        contract.rendererSha !== rendererSha ||
        candidate.commitSha !== rendererSha ||
        candidate.generation !== pointer.candidateGeneration
      )
        refuse();
    }
    return require("./no-build-post-static-return").readStaticDecision({
      firestore,
      transaction,
      state,
      pointer,
      rendererSha,
      path,
      candidate: staticCandidate ?? candidate,
    });
  }
  let servingEnabled = state.servingEnabled;
  if (candidate) {
    const contract = candidateNoBuildContract(candidate.noBuildPost);
    if (!candidateSupportsPost(contract, state.postId) || contract.rendererSha !== rendererSha) refuse();
    servingEnabled = contract.enabled;
  } else if (rendererSha !== state.rendererSha) refuse();
  if (pointer.state === "idle" && pointer.activeCommitSha !== rendererSha) refuse();
  const facts =
    known?.facts ?? postDecisionFacts((await readDecisionRecord(firestore, transaction, state.postId)).data());
  const { published } = facts;
  // A withdrawn Post whose record was deleted answers 410 from its owner state alone (#686).
  const deletedWithdrawal = !state.visible && !facts.exists;
  const liveBlogCompatibility = require("./live-blog-compatibility");
  const rendererContract = candidate ? candidateNoBuildContract(candidate.noBuildPost) : capability;
  let liveBlogContract = rendererContract;
  if (liveBlogCompatibility.requiredLiveBlogContractVersion(published?.metadata?.liveBlog) > 1)
    liveBlogContract = {
      ...liveBlogContract,
      liveBlogContractVersion: await liveBlogCompatibility.readLiveBlogContractForRenderer({
        firestore,
        transaction,
        rendererSha,
      }),
    };
  if (!liveBlogCompatibility.candidateSupportsOwnedLiveBlog(state, published, liveBlogContract)) {
    refuse("The installed Post renderer does not support the published live blog.");
  }
  if (
    !deletedWithdrawal &&
    (published?.sourceVersion !== state.sourceVersion ||
      facts.visible !== state.visible ||
      published?.metadata?.slug !== state.slug ||
      (state.snapshotDigest && facts.snapshotDigest !== state.snapshotDigest) ||
      (state.datasetFiguresDigest && facts.datasetFiguresDigest !== state.datasetFiguresDigest))
  ) {
    if (canSkipUnverifiedSnapshot && state.ownedSlugs.includes(state.slug)) {
      return {
        kind: "unverified-snapshot",
        postId: state.postId,
        ownedSlugs: state.ownedSlugs,
        generation: state.generation,
      };
    }
    refuse();
  }
  const receipt = {
    schemaVersion: 1,
    postId: state.postId,
    operationId: state.operationId,
    rendererSha,
    sourceVersion: state.sourceVersion,
    slug: state.slug,
    ownedSlugs: state.ownedSlugs,
    visible: state.visible,
    admissionRevision: admission.admissionRevision,
    contextDigest,
    ...(state.snapshotDigest ? { snapshotDigest: state.snapshotDigest } : {}),
    ...(state.datasetFiguresDigest ? { datasetFiguresDigest: state.datasetFiguresDigest } : {}),
    // The Worker answers the other address of the slug with a 301 to this section.
    ...(spotlightRouteFor(rendererContract, published?.metadata) ? { spotlight: true } : {}),
    generation: Math.max(state.generation, candidate?.generation ?? 0),
  };
  if (!state.visible && (catalog || slug)) return { kind: "gone", receipt };
  // Current admission selects new operations. An accepted owner keeps serving
  // its exact published snapshot and can finish confirmation after a pause.
  if (!servingEnabled || !admission.valid) refuse();
  if (state.visible) {
    if (facts.error) throw facts.error;
    if (
      !facts.assetIds ||
      !(await supportsMediaAssetsInTransaction(transaction, firestore, facts.assetIds, {
        readMedia,
        deployment: pointer,
      }))
    )
      refuse();
  }
  // The search for a Post in Home reads every text of Home. Its result holds for the same Home and addresses.
  const homeKey = JSON.stringify([updateTimeOf(await readHome()), state.ownedSlugs]);
  if (!known?.updateTime || known.home !== homeKey) {
    assertRefreshableHome(
      await readHomePlacements(
        transaction,
        firestore,
        state.postId,
        state.ownedSlugs,
        published?.metadata,
        undefined,
        readHome,
      ),
    );
    if (known) known.home = homeKey;
  }
  if (catalog || ["/_publication.json", "/_content-status.json"].includes(path)) return { kind: "receipts", receipt };
  const { backgroundOutputForPath: outputForPath, isBackgroundAssetPath } = require("./post-background-outputs");
  if (outputForPath(path) || isBackgroundAssetPath(path))
    return { kind: "background", receipt, backgroundBucket: admission.backgroundBucket };
  if (!state.visible) return { kind: "gone", receipt };
  if (slug !== state.slug)
    return { kind: "alias", location: postRoutePath(state.slug, receipt.spotlight === true), receipt };
  return {
    kind: "post",
    receipt,
    published: await require("../published-post-reader").readPublishedPost({
      firestore,
      transaction,
      slug: state.slug,
      now: new Date(),
      maxBytes: postReaderMaxBytes(receipt),
      readMedia,
      deployment: pointer,
    }),
  };
}

async function assertNoBuildCandidateInTransaction({ firestore, transaction, candidate }) {
  const owners = await listNoBuildPostOwners({ firestore, transaction });
  const activeOwners = owners.filter((owner) => owner.state.operationId);
  const contract = candidateNoBuildContract(candidate.noBuildPost);
  if (!activeOwners.length) {
    if (candidate.noBuildStatic) refuse();
    return { owners, state: owners[0]?.state ?? null, contract };
  }
  const staticOwner = candidate.noBuildStatic
    ? activeOwners.find((owner) => owner.state.postId === candidate.noBuildStatic.postId)
    : null;
  if (candidate.noBuildStatic && !staticOwner) refuse();
  let staticReturn;
  // Every active owner must qualify before the candidate can take the public
  // pointer.
  // Overlap independent owner reads in this same transaction without issuing
  // an unbounded burst as the owner set grows. Settle each batch in owner
  // order so the first refusal is the same one a serial pass would raise.
  for (let offset = 0; offset < activeOwners.length; offset += 8) {
    const results = await Promise.allSettled(
      activeOwners
        .slice(offset, offset + 8)
        .map((owner) =>
          assertNoBuildOwnerPreservedInTransaction({ firestore, transaction, owner, candidate, contract, staticOwner }),
        ),
    );
    for (const result of results) {
      if (result.status === "rejected") throw result.reason;
      if (result.value) staticReturn = result.value;
    }
  }
  return { owners, state: staticOwner?.state ?? activeOwners[0].state, contract, staticOwner, staticReturn };
}

/** The candidate rule for one Post: settle uses it for every owner, and a publication taking effect while a
 * candidate holds the lease uses it for that Post. Returns the refusal text, or null. */
async function candidatePostRefusal({ firestore, transaction, candidate, contract, state, published }) {
  if (!candidateSupportsPost(contract, state.postId) || contract.rendererSha !== candidate.commitSha) {
    return "The public candidate does not preserve owned instant Post routes.";
  }
  if (isSpanishPostSlug(state.slug) && contract.spanishPostVersion !== 1)
    return "The public candidate does not preserve Spanish Post routes.";
  if (!require("./data-figure-compatibility").candidateSupportsOwnedDataFigures(state, published, contract)) {
    return "The public candidate does not preserve published data figures.";
  }
  if (!require("./election-results-compatibility").candidateSupportsOwnedElectionResults(state, published, contract)) {
    return "The public candidate does not preserve published election results.";
  }
  const liveBlogCompatibility = require("./live-blog-compatibility");
  const liveBlogContract =
    liveBlogCompatibility.requiredLiveBlogContractVersion(published?.metadata?.liveBlog) === 1
      ? contract
      : {
          ...contract,
          liveBlogContractVersion: await liveBlogCompatibility.readLiveBlogContractForRenderer({
            firestore,
            transaction,
            rendererSha: candidate.commitSha,
          }),
        };
  if (!liveBlogCompatibility.candidateSupportsOwnedLiveBlog(state, published, liveBlogContract)) {
    return "The public candidate does not preserve published live blogs.";
  }
  return null;
}

async function assertNoBuildOwnerPreservedInTransaction({
  firestore,
  transaction,
  owner,
  candidate,
  contract,
  staticOwner,
}) {
  const state = owner.state;
  const current = (await transaction.get(firestore.doc(`cmsPosts/${state.postId}`))).data();
  // A missing record passes the election and live blog rules, so this order refuses as before.
  const refusal = await candidatePostRefusal({
    firestore,
    transaction,
    candidate,
    contract,
    state,
    published: current?.published,
  });
  if (refusal) refuse(refusal);
  // A Post deleted outside Boardwalk leaves its owner behind. A withdrawn
  // owner keeps its routes at 410 from its own state (#686); a visible one
  // has nothing to serve without its record.
  if (current === undefined && owner !== staticOwner) {
    if (state.visible) refuse(`Instant Post ${state.postId} has no Post record. Restore the Post.`);
    if (state.mode !== "static") return;
  }
  if (owner === staticOwner) {
    return require("./no-build-post-static-return").assertStaticCandidateInTransaction({
      firestore,
      transaction,
      state,
      candidate,
    });
  }
  if (state.mode === "static") refuse("A static Post candidate must refresh its retained route proof.");
  if (
    publiclyVisible(current) &&
    (!supportedSnapshot(current) || !(await supportsPostMediaInTransaction(transaction, firestore, current)))
  )
    refuse();
  if (
    current?.published?.sourceVersion !== state.sourceVersion ||
    publiclyVisible(current) !== state.visible ||
    current?.published?.metadata?.slug !== state.slug ||
    (state.snapshotDigest && canonicalDigest(current?.published) !== state.snapshotDigest) ||
    (state.datasetFiguresDigest && canonicalDigest(current?.published?.datasetFigures) !== state.datasetFiguresDigest)
  )
    refuse();
  assertRefreshableHome(
    await readHomePlacements(transaction, firestore, state.postId, state.ownedSlugs, current?.published?.metadata),
  );
}

function writeNoBuildCandidateActivation(
  transaction,
  firestore,
  { owners, state, contract, staticOwner, staticReturn },
  candidate,
) {
  if (!contract) return;
  const capability = {
    schemaVersion: contract.schemaVersion,
    rendererSha: candidate.commitSha,
    servingEnabled: contract.enabled,
    generation: candidate.generation,
    ...([1, 2].includes(contract.dataFigureVersion) ? { dataFigureVersion: contract.dataFigureVersion } : {}),
    ...([1, 2, 3].includes(contract.electionResultsVersion)
      ? { electionResultsVersion: contract.electionResultsVersion }
      : {}),
    ...(contract.liveBlogVersion === 1 ? { liveBlogVersion: 1 } : {}),
    ...(contract.spanishPostVersion === 1 ? { spanishPostVersion: 1 } : {}),
    ...(contract.spotlightRouteVersion === 1 ? { spotlightRouteVersion: 1 } : {}),
    ...(contract.schemaVersion === 1 ? { postId: contract.postId } : {}),
  };
  transaction.set(firestore.doc(CAPABILITY_PATH), capability);
  if (staticReturn) {
    const owner = staticOwner ?? { ref: noBuildPostStateRef(firestore), state };
    transaction.set(owner.ref, {
      ...owner.state,
      everListed: true,
      mode: "static",
      servingEnabled: false,
      rendererSha: candidate.commitSha,
      generation: candidate.generation,
      ownedSlugs: staticReturn.proof.ownedSlugs,
      staticProof: { ...staticReturn.proof, contextDigest: staticReturn.nextContextDigest },
    });
    // This activation already proved the static bytes; the dynamic proof owner
    // will no longer retry this route or supply its editor projection.
    transaction.update(firestore.doc(`cmsPosts/${owner.state.postId}`), { publicPostProof: FieldValue.delete() });
    return;
  }
  // Retained schema-1 candidates can initialize only their exact legacy owner.
  // Family candidates need no Post row before the first admitted transaction.
  if (contract.schemaVersion === 1 && !state && !owners?.length) {
    transaction.set(noBuildPostStateRef(firestore), {
      schemaVersion: 1,
      postId: contract.postId,
      rendererSha: candidate.commitSha,
      servingEnabled: contract.enabled,
      generation: 0,
      operationId: null,
      sourceVersion: null,
      slug: null,
      visible: false,
      ownedSlugs: [],
    });
  }
}

async function assertNoBuildScheduleInTransaction({
  firestore,
  transaction,
  collection,
  documentId,
  nextDocument,
  firing = false,
}) {
  if (collection !== "cmsPosts" && !(collection === "cmsPages" && documentId === "home")) return;
  if (collection === "cmsPages") {
    for (const { state } of await listNoBuildPostOwners({ firestore, transaction })) {
      await assertHomePilotExclusion(transaction, firestore, state, nextDocument?.published);
    }
    return;
  }
  const { state } = await readNoBuildPostOwner({ firestore, transaction, postId: documentId });
  if (state?.mode === "static" && state.postId === documentId) {
    if (firing) {
      const pointer = assertPublicDeploymentPointer(
        (await transaction.get(firestore.doc("system/publicDeployment"))).data(),
      );
      if (pointer.state !== "idle") {
        // A lease is transient. Retain the due request for the next tick.
        throw Object.assign(new Error("A public code release is in progress. Scheduled publication will retry."), {
          status: 503,
          scheduleDeferred: true,
        });
      }
    }
    return;
  }
  const config = await readNoBuildFamilyAdmission({ firestore, transaction });
  if (!state?.operationId && !selectsNoBuildPost(config, documentId)) return;
  if (nextDocument?.published?.metadata?.type !== "post") {
    if (state?.operationId) refuse("A saved Post snapshot is required for instant scheduling.");
    return;
  }
  if (!config.valid || !config.enabled) {
    if (state?.operationId)
      refuse("Build-free scheduling is unavailable. Keep this draft and try again when publication is ready.");
    return;
  }
  // Prepare only. Scheduling must pass the same admission and dependency checks
  // as immediate publication, without writing a public operation before it is due.
  const prepared = await prepareNoBuildPostPublication({
    firestore,
    transaction,
    collection,
    documentId,
    nextDocument: {
      ...nextDocument,
      version: nextDocument.published.sourceVersion,
      status: "published",
      publiclyVisible: true,
    },
    config,
    queueRef: firestore.collection("cmsPublishQueue").doc(),
    actor: { uid: "system:scheduler" },
    validationOnly: true,
  });
  return prepared?.transport;
}
module.exports = {
  assertNoBuildScheduleInTransaction,
  STATE_PATH,
  TRANSPORT,
  noBuildPostStateRef,
  validateState,
  supportedSnapshot,
  unsupportedSnapshotReason,
  prepareBackground,
  prepareNoBuildPostPublication,
  RESPONSE_SIZE_REASON,
  postReaderMaxBytes,
  widestPostReceipt,
  readNoBuildPostDecision,
  readNoBuildPostDecisionInTransaction,
  candidateNoBuildContract,
  assertNoBuildCandidateInTransaction,
  writeNoBuildCandidateActivation,
  digest,
  readNoBuildPostStateInTransaction: require("./no-build-post-ownership").readNoBuildPostStateInTransaction,
  listNoBuildPostStatesInTransaction: require("./no-build-post-ownership").listNoBuildPostStatesInTransaction,
};
