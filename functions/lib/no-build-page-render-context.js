"use strict";
const { operatorRefusal } = require("./operator-refusal");
const { readHomePostCandidates, selectHomePosts } = require("./home-post-selection");

const { readNoBuildPageProjectionInTransaction } = require("./no-build-page-source");
const { validateNoBuildPageSnapshot, noBuildPageOwnerPath } = require("./no-build-page-contract");
const { publicContextRevisionRead, publicContextDigest, PUBLIC_CONTEXT_PATH } = require("./public-context-revision");
const { pagePublicationTarget } = require("./no-build-page-target");
const {
  assertMediaPublicationReady,
  assertPublicDeploymentPointer,
  PublicDeploymentFenceError,
} = require("./public-deployment-pointer");
const {
  readPublishedHomePostCards,
  readPublishedChrome,
  publicAuthorSnapshot,
  publicRichText,
} = require("../published-post-reader");
const { PROGRAM_METADATA_FIELDS, EVENT_METADATA_FIELDS } = require("./publish-snapshot");
const {
  joinedAssetIds,
  shapeJoinedRecord,
  readLibraryHistory,
  pairedAssetPaths,
  projectPairedAsset,
} = require("./joined-records");
const { mediaReplacementRef, mediaReplacementRuns } = require("./media-replacement");
const { selectedAssets, PublicContentProjectionError } = require("./public-content-projection");
const { PublishedMediaSafetyError } = require("./published-media-safety");
const { publiclyVisible } = require("./public-video-references");
const { parsePublishInstant } = require("./publish-instant");
const { noteRecordClock, refusePageReuse } = require("./public-page-reuse");
const { allInOrder } = require("./transaction-documents");
const { timeStage } = require("./public-read-timing");

function refuse(message) {
  throw operatorRefusal(Object.assign(new Error(`Build-free Page context: ${message}`), { status: 409 }));
}
const pick = (value, fields) =>
  Object.fromEntries(
    fields.filter((field) => value?.[field] !== undefined).map((field) => [field, structuredClone(value[field])]),
  );
function publicJoinedRecord(record) {
  if (!record.published) return record;
  const metadata = pick(
    record.published.metadata,
    record.published.metadata.type === "program" ? PROGRAM_METADATA_FIELDS : EVENT_METADATA_FIELDS,
  );
  if (metadata.description && typeof metadata.description === "object")
    metadata.description = publicRichText(metadata.description);
  return {
    ...record,
    published: {
      sourceVersion: record.published.sourceVersion,
      publishedAt: record.published.publishedAt,
      metadata,
      blocks: [],
    },
  };
}

async function assertUnconfirmedJoinedRecord({ firestore, transaction, row, rendererSha }) {
  const document = row.data(),
    metadata = document.published.metadata;
  const family = metadata.type === "program" ? "programs" : "events";
  const decision = await require("./public-context-background-reader").readPublicContextBackgroundInTransaction({
    firestore,
    transaction,
    path: `/${family}/${metadata.slug}/`,
    rendererSha,
  });
  const owner = decision?.record;
  if (!owner?.visible || owner.documentId !== row.id || owner.sourceVersion !== document.published.sourceVersion) {
    refuse("unconfirmed joined record has no matching public owner");
  }
  const original = (await transaction.get(firestore.doc(`cmsPublishQueue/${owner.operationId}`))).data()
    ?.recordPublication;
  if (
    original?.contextRevision !== owner.contextRevision ||
    original.originalOperationId !== owner.operationId ||
    original.operationId !== owner.operationId
  ) {
    refuse("unconfirmed joined record operation changed");
  }
  const accepted = await require("./no-build-record-publication").readRecordPublication({
    firestore,
    transaction,
    operationId: owner.operationId,
    document,
  });
  if (!accepted) refuse("unconfirmed joined record publication is unavailable");
}

/** Both acceptance and serving use the caller's authority transaction. This
 * helper never writes, chooses a provider, or returns a working field. */
