"use strict";
const { runReadOnlyTransaction } = require("./lib/read-only-transaction");
const { errorLogFields } = require("./lib/error-log-fields");
const { isPostLeadMedia, readPostLeadMedia, leadMediaAssetIds } = require("./lib/post-lead-media");

const logger = require("firebase-functions/logger");
const { parsePublishInstant } = require("./lib/publish-instant");
const { isSpanishPostSlug } = require("./lib/post-slug-contract");
const {
  isLinkedSpanishPost,
  alternatePostId,
  visibleAlternatePath,
  visibleEditionPath,
} = require("./lib/spanish-edition");
const { relatedPostIds } = require("./lib/related-posts");
const { parseBlocks } = require("./lib/content-blocks");
const { PUBLIC_VIDEO_FIELDS } = require("./lib/video-block");
const { homeHeroPostIsVideo } = require("./lib/home-hero");
const { visibleLayoutBlocks } = require("./lib/content-layout");
const { validateKnownMetadata } = require("./lib/content-metadata");
const { POST_METADATA_FIELDS } = require("./lib/publish-snapshot");
const { collectPublishedMediaUsage } = require("./lib/media-usage");
const { assertPublishedAssetProjection } = require("./lib/published-media-safety");
const { assertPublishedMediaReadiness } = require("./lib/public-deployment");
const chrome = require("./lib/published-chrome-projection");
const { readForPublicRevision } = require("./lib/public-revision-cache");
const { allInOrder } = require("./lib/transaction-documents");
const { readPublicContextRevisionInTransaction, publicContextDigest } = require("./lib/public-context-revision");
const { noteRecordClock } = require("./lib/public-page-reuse");
const { readFieldsInTransaction } = require("./lib/transaction-field-read");
const { selectedBlock, selectedAssets } = require("./lib/public-content-projection");
const {
  instantBlockAllowed,
  joinedRecordIds,
  shapeJoinedRecord,
  joinedAssetIds,
  readLibraryHistory,
  pairedAssetPaths,
  projectPairedAsset,
} = require("./lib/joined-records");
const { registeredAuthorIds } = require("./lib/story-credits");
const { selectPublishedStoryCredits } = require("./lib/published-story-credits");
const { publiclyVisible } = require("./lib/public-video-references");
const {
  isAuthorId,
  isValidAuthorSlug,
  isPostReference,
  SOCIAL_PLATFORMS,
  normalizeSocialLink,
  AUTHOR_NAME_MAX,
  AUTHOR_JOB_TITLE_MAX,
  AUTHOR_BIO_MAX,
  AUTHOR_HIDDEN_POSTS_MAX,
} = require("./lib/author-profile-contract");

const PRIVATE_METADATA = new Set(["firstPublishedBy", "meaningfulUpdatedBy", "credits", "seo", "social"]);
function readerFailure(code) {
  return Object.assign(new Error("Published content is unavailable"), { readerCode: code });
}
// Acceptance reads with this same reader, so it can name this cause to staff before publication.
function responseTooLarge() {
  return Object.assign(readerFailure("reader_invalid_snapshot"), { tooLarge: true });
}

function pick(value, fields) {
  return Object.fromEntries(
    fields.filter((field) => value?.[field] !== undefined).map((field) => [field, structuredClone(value[field])]),
  );
}

function boundedAuthorText(value, max) {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text.length > 0 && text.length <= max ? text : undefined;
}