async function assertNoBuildPageContextInTransaction({
  firestore,
  transaction,
  pageId,
  nextDocument,
  rendererSha,
  now = new Date(),
  target,
  scheduleCapture,
  readProviderInput,
  strictPublicReleaseInputs = false,
  legacyStaffServing = false,
  shownPostsOnly = false,
  release = null,
}) {
  target = pagePublicationTarget({ firestore, target });
  noBuildPageOwnerPath(pageId);
  if (["schedule", "live"].includes(pageId) && !scheduleCapture)
    refuse("Schedule and Live require qualified sealed schedule authority.");
  if (!/^[a-f0-9]{40}$/.test(rendererSha ?? "")) refuse("renderer identity is invalid");
  const [pointerSnapshot, contextSnapshot, documentSnapshot] = await Promise.all([
    release?.deployment ?? transaction.get(firestore.doc("system/publicDeployment")),
    transaction.get(firestore.doc(PUBLIC_CONTEXT_PATH)),
    nextDocument === undefined || nextDocument === null ? transaction.get(firestore.doc(`cmsPages/${pageId}`)) : null,
  ]);
  const contextState = contextSnapshot.data();
  const contextRevision = publicContextRevisionRead(transaction, contextSnapshot);
  const pointer = assertPublicDeploymentPointer(pointerSnapshot.data());
  if (!release && pointer?.activeCommitSha !== rendererSha) refuse("code release is in progress");
  const contextDigest = publicContextDigest(contextRevision);
  const changedAt = ["home", "data-hub"].includes(pageId) ? (contextState.changedAt?.toMillis?.() ?? null) : null;
  const document = nextDocument ?? documentSnapshot.data();
  const plan = validateNoBuildPageSnapshot({ pageId, snapshot: document?.published });
  if (
    !Number.isSafeInteger(document.version) ||
    document.published.sourceVersion > document.version ||
    (Number.isSafeInteger(document.publicSourceVersion) &&
      document.published.sourceVersion < document.publicSourceVersion)
  ) {
    refuse("published source version is inconsistent");
  }
  const result = await readNoBuildPageProjectionInTransaction({ firestore, transaction, pageId, now, document });
  if (result.state !== "live") refuse("Page is not public");

  const dependencies = await readPageRenderDependenciesInTransaction({
    firestore,
    transaction,
    pageId,
    recordIds: plan.recordIds,
    page: result.page,
    pointer,
    rendererSha,
    now,
    target,
    scheduleCapture,
    readProviderInput,
    strictPublicReleaseInputs,
    legacyStaffServing: legacyStaffServing && !strictPublicReleaseInputs,
    shownPostsOnly,
  });
  const context = {
    kind: "published-page",
    page: {
      ...result.page,
      ...(document.published.metadata.previousSlugs === undefined ? {} : { previousSlugs: plan.previousSlugs }),
    },
    ...dependencies,
    sourceSeal: {
      rendererSha,
      contextRevision,
      contextDigest,
      ...(dependencies.schedule ? { codeGeneration: release?.generation ?? pointer.activeGeneration } : {}),
      ...(Number.isFinite(changedAt) && changedAt > 0 ? { cutoffAt: new Date(changedAt).toISOString() } : {}),
    },
  };
  if (!require("./content-link").contentLinkReadFits(context, 8 * 1024 * 1024)) refuse("input is too large");
  return context;
}

/** The library records that a Page places in its blocks, with their media. */
async function readJoinedRecordsInTransaction({ firestore, transaction, recordIds, pointer, rendererSha }) {
  const rows = recordIds.length
    ? await transaction.getAll(...recordIds.map((id) => firestore.doc(`cmsPosts/${id}`)))
    : [];
  const libraryIds = rows
    .filter((row) => row.exists && ["sponsor", "newsletter"].includes(row.data()?.type))
    .map((row) => row.id);
  const history = await readLibraryHistory(firestore, transaction, libraryIds);
  for (const row of rows) {
    if (row.data()?.publicSourceVersion === null && shapeJoinedRecord(row.id, row.data())?.published) {
      await assertUnconfirmedJoinedRecord({ firestore, transaction, row, rendererSha });
    }
  }
  const joinedRecords = rows.flatMap((row) => {
    const record = row.exists && shapeJoinedRecord(row.id, row.data(), history.get(row.id) ?? []);
    if (
      record?.published &&
      (!Number.isSafeInteger(record.published.sourceVersion) ||
        record.published.sourceVersion < 1 ||
        (row.data().version !== undefined &&
          (!Number.isSafeInteger(row.data().version) || record.published.sourceVersion > row.data().version)) ||
        (row.data().publicSourceVersion !== undefined &&
          row.data().publicSourceVersion !== null &&
          (!Number.isSafeInteger(row.data().publicSourceVersion) ||
            record.published.sourceVersion < row.data().publicSourceVersion)))
    ) {
      refuse("joined source version is inconsistent");
    }
    return record ? [publicJoinedRecord(record)] : [];
  });
  const ids = joinedAssetIds(joinedRecords);
  const [media, locks] = ids.length
    ? await Promise.all([
        transaction.getAll(...pairedAssetPaths(ids).map((path) => firestore.doc(path))),
        transaction.getAll(...ids.map((id) => mediaReplacementRef(firestore, id))),
      ])
    : [[], []];
  if (locks.some((row) => mediaReplacementRuns(row))) refuse("joined media replacement is pending");
  const uploadedMediaReady = media.some((row, index) => index % 2 === 0 && row.data()?.source === "upload");
  if (uploadedMediaReady) assertMediaPublicationReady(pointer);
  const assets = new Map(
    ids.map((id, index) => [
      id,
      projectPairedAsset({
        assetId: id,
        privateSnapshot: media[index * 2],
        publicSnapshot: media[index * 2 + 1],
        uploadedMediaReady,
      }),
    ]),
  );
  const safeAssets = selectedAssets({ assetIds: ids }, assets);
  return { ids, joinedRecords, safeAssets };
}

/** The Pages that Home pins. Resolve only the saved Page pins through the existing published Page
 * projector. A missing or withdrawn Page contributes no card. */
async function readHomeHeroPagesInTransaction({ firestore, transaction, page, now }) {
  const pins = require("./home-hero").parseHomeHero(page?.homeHero)?.pins ?? [];
  const pages = await allInOrder(
    pins
      .filter((pin) => pin.source === "cms_pages" && !(pin.endsAt && Date.parse(pin.endsAt) <= now.getTime()))
      .map(async (pin) => {
        const row = await transaction.get(firestore.doc(`cmsPages/${pin.sourceId}`));
        if (!row.exists || row.data()?.deleted === true || !publiclyVisible(row.data())) return [];
        try {
          const result = await readNoBuildPageProjectionInTransaction({
            firestore,
            transaction,
            pageId: pin.sourceId,
            now,
            document: row.data(),
          });
          return result.state === "live" ? [result.page] : [];
        } catch (error) {
          // A pin is optional. Unavailable Page snapshots or media must not
          // block Home; transaction and release-authority failures still do.
          if (!(
            error instanceof PublicContentProjectionError ||
            error instanceof PublishedMediaSafetyError ||
            error instanceof PublicDeploymentFenceError
          ))
            throw error;
          return [];
        }
      }),
  );
  return pages.flat();
}

async function readHomePostsInTransaction({ firestore, transaction, page, now, shownOnly }) {
  // The candidate rows are the same for every Home request in one public context revision;
  // the visibility clock below still runs with this request's time.
  const candidates = await timeStage("homePosts", () => readHomePostCandidates({ firestore, transaction, page }));
  const visible = candidates.filter(({ document }) => {
    noteRecordClock(transaction, document);
    // Match the full build's immutable-snapshot admission clock, including
    // legacy published rows and later working edits to a live snapshot.
    const instant = parsePublishInstant(
      document.status === "published" ? document.publishAt : document.published?.publishedAt,
    );
    return publiclyVisible(document) && instant !== null && instant <= now.getTime();
  });
  const ordered = selectHomePosts({ page, rows: visible, shownOnly }).sort((a, b) => a.id.localeCompare(b.id));
  const cards = await timeStage("homeCards", () =>
    readPublishedHomePostCards({
      firestore,
      transaction,
      now,
      slugs: ordered.map((row) => row.document.published.metadata.slug),
    }),
  );
  for (const [index, card] of cards.entries()) {
    if (card.kind !== "published-post-card" || card.document.id !== ordered[index].id)
      refuse("Home Post ownership is ambiguous");
  }
  return cards;
}

/** Shared shell, profiles and card dependencies also belong to committed frames.
 * A frame has no editorial snapshot or editorial source version. */