function reporterBio(value) {
  if (typeof value !== "string") return undefined;
  const text = value.trim().replace(/\s+/g, " ");
  let sentence = text;
  for (const match of text.matchAll(/[.!?](?:[”’"')\]]*)(?=\s|$)/gu)) {
    const token = text.slice(0, match.index + 1).match(/([\p{L}.]+)$/u)?.[1] ?? "";
    if (match[0].startsWith(".") && /^(?:(?:\p{L}\.)+|(?:Dr|Mr|Mrs|Ms|Jr|Sr|St|Gov|Sen|Rep|Lt|No)\.)$/iu.test(token))
      continue;
    sentence = text.slice(0, match.index + match[0].length);
    break;
  }
  const characters = Array.from(sentence);
  return characters.length <= 140 ? sentence || undefined : `${characters.slice(0, 139).join("").trimEnd()}…`;
}

function publicAuthorPhoto(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const photo = {};
  for (const field of ["url", "mimeType"]) if (typeof value[field] === "string") photo[field] = value[field];
  for (const field of ["width", "height", "focalX", "focalY"]) {
    if (typeof value[field] === "number" && Number.isFinite(value[field])) photo[field] = value[field];
  }
  const credit = boundedAuthorText(value.credit, 300);
  if (credit !== undefined) photo.credit = credit;
  if (Array.isArray(value.thumbnails))
    photo.thumbnails = value.thumbnails.flatMap((thumbnail) => {
      if (
        !thumbnail ||
        typeof thumbnail.url !== "string" ||
        !Number.isSafeInteger(thumbnail.width) ||
        thumbnail.width < 1 ||
        !Number.isSafeInteger(thumbnail.height) ||
        thumbnail.height < 1
      )
        return [];
      return [{ url: thumbnail.url, width: thumbnail.width, height: thumbnail.height }];
    });
  return photo;
}

function publicAuthorSnapshot(snapshot, { strict = false } = {}) {
  const value = snapshot.data();
  if (typeof value.authorId === "string" && value.authorId !== snapshot.id)
    throw readerFailure("reader_invalid_snapshot");
  const author = { id: snapshot.id, photo: publicAuthorPhoto(value.photo), links: {} };
  if (typeof value.authorId === "string") author.authorId = value.authorId;
  if (isValidAuthorSlug(value.slug)) author.slug = value.slug;
  for (const [field, max] of [
    ["displayName", AUTHOR_NAME_MAX],
    ["jobTitle", AUTHOR_JOB_TITLE_MAX],
    ["bio", AUTHOR_BIO_MAX],
  ]) {
    const text = boundedAuthorText(value[field], max);
    if (text !== undefined) author[field] = text;
  }
  if (Number.isSafeInteger(value.snapshotVersion)) author.snapshotVersion = value.snapshotVersion;
  if (
    strict &&
    (!isAuthorId(snapshot.id) ||
      !isValidAuthorSlug(author.slug) ||
      typeof author.displayName !== "string" ||
      !author.displayName.trim() ||
      !Number.isSafeInteger(author.snapshotVersion) ||
      author.snapshotVersion < 1)
  )
    throw readerFailure("reader_invalid_snapshot");
  author.previousSlugs = [
    ...new Set((Array.isArray(value.previousSlugs) ? value.previousSlugs : []).filter(isValidAuthorSlug)),
  ];
  if (isPostReference(value.pinnedPostId)) author.pinnedPostId = value.pinnedPostId;
  author.hiddenPostIds = [
    ...new Set(
      (Array.isArray(value.hiddenPostIds) ? value.hiddenPostIds : []).filter(
        (id) => isPostReference(id) && id !== author.pinnedPostId,
      ),
    ),
  ].slice(0, AUTHOR_HIDDEN_POSTS_MAX);
  for (const platform of SOCIAL_PLATFORMS) {
    const link = normalizeSocialLink(platform, value.links?.[platform]);
    if (link.ok && link.value) author.links[platform] = { handle: link.value.handle, url: link.value.url };
  }
  return author;
}

async function readPublishedAuthors(firestore, tx, metadata) {
  const credits = [
    ...(metadata.credits ?? []),
    ...(metadata.liveBlog?.updates ?? []).flatMap((entry) => [
      ...entry.credits,
      ...(entry.withdrawal === undefined ? (entry.followUps ?? []) : []).flatMap((reply) => reply.credits),
    ]),
  ];
  // Match the background dependency cap. Other credits retain their frozen name
  // and initials; missing public profiles never prevent the reporting from rendering.
  const ids = registeredAuthorIds(credits).slice(0, 100);
  const snapshots = ids.length
    ? await tx.getAll(...ids.map((id) => firestore.doc(`cmsAuthorProfilesPublic/${id}`)))
    : [];
  const bylineIds = new Set(registeredAuthorIds(metadata.credits ?? []));
  return projectPublishedAuthors(ids, snapshots).map((author) => {
    if (bylineIds.has(author.id)) return author;
    const reporter = pick(author, [
      "id",
      "authorId",
      "slug",
      "previousSlugs",
      "displayName",
      "jobTitle",
      "photo",
      "snapshotVersion",
    ]);
    const bio = reporterBio(author.bio);
    if (bio !== undefined) reporter.bio = bio;
    return reporter;
  });
}

function projectPublishedAuthors(ids, snapshots) {
  if (
    new Set(snapshots.map((snapshot) => snapshot.id)).size !== snapshots.length ||
    snapshots.some((snapshot) => !isAuthorId(snapshot.id) || !ids.includes(snapshot.id))
  )
    throw readerFailure("reader_invalid_snapshot");
  return snapshots.filter((snapshot) => snapshot.exists).map((snapshot) => publicAuthorSnapshot(snapshot));
}

const { publicRichText, publicLiveBlogData } = require("./lib/live-blog");

function publicSnapshot(snapshot, cardsOnly = false) {
  if (!cardsOnly) require("./lib/dataset-dependencies").validateFrozenDatasetFigures(snapshot);
  const readable = { ...snapshot.metadata };
  if (readable.leadMedia !== undefined && readable.leadMedia !== null && !isPostLeadMedia(readable.leadMedia))
    readable.leadMedia = null;
  if (validateKnownMetadata(readable)) throw readerFailure("reader_invalid_snapshot");
  const metadata = pick(
    readable,
    POST_METADATA_FIELDS.filter((field) => !PRIVATE_METADATA.has(field)),
  );
  if (readable.archivePublishedAt !== undefined) {
    if (readable.spotlightArchive !== true || parsePublishInstant(readable.archivePublishedAt) === null) {
      throw readerFailure("reader_invalid_snapshot");
    }
    metadata.archivePublishedAt = readable.archivePublishedAt;
  }
  if (metadata.coverageLabelId === undefined && snapshot.metadata.liveBlog?.branding === "nj-decides-2026")
    metadata.coverageLabelId = "nj-decides-2026";
  delete metadata.liveBlog;
  if (!cardsOnly && snapshot.metadata.liveBlog !== undefined) {
    try {
      metadata.liveBlog = publicLiveBlogData(snapshot.metadata.liveBlog, snapshot.publishedAt);
    } catch {
      throw readerFailure("reader_invalid_snapshot");
    }
  }
  metadata.spotlightNews = snapshot.metadata.spotlightNews === true;
  if (snapshot.metadata.credits !== undefined) {
    try {
      metadata.credits = selectPublishedStoryCredits(snapshot.metadata.credits);
    } catch {
      throw readerFailure("reader_invalid_snapshot");
    }
  }
  if (snapshot.metadata.seo !== undefined)
    metadata.seo = pick(snapshot.metadata.seo, ["title", "description", "noindex"]);
  if (snapshot.metadata.social !== undefined)
    metadata.social = pick(snapshot.metadata.social, ["title", "description", "imageAssetId"]);
  const parsed = parseBlocks(cardsOnly ? [] : snapshot.blocks, { complete: true });
  if (!parsed.ok) throw readerFailure("reader_invalid_snapshot");
  const blocks = visibleLayoutBlocks(parsed.blocks).map((block) => {
    if (!instantBlockAllowed(block.type)) throw readerFailure("reader_unsupported_dependency");
    const selected = selectedBlock(block);
    if (block.type === "prose") selected.data.content = publicRichText(block.data.content);
    if (block.type === "video" && block.data.public !== undefined) {
      selected.data.public = pick(block.data.public, PUBLIC_VIDEO_FIELDS);
    }
    return selected;
  });
  return {
    sourceVersion: snapshot.sourceVersion,
    publishedAt: snapshot.publishedAt,
    metadata,
    blocks,
    ...(!cardsOnly && snapshot.datasetFigures ? { datasetFigures: structuredClone(snapshot.datasetFigures) } : {}),
  };
}

// Settings, chrome pages and content links are the same for every public page, so they are
// read once per public context revision (public-revision-cache.js). Branding media and the
// deployment documents stay live reads, in the same order as before on a first read.
async function readPublishedChromeMedia(firestore, tx, records) {
  const ids = chrome.publishedChromeAssetIds(chrome.publishedChromeSettings(records));
  if (!ids.length) return;
  const paths = pairedAssetPaths(ids),
    media = await tx.getAll(...paths.map((path) => firestore.doc(path)));
  media.forEach((row, index) => {
    if (row.exists) records.set(paths[index], row.data());
  });
  if (media.some((row, index) => index % 2 === 0 && row.data()?.source === "upload")) {
    const deployment = await tx.get(firestore.doc("system/publicDeployment"));
    if (deployment.exists) records.set("system/publicDeployment", deployment.data());
  }
}

// Related links name Posts by id. Only a Post that is live in this read keeps its
// link, so a withdrawal or unpublish removes it from the next render (#364).
async function readRelatedLinks(firestore, tx, ownerId, metadata, now, contractFor) {
  const ids = relatedPostIds(metadata.relatedPostIds).filter((id) => id !== ownerId);
  if (!ids.length) return [];
  const posts = (await tx.getAll(...ids.map((id) => firestore.doc(`cmsPosts/${id}`)))).map((row) => row.data());
  const related = await require("./lib/spotlight-archive").withArchiveStories(firestore, tx, ids, posts);
  const contract = await contractFor(related.map((document) => document?.published?.metadata));
  // An archive story and the Post that took it over are one story for readers.
  const slugs = new Set([metadata.slug]);
  return related.flatMap((document, index) => {
    const path = visibleEditionPath(document, ids[index], now, contract);
    const { title, slug } = document?.published?.metadata ?? {};
    if (!path || slugs.has(slug) || typeof title !== "string" || !title.trim()) return [];
    slugs.add(slug);
    return [{ title: title.trim(), path }];
  });
}

function postRouteContracts(firestore, transaction) {
  return require("./lib/no-build-post-ownership").postRouteContracts({ firestore, transaction });
}

async function readPublishedChrome(firestore, tx, now, options = {}) {
  const records = new Map();
  let brandMediaRead = false;
  const shared = await readForPublicRevision(tx, "chrome", async () => {
    const own = new Map();
    const linkRows = ["cmsPages", "cmsPosts"].map((collection) =>
      tx.get(
        require("./lib/content-link-directory")
          .publicContentLinksQuery(firestore, collection)
          .select(
            "type",
            "status",
            "deleted",
            "publiclyVisible",
            "publishAt",
            "published.sourceVersion",
            "published.publishedAt",
            "published.metadata.type",
            "published.metadata.slug",
            "published.metadata.spotlightNews",
            "published.metadata.spotlightArchive",
            "published.metadata.previousSlugs",
            "published.metadata.contentLinkMode",
            "published.metadata.contentLinkUrl",
            "published.metadata.contentLinkNewTab",
          ),
      ),
    );
    const readSettings = async () => {
      const settingsRows = await tx.getAll(
        ...chrome.PUBLIC_CHROME_SETTINGS_IDS.map((id) => firestore.doc(`cmsSettings/${id}`)),
      );
      settingsRows.forEach((row) => {
        if (row.exists) own.set(`cmsSettings/${row.id}`, row.data());
      });
      for (const [path, value] of own) records.set(path, value);
      const pageIds = chrome.publishedChromePageIds(chrome.publishedChromeSettings(own));
      const [, pages] = await allInOrder([
        readPublishedChromeMedia(firestore, tx, records),
        tx.getAll(...pageIds.map((id) => firestore.doc(`cmsPages/${id}`))),
      ]);
      brandMediaRead = true;
      pages.forEach((row, index) => {
        if (row.exists) own.set(`cmsPages/${pageIds[index]}`, row.data());
      });
    };
    const [, news, pageLinks, postLinks] = await allInOrder([
      readSettings(),
      tx.get(firestore.collection("cmsPages").where("published.metadata.slug", "==", "in-the-news").limit(2)),
      ...linkRows,
    ]);
    for (const row of news.docs) own.set(`cmsPages/${row.id}`, row.data());
    for (const [collection, rows] of [
      ["cmsPages", pageLinks],
      ["cmsPosts", postLinks],
    ])
      for (const row of rows.docs)
        if (!own.has(`${collection}/${row.id}`)) own.set(`${collection}/${row.id}`, row.data());
    return own;
  });
  for (const [path, value] of shared) if (!records.has(path)) records.set(path, value);
  if (!brandMediaRead) await readPublishedChromeMedia(firestore, tx, records);
  for (const record of records.values()) noteRecordClock(tx, record);
  // Content links follow the active renderer, read at most once per Post read
  // and only when a labeled Post is linked.
  const contractFor = options.postRouteContracts ?? postRouteContracts(firestore, tx);
  const postCapability = await contractFor(
    [...records].filter(([path]) => path.startsWith("cmsPosts/")).map(([, record]) => record?.published?.metadata),
  );
  return chrome.projectPublishedChromeRecords(records, now, { ...options, postCapability });
}

async function readPublishedPostSnapshot({
  firestore,
  transaction: tx,
  slug,
  now,
  cardsOnly,
  allowLegacyVisibility,
  nextDocument,
  documentId,
}) {
  const posts = firestore.collection("cmsPosts").where("published.metadata.type", "==", "post");
  const canonical = await tx.get(posts.where("published.metadata.slug", "==", slug).limit(2));
  const aliases = await tx.get(posts.where("published.metadata.previousSlugs", "array-contains", slug).limit(2));
  const owners = new Map([...canonical.docs, ...aliases.docs].map((doc) => [doc.id, doc]));
  // Trusted acceptance can validate a prospective frozen owner in this same
  // read transaction. HTTP callers never supply this override.
  if (nextDocument !== undefined) {
    if (typeof documentId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(documentId))
      throw readerFailure("reader_invalid_snapshot");
    owners.set(documentId, { id: documentId, data: () => nextDocument });
  }
  return projectPublishedPostSnapshot(owners, slug, now, cardsOnly, allowLegacyVisibility);
}

function projectPublishedPostSnapshot(owners, slug, now, cardsOnly, allowLegacyVisibility = false) {
  if (owners.size > 1) throw readerFailure("reader_ambiguous_route");
  const owner = [...owners.values()][0];
  if (!owner) return { kind: "not-found" };
  const document = owner.data();
  if (document.deleted === true) return { kind: "gone" };
  const snapshot = document.published;
  if (
    !(cardsOnly || allowLegacyVisibility ? publiclyVisible(document) : document.publiclyVisible === true) ||
    snapshot?.metadata?.type !== "post" ||
    snapshot.metadata.slug !== slug
  ) {
    return { kind: "not-found" };
  }
  if (isSpanishPostSlug(slug) && !isLinkedSpanishPost(owner.id, snapshot.metadata)) {
    throw readerFailure("reader_invalid_snapshot");
  }
  const instant = parsePublishInstant(snapshot.publishedAt);
  if (instant === null) throw readerFailure("reader_invalid_snapshot");
  if (instant > now.getTime()) return { kind: "not-found" };
  if (
    !Number.isSafeInteger(snapshot.sourceVersion) ||
    snapshot.sourceVersion < 1 ||
    !Number.isSafeInteger(document.version) ||
    snapshot.sourceVersion > document.version ||
    (Number.isSafeInteger(document.publicSourceVersion) && snapshot.sourceVersion < document.publicSourceVersion)
  ) {
    throw readerFailure("reader_invalid_version");
  }
  const published = publicSnapshot(snapshot, cardsOnly);
  return { kind: "snapshot", owner, published };
}

function optionalLeadAssetIds(published) {
  const { assetIds: required } = collectPublishedMediaUsage({
    collection: "cmsPosts",
    snapshot: {
      ...published,
      metadata: { ...published.metadata, leadMedia: null },
    },
  });
  return new Set(leadMediaAssetIds(readPostLeadMedia(published.metadata)).filter((id) => !required.includes(id)));
}

function projectPublishedPostAssets(assetIds, media, uploadedMediaReady, optional = new Set()) {
  const assets = new Map();
  assetIds.forEach((id, index) => {
    try {
      assets.set(
        id,
        assertPublishedAssetProjection({
          assetId: id,
          owner: "published Post",
          privateSnapshot: media[index * 2],
          publicSnapshot: media[index * 2 + 1],
          uploadedMediaReady,
        }),
      );
    } catch (error) {
      const record = media[index * 2]?.data();
      // An absent or retired lead can disappear safely. A current asset with a
      // lagging public projection must retain the existing retry/refusal path.
      if (
        !optional.has(id) ||
        (media[index * 2]?.exists &&
          record?.lifecycle === "active" &&
          ["site_seed", "upload"].includes(record.source) &&
          typeof record.mimeType === "string" &&
          record.mimeType.startsWith("image/"))
      ) {
        throw readerFailure("reader_media_ineligible");
      }
      logger.warn("Omitting an invalid Post lead image projection", { assetId: id, ...errorLogFields(error) });
    }
  });
  return selectedAssets({ assetIds: [...assets.keys()] }, assets);
}

async function readPublishedPost({
  firestore,
  slug,
  now,
  transaction,
  includeChrome = true,
  cardsOnly = false,
  allowLegacyVisibility = false,
  nextDocument,
  documentId,
  maxBytes = 2 * 1024 * 1024,
  readMedia = undefined,
  deployment = undefined,
}) {
  // A read-only transaction pins slug ownership, visibility, snapshot, authors and media
  // to one authoritative Firestore read time. It never locks or writes content.
  const read = async (tx) => {
    const selected = await readPublishedPostSnapshot({
      firestore,
      transaction: tx,
      slug,
      now,
      cardsOnly,
      allowLegacyVisibility,
      nextDocument,
      documentId,
    });
    if (selected.kind !== "snapshot") return selected;
    const { owner, published } = selected;
    // Addresses follow the active renderer, read at most once per Post read.
    const contractFor = postRouteContracts(firestore, tx);
    let alternatePath;
    if (!cardsOnly && includeChrome) {
      const alternateId = alternatePostId(owner.id, published.metadata);
      const alternate = (await tx.get(firestore.doc(`cmsPosts/${alternateId}`))).data();
      alternatePath = visibleAlternatePath(
        owner.id,
        published.metadata,
        alternateId,
        alternate,
        now,
        await contractFor([published.metadata, alternate?.published?.metadata]),
      );
    }
    const relatedLinks = cardsOnly
      ? []
      : await readRelatedLinks(firestore, tx, owner.id, published.metadata, now, contractFor);
    const storyList = cardsOnly
      ? null
      : await require("./lib/story-list-reader").readStoryList({
          firestore,
          transaction: tx,
          postId: owner.id,
          document: { ...owner.data(), publiclyVisible: true },
          now,
          contractFor,
          deployment,
        });
    const authors = await readPublishedAuthors(firestore, tx, published.metadata);
    const { assetIds } = collectPublishedMediaUsage({ collection: "cmsPosts", snapshot: published });
    if (assetIds.length > 100) throw readerFailure("reader_invalid_snapshot");
    const optional = optionalLeadAssetIds(published);
    const media = readMedia
      ? (await readMedia(assetIds, tx)).flatMap((row) => [row.privateSnapshot, row.publicSnapshot])
      : assetIds.length
        ? await tx.getAll(...pairedAssetPaths(assetIds).map((path) => firestore.doc(path)))
        : [];
    let uploadedMediaReady = false;
    if (media.some((record, index) => index % 2 === 0 && record.data()?.source === "upload")) {
      const pointer = deployment ?? (await tx.get(firestore.doc("system/publicDeployment"))).data();
      try {
        assertPublishedMediaReadiness(pointer);
        uploadedMediaReady = true;
      } catch {
        throw readerFailure("reader_media_fence");
      }
    }
    const safeAssets = projectPublishedPostAssets(assetIds, media, uploadedMediaReady, optional);
    const chrome = includeChrome
      ? await readPublishedChrome(firestore, tx, now, { postRouteContracts: contractFor })
      : {};
    const recordIds = joinedRecordIds(published.blocks);
    if (recordIds.length > 100) throw readerFailure("reader_unsupported_dependency");
    const joinedRecords = [];
    if (recordIds.length) {
      const snaps = await tx.getAll(...recordIds.map((id) => firestore.doc(`cmsPosts/${id}`)));
      const libraryIds = snaps
        .filter((snap) => snap.exists && (snap.data()?.type === "sponsor" || snap.data()?.type === "newsletter"))
        .map((snap) => snap.id);
      const historyById = await readLibraryHistory(firestore, tx, libraryIds);
      for (const snap of snaps) {
        if (!snap.exists) continue;
        const shaped = shapeJoinedRecord(snap.id, snap.data(), historyById.get(snap.id) ?? []);
        if (shaped) joinedRecords.push(shaped);
      }
    }
    const extraAssetIds = joinedAssetIds(joinedRecords).filter((id) => !safeAssets[id]);
    let joinedReady = uploadedMediaReady;
    const joinedSafe = {};
    if (extraAssetIds.length) {
      const joinedMedia = await tx.getAll(...pairedAssetPaths(extraAssetIds).map((path) => firestore.doc(path)));
      if (!joinedReady && joinedMedia.some((record, index) => index % 2 === 0 && record.data()?.source === "upload")) {
        const pointer = deployment ?? (await tx.get(firestore.doc("system/publicDeployment"))).data();
        try {
          assertPublishedMediaReadiness(pointer);
        } catch {
          throw readerFailure("reader_media_fence");
        }
        joinedReady = true;
      }
      let projected;
      try {
        projected = new Map(
          extraAssetIds.map((id, index) => [
            id,
            projectPairedAsset({
              assetId: id,
              privateSnapshot: joinedMedia[index * 2],
              publicSnapshot: joinedMedia[index * 2 + 1],
              uploadedMediaReady: joinedReady,
            }),
          ]),
        );
      } catch {
        throw readerFailure("reader_media_ineligible");
      }
      Object.assign(joinedSafe, selectedAssets({ assetIds: extraAssetIds }, projected));
    }
    const joinedAssets = extraAssetIds.filter((id) => joinedSafe[id]).map((id) => ({ id, ...joinedSafe[id] }));
    const ctaCards =
      cardsOnly || published.metadata.disableStoryCtas === true
        ? []
        : await require("./lib/story-cta-dependencies").readStoryCtaCards({
            firestore,
            transaction: tx,
            bodyIds: recordIds,
            settings: chrome.settings?.find((setting) => setting.id === "story-ctas"),
          });
    const result = {
      kind: cardsOnly ? "published-post-card" : "published-post",
      document: {
        id: owner.id,
        status: "published",
        publiclyVisible: true,
        deleted: false,
        publishAt: published.publishedAt,
        published,
      },
      assets: [...assetIds.filter((id) => safeAssets[id]).map((id) => ({ id, ...safeAssets[id] })), ...joinedAssets],
      joinedRecords,
      authors,
      ...chrome,
      ...(alternatePath ? { alternatePath } : {}),
      ...(relatedLinks.length ? { relatedLinks } : {}),
    };
    for (const card of ctaCards) {
      joinedRecords.push(card);
      if (!require("./lib/content-link").contentLinkReadFits(result, maxBytes)) joinedRecords.pop();
    }
    if (!require("./lib/content-link").contentLinkReadFits(result, maxBytes)) throw responseTooLarge();
    // The list is an extra, so it never makes a page too large to serve.
    const listed = storyList ? { ...result, storyList } : result;
    return require("./lib/content-link").contentLinkReadFits(listed, maxBytes) ? listed : result;
  };
  return transaction ? read(transaction) : runReadOnlyTransaction(firestore, read);
}

/** A card carries no body, so the hero's shared video rule reads the body here. */
function opensWithVideo(blocks) {
  const parsed = parseBlocks(blocks, { complete: false });
  return parsed.ok && homeHeroPostIsVideo({ tags: [], blocks: parsed.blocks });
}

const CARD_FIELDS = [
  "deleted",
  "publiclyVisible",
  "status",
  "version",
  "publicSourceVersion",
  "published.sourceVersion",
  "published.publishedAt",
  "published.metadata",
  "published.blocks",
];
function deepFreeze(value) {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const field of Object.values(value)) deepFreeze(field);
  return value;
}

/** Each Firestore client keeps the Posts of its last Home read. A Post is the same while its record has the
 * same update time, so the body, which only decides opensWithVideo, is read once per change (#1771).
 * Rows of a first read hold all card fields, so no Post is read twice. */
const homeCardOwners = new WeakMap();
async function readHomeCardOwners({ firestore, transaction, rows, known }) {
  const timeOf = (row) => row.updateTime?.valueOf();
  const changed = rows.filter((row) => !timeOf(row) || known.get(row.id)?.updateTime !== timeOf(row));
  const read =
    known.size && changed.length
      ? await readFieldsInTransaction(
          transaction,
          changed.map((row) => row.ref),
          CARD_FIELDS,
        )
      : changed;
  const fresh = new Map(
    read.map((row) => {
      const document = row.data();
      const { blocks, ...published } = document.published;
      const value = deepFreeze({ ...document, published });
      return [
        row.id,
        { id: row.id, updateTime: timeOf(row), data: () => value, opensWithVideo: opensWithVideo(blocks), card: null },
      ];
    }),
  );
  const owners = new Map(rows.map((row) => [row.id, fresh.get(row.id) ?? known.get(row.id)]));
  homeCardOwners.set(firestore, owners);
  return owners;
}

/** Home cards share one fresh authority transaction and batch their document
 * dependencies. Only the Posts themselves are kept for the next request. */
async function readPublishedHomePostCards({ firestore, transaction, slugs, now }) {
  const uniqueSlugs = [...new Set(slugs)];
  const chunks = [];
  for (let offset = 0; offset < uniqueSlugs.length; offset += 30) chunks.push(uniqueSlugs.slice(offset, offset + 30));
  const known = homeCardOwners.get(firestore) ?? new Map();
  // These queries find each Post that has one of the addresses. With kept Posts, only a changed Post is read after them.
  const posts = firestore
    .collection("cmsPosts")
    .where("published.metadata.type", "==", "post")
    .select(...(known.size ? ["published.metadata.slug", "published.metadata.previousSlugs"] : CARD_FIELDS));
  const matches = await Promise.all(
    chunks.map(async (chunk) => {
      const limit = 2 * chunk.length + 1;
      const [canonical, aliases] = await Promise.all([
        transaction.get(posts.where("published.metadata.slug", "in", chunk).limit(limit)),
        transaction.get(posts.where("published.metadata.previousSlugs", "array-contains-any", chunk).limit(limit)),
      ]);
      // More than two rows per requested slug proves ambiguity. Refuse the
      // entire frame instead of allowing a bounded query to hide an owner.
      if (canonical.size >= limit || aliases.size >= limit) throw readerFailure("reader_ambiguous_route");
      return [...canonical.docs, ...aliases.docs];
    }),
  );
  const owners = new Map(uniqueSlugs.map((slug) => [slug, new Map()]));
  const found = [...new Map(matches.flat().map((row) => [row.id, row])).values()];
  const records = await readHomeCardOwners({ firestore, transaction, rows: found, known });
  for (const row of found) {
    const metadata = row.data().published.metadata;
    for (const slug of [metadata.slug, ...(metadata.previousSlugs ?? [])]) {
      owners.get(slug)?.set(row.id, records.get(row.id));
    }
  }
  const selected = slugs.map((slug) => projectPublishedPostSnapshot(owners.get(slug), slug, now, true));
  const replies = await readPostCardReplies({ firestore, transaction, selected });
  return selected.map((result) => (result.kind === "snapshot" ? replies.get(result.owner.id) : result));
}

/** The authors and media of the selected Posts, under the same fences as one Post, by Post id. */
async function readPostCardReplies({
  firestore,
  transaction,
  selected,
  readRefs = (refs) => transaction.getAll(...refs),
}) {
  const cards = selected
    .filter((result) => result.kind === "snapshot")
    .map((result) => {
      const { owner, published } = result;
      if (!owner.card) {
        const authorIds = registeredAuthorIds(published.metadata.credits ?? []);
        const { assetIds } = collectPublishedMediaUsage({ collection: "cmsPosts", snapshot: published });
        if (assetIds.length > 100) throw readerFailure("reader_invalid_snapshot");
        owner.card = { authorIds, assetIds, optional: optionalLeadAssetIds(published) };
      }
      return { ...result, ...owner.card };
    });
  const { pendingMediaReplacements } = require("./lib/media-replacement");
  const refs = cards.flatMap((card) => [
    ...card.authorIds.map((id) => firestore.doc(`cmsAuthorProfilesPublic/${id}`)),
    ...card.assetIds.flatMap((id) => [firestore.doc(`media_assets/${id}`), firestore.doc(`media_assets_public/${id}`)]),
  ]);
  const uniqueRefs = [...new Map(refs.map((ref) => [ref.path, ref])).values()];
  const assetIds = [...new Set(cards.flatMap((card) => card.assetIds))];
  const [snapshots, replacements] = await Promise.all([
    uniqueRefs.length ? readRefs(uniqueRefs) : [],
    pendingMediaReplacements(firestore, transaction, assetIds),
  ]);
  const rows = new Map(snapshots.map((snapshot) => [snapshot.ref.path, snapshot]));
  const uploadedMedia = cards.some((card) =>
    card.assetIds.some((id) => rows.get(`media_assets/${id}`).data()?.source === "upload"),
  );
  const pointer = uploadedMedia ? (await transaction.get(firestore.doc("system/publicDeployment"))).data() : null;
  return new Map(
    cards.map((card) => {
      const authors = projectPublishedAuthors(
        card.authorIds,
        card.authorIds.map((id) => rows.get(`cmsAuthorProfilesPublic/${id}`)),
      );
      const media = card.assetIds.flatMap((id) => [
        rows.get(`media_assets/${id}`),
        rows.get(`media_assets_public/${id}`),
      ]);
      let uploadedMediaReady = false;
      if (media.some((snapshot, index) => index % 2 === 0 && snapshot.data()?.source === "upload")) {
        try {
          assertPublishedMediaReadiness(pointer);
          uploadedMediaReady = true;
        } catch {
          throw readerFailure("reader_media_fence");
        }
      }
      const assets = projectPublishedPostAssets(card.assetIds, media, uploadedMediaReady, card.optional);
      if (card.assetIds.some((id) => replacements.has(id))) {
        throw Object.assign(new Error("Build-free Page context: Home Post media replacement is pending"), {
          status: 409,
        });
      }
      const reply = {
        kind: "published-post-card",
        document: {
          id: card.owner.id,
          status: "published",
          publiclyVisible: true,
          deleted: false,
          publishAt: card.published.publishedAt,
          published: card.published,
        },
        assets: card.assetIds.filter((id) => assets[id]).map((id) => ({ id, ...assets[id] })),
        joinedRecords: [],
        authors,
        ...(card.owner.opensWithVideo ? { opensWithVideo: true } : {}),
      };
      if (Buffer.byteLength(JSON.stringify(reply)) > 2 * 1024 * 1024) throw readerFailure("reader_invalid_snapshot");
      return [card.owner.id, reply];
    }),
  );
}

const POST_INDEX_LIMIT = 1000;
// The Worker asks in the background and stops after 10 seconds. No reader waits for this read.
const POST_INDEX_WAIT_MS = 8000;
/** Metadata that a Post's own page shows and the list does not. */
const NOT_LISTED = [
  "corrections",
  "heroBackgroundImage",
  "heroBackgroundPosition",
  "postSidebar",
  "publishedLayout",
  "relatedPostIds",
  "seo",
  "social",
];

/** Every Post of the public list, without its body, for the Worker's list renderer. It is used while the prepared
 * list is older than the newest Post change. One instance reads the documents once for each public context revision.
 * Null keeps the prepared list. */
async function readLivePostIndex({
  firestore,
  rendererSha,
  now = new Date(),
  log = logger,
  waitMs = POST_INDEX_WAIT_MS,
}) {
  let timer;
  try {
    const read = runReadOnlyTransaction(firestore, async (transaction) => {
      const contextRevision = await readPublicContextRevisionInTransaction(transaction, firestore);
      const pointer = (await transaction.get(firestore.doc("system/publicDeployment"))).data();
      if (pointer?.activeCommitSha !== rendererSha) throw new Error("The code release changed");
      const rows = await readForPublicRevision(transaction, "post-index", async () => {
        const { docs } = await transaction.get(
          firestore
            .collection("cmsPosts")
            .where("published.metadata.type", "==", "post")
            .limit(POST_INDEX_LIMIT + 1)
            .select(
              "deleted",
              "publiclyVisible",
              "status",
              "version",
              "publicSourceVersion",
              "published.sourceVersion",
              "published.publishedAt",
              "published.metadata",
            ),
        );
        return docs;
      });
      if (rows.length > POST_INDEX_LIMIT) throw new Error("The Post list exceeds its limit");
      // An author page also lists Spotlight archive Posts, which are not in this list.
      const partialAuthorIds = new Set();
      const selected = rows.flatMap((row) => {
        const stored = row.data().published.metadata;
        if (stored.spotlightArchive === true)
          for (const id of registeredAuthorIds(stored.credits ?? [])) partialAuthorIds.add(id);
        const result = projectPublishedPostSnapshot(new Map([[row.id, row]]), stored.slug, now, true);
        if (result.kind !== "snapshot" || stored.seo?.noindex === true || stored.spotlightArchive === true) return [];
        for (const field of NOT_LISTED) delete result.published.metadata[field];
        return [result];
      });
      const cards = await readPostCardReplies({
        firestore,
        transaction,
        selected,
        readRefs: (refs) => readForPublicRevision(transaction, "post-index-records", () => transaction.getAll(...refs)),
      });
      const chrome = await readPublishedChrome(firestore, transaction, now);
      const unique = (field) => [
        ...new Map([...cards.values()].flatMap((card) => card[field]).map((value) => [value.id, value])).values(),
      ];
      return {
        published: {
          kind: "published-post-index",
          complete: true,
          documents: [...cards.values()].map((card) => card.document),
          assets: unique("assets"),
          authors: unique("authors"),
          partialAuthorIds: [...partialAuthorIds],
          ...chrome,
          sourceSeal: { rendererSha, contextRevision, contextDigest: publicContextDigest(contextRevision) },
        },
        expiresAt: null,
      };
    });
    const limit = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("The Post list read is slow")), waitMs);
    });
    return await Promise.race([read, limit]);
  } catch (error) {
    log.warn?.("live Post list read unavailable", {
      reason: error instanceof Error ? error.message.slice(0, 200) : "unknown",
    });
    return null;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  readPublishedPost,
  readPublishedHomePostCards,
  readLivePostIndex,
  readPublishedChrome,
  publicAuthorSnapshot,
  publicRichText,
};