async function readPageRenderDependenciesInTransaction({
  firestore,
  transaction,
  pageId,
  recordIds = [],
  page = null,
  pointer,
  rendererSha,
  now,
  target,
  scheduleCapture,
  readProviderInput,
  strictPublicReleaseInputs = false,
  legacyStaffServing = false,
  shownPostsOnly = false,
}) {
  // All reads of one transaction see the same moment of the database, so the parts of a Page that do
  // not need each other are read at the same time and still belong to one publication.
  const home = pageId === "home";
  const [{ ids, joinedRecords, safeAssets }, chrome, homeNewsletters, homeHeroPages, posts] = await allInOrder([
    timeStage("joined", () =>
      readJoinedRecordsInTransaction({ firestore, transaction, recordIds, pointer, rendererSha }),
    ),
    timeStage("chrome", () => readPublishedChrome(firestore, transaction, now)),
    home
      ? timeStage("newsletters", () =>
          require("./home-newsletter-context").readHomeNewslettersInTransaction({
            firestore,
            transaction,
            pointer,
            now,
            recordIds: (page?.blocks ?? []).flatMap((block) =>
              block.type === "newsletter_signup" && block.section === "home-newsletter" ? block.data.newsletterIds : [],
            ),
          }),
        )
      : undefined,
    home ? readHomeHeroPagesInTransaction({ firestore, transaction, page, now }) : [],
    home ? readHomePostsInTransaction({ firestore, transaction, page, now, shownOnly: shownPostsOnly }) : [],
  ]);
  const navigationPages = [
    ...chrome.navigationPages.filter((page) => page.pageId !== pageId),
    ...(page ? [{ pageId, path: page.path }] : []),
  ].sort((a, b) => a.pageId.localeCompare(b.pageId));
  if (new Set(navigationPages.map((page) => page.path)).size !== navigationPages.length)
    refuse("two Pages own the same URL");
  const settings = [...chrome.settings];
  const authors = [];
  if (homeNewsletters?.status === "error" || ["staff", "data-hub"].includes(pageId)) refusePageReuse(transaction);
  if (pageId === "staff") {
    const rows = await transaction.get(firestore.collection("cmsAuthorProfilesPublic").limit(1001));
    if (rows.size > 1000) refuse("Staff author dependencies exceed the current bound");
    authors.push(
      ...rows.docs.sort((a, b) => a.id.localeCompare(b.id)).map((row) => publicAuthorSnapshot(row, { strict: true })),
    );
    // Paired promotion contains the roster and author bodies in one view.
    // Legacy background authors promote independently of this live roster.
    if (legacyStaffServing && !strictPublicReleaseInputs && authors.length) {
      const serving = await require("./staff-author-serving").readServingStaffAuthorPaths({
        firestore,
        transaction,
        rendererSha,
        now,
        path: `/authors/${authors[0].slug}/`,
      });
      if (serving) for (const author of authors) author.profilePageReady = serving.has(`/authors/${author.slug}/`);
    }
  }
  const dataHubSources =
    pageId === "data-hub"
      ? await require("./data-hub-reporting-context").readReportingContext({
          firestore,
          transaction,
          now,
          page,
          readProviderInput,
          strictPublicReleaseInputs,
        })
      : undefined;
  const schedule = ["schedule", "live"].includes(pageId)
    ? await require("./no-build-page-schedule-reader").readPageScheduleInputsInTransaction({
        firestore,
        transaction,
        rendererSha,
        target,
        scheduleCapture,
      })
    : undefined;
  return {
    assets: ids.map((id) => ({ id, ...safeAssets[id] })),
    joinedRecords,
    settings,
    ...(chrome.contentLinks ? { contentLinks: chrome.contentLinks } : {}),
    ...(chrome.coverageLabels ? { coverageLabels: chrome.coverageLabels } : {}),
    navigationPages,
    posts,
    authors,
    ...(homeHeroPages.length ? { homeHeroPages } : {}),
    ...(dataHubSources ? { dataHubSources } : {}),
    ...(homeNewsletters ? { homeNewsletters } : {}),
    ...(schedule ? { schedule } : {}),
  };
}

module.exports = { assertNoBuildPageContextInTransaction, readPageRenderDependenciesInTransaction };
