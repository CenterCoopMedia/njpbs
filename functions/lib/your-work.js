"use strict";

// "Your work" on Home: what the signed-in person uploaded, asked for, wrote and published
// lately (#2010). One request returns the whole list, so Home adds one call.
//
// - Every read has a limit. No read grows with the size of the library.
// - Files and stories fail apart. A group that could not be read says so; the other still shows.
// - Each row passes the same access check as the screen it links to.
// - The words staff see are strong only where the record proves them. "Live" needs the
//   confirmed public version, and "stopped" needs the browser's own report. Everything else
//   gets the weaker state.

const { FieldPath } = require("firebase-admin/firestore");
const {
  authorizeContentRead,
  contentResource,
  mayReachContentRead,
  mayReadSomeContentRecord,
} = require("./content-authorization");
const { contentRecordSummary } = require("./content-library");
const { isAudioReadAdmitted, mayUseMedia } = require("./media-access");
const { mediaAssetSummary } = require("./media-library");
const {
  authorizeMediaSource,
  hasActiveArchiveCategory,
  MediaSourceAccessError,
  objectKeyWithinSource,
} = require("./media-sources");
const { postRouteContracts } = require("./no-build-post-ownership");
const { postProofMetadata } = require("./no-build-post-proof-state");
const { postPathFor } = require("./post-slug-contract");
const { publicPageDefinition } = require("./public-page-contract");
const { can } = require("./rbac");
const { parseSourceMediaAsset } = require("./source-media-contract");
const { sourceMediaQuery } = require("./source-media-query");
const { sameOriginal } = require("./video-preview-job");

const ROWS_PER_GROUP = 4;
const FAILED_STORIES_FIRST = 2;
const OWN_STORIES = 30;
// The scheduler becomes the last editor of a story it publishes, so a person's scheduled story
// would leave their list at the moment it goes out. A second bounded read keeps it.
const SCHEDULED_STORIES = 25;
// Another person can edit a story or page after its schedule failed, so the failures have their own read. A page has
// a row only when its schedule failed. This many of the latest failures of each are read.
const FAILED_SCHEDULES = 25;
const SCHEDULED_PUBLISH_ACTOR = "system:scheduler";
const OWN_VIDEOS_PER_SOURCE = 12;
const OWN_IMAGES = 12;
// Archived stories and deleted files take places in a page. This many pages is the end of the search.
const MAX_PAGES = 10;
const OPEN_UPLOADS = 100;
const RECENT_TRANSCRIPTS = 50;
const TRANSCRIPTS_PER_READ = 50;
const ASSETS_PER_IN_QUERY = 30;
const PUBLICATION_CHECKS = 10;
const FAULT_FIRST_MS = 7 * 24 * 60 * 60 * 1000;
const FIRESTORE_FAILED_PRECONDITION = 9;
const FAILED_PUBLICATIONS = new Set(["failed", "cancelled", "public_unconfirmed"]);

const STORY_FIELDS = [
  "type",
  "status",
  "title",
  "name",
  "contentLinkMode",
  "contentLinkUrl",
  "createdAt",
  "publishAt",
  "updatedAt",
  "updatedBy",
  "createdBy",
  "scheduledBy",
  "section",
  "unassignedDraft",
  "deleted",
  "version",
  "contentVersion",
  "publiclyVisible",
  "publishBuildPending",
  "publishBuildQueueId",
  "publicSourceVersion",
  "publishBuildSettlement.status",
  "publishBuildSettlement.sourceVersion",
  "publishBuildSettlement.operation",
  "publicPostProof",
  "published.sourceVersion",
  "published.contentVersion",
  "published.publishedAt",
  "published.metadata.slug",
  "published.metadata.spotlightNews",
  "published.metadata.spotlightArchive",
  "scheduledPublishFailure.failedAt",
  "scheduledPublishFailure.plannedFor",
  "scheduledPublishFailure.reason",
];
const TRANSCRIPT_FIELDS = [
  "assetId",
  "sourceId",
  "sourceObjectKey",
  "sourceObjectVersionId",
  "sourceSizeBytes",
  "requestedBy",
  "createdAt",
  "phase",
  "active",
];

/** The person who hears how a story or page does. After the scheduler, and while a failed schedule is on record,
 * that is the person who chose the time. */
function storyOwner(row) {
  const byScheduler = row.get("updatedBy") === SCHEDULED_PUBLISH_ACTOR;
  const scheduledBy = (byScheduler || row.get("scheduledPublishFailure")) && row.get("scheduledBy");
  return scheduledBy || row.get(byScheduler ? "createdBy" : "updatedBy");
}

const isoString = (value) => (typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null);
const time = (value) => (value ? Date.parse(value) : 0);
const plainReason = (value) => (typeof value === "string" && value.trim() ? value.trim().slice(0, 300) : undefined);
const newestFirst = (left, right) => time(right.at) - time(left.at) || left.id.localeCompare(right.id);

// Faults come first. After `firstForMs` a fault gives its place back to newer work, and no more
// than `places` faults come first.
function shownRows(rows, nowMs, { firstForMs = Infinity, places = ROWS_PER_GROUP, limit }) {
  const byDate = [...rows].sort(newestFirst);
  const first = byDate.filter((row) => row.fault === true && nowMs - time(row.at) < firstForMs).slice(0, places);
  return [...first, ...byDate.filter((row) => !first.includes(row))].slice(0, limit);
}

// One video can have several jobs. A finished transcript answers the question for the person;
// after that, work under way; after that, a failure.
function transcriptState(jobs) {
  const pick = (test) => jobs.filter(test).sort((a, b) => time(b.createdAt) - time(a.createdAt))[0];
  const ready = pick((job) => job.phase === "ready");
  if (ready) return { state: "transcript_ready", at: isoString(ready.createdAt) };
  const working = pick((job) => job.active === true && ["pending", "starting", "running"].includes(job.phase));
  if (working) return { state: "transcript_started", at: isoString(working.createdAt) };
  const failed = pick((job) => ["failed", "needs_reconciliation"].includes(job.phase));
  if (failed) return { state: "transcript_failed", at: isoString(failed.createdAt), fault: true };
  return null;
}

/** Reads page after page until `wanted` rows are usable, so that rows nobody sees do not empty a list. */
async function readUsable(query, { pageSize, wanted, usable }) {
  const rows = [];
  let after = null;
  for (let page = 0; page < MAX_PAGES && rows.length < wanted; page += 1) {
    const { docs } = await (after ? query.startAfter(after) : query).limit(pageSize).get();
    rows.push(...docs.flatMap((document) => usable(document) ?? []));
    if (docs.length < pageSize) break;
    after = docs.at(-1);
  }
  return rows;
}

/** The open uploads of everybody. `actorUid` names the person. */
async function openUploadRows({ firestore, now }) {
  // Sessions last one day, so all open ones fit in one small read.
  const snapshot = await firestore
    .collection("mediaSourceUploads")
    // A transfer whose last step failed can stay "completing" until the person resumes it.
    .where("status", "in", ["active", "completing"])
    .where("expiresAt", ">=", now)
    .orderBy("expiresAt", "asc")
    .limit(OPEN_UPLOADS)
    .select("status", "actorUid", "sourceId", "originalName", "metadata.name", "createdAt", "stoppedAt")
    .get();
  return snapshot.docs.flatMap((document) => {
    const session = document.data();
    const stoppedAt = session.status === "active" ? isoString(session.stoppedAt) : null;
    return [
      {
        actorUid: session.actorUid,
        id: document.id,
        kind: "upload",
        sourceId: session.sourceId,
        title: session.metadata?.name?.trim() || session.originalName,
        state: stoppedAt ? "upload_stopped" : "upload_unfinished",
        at: stoppedAt ?? isoString(session.createdAt),
        ...(stoppedAt ? { fault: true } : {}),
      },
    ];
  });
}

async function openUploads({ firestore, uid, sources, now }) {
  const rows = await openUploadRows({ firestore, now });
  return rows.flatMap(({ actorUid, ...row }) => (actorUid === uid && sources.has(row.sourceId) ? [row] : []));
}

async function videoRows({ firestore, uid, sources, mayRequestTranscript }) {
  const jobs = firestore.collection("mediaSourceTranscriptJobs");
  const [recentJobs, ...pages] = await Promise.all([
    // The newest jobs of everybody, then this person's. It needs no index of its own.
    jobs
      .orderBy("createdAt", "desc")
      .limit(RECENT_TRANSCRIPTS)
      .select(...TRANSCRIPT_FIELDS)
      .get(),
    ...[...sources.keys()].map((sourceId) =>
      sourceMediaQuery(firestore, sourceId, { createdBy: uid }, FieldPath.documentId())
        .query.limit(OWN_VIDEOS_PER_SOURCE)
        .get(),
    ),
  ]);
  const visible = (snapshot) => {
    const asset = snapshot.exists ? parseSourceMediaAsset(snapshot.id, snapshot.data()) : null;
    const source = asset && sources.get(asset.sourceId);
    return source && objectKeyWithinSource(source, asset.objectKey) ? asset : null;
  };
  const videos = new Map();
  for (const document of pages.flatMap((page) => page.docs)) {
    const asset = visible(document);
    if (asset) videos.set(asset.id, asset);
  }

  const ownJobs = recentJobs.docs.map((row) => row.data()).filter((job) => job.requestedBy === uid);
  const otherIds = [...new Set(ownJobs.map((job) => job.assetId))].filter(
    (id) => typeof id === "string" && id && !videos.has(id),
  );
  const ownIds = [...videos.keys()];
  const chunks = [];
  for (let start = 0; start < ownIds.length; start += ASSETS_PER_IN_QUERY)
    chunks.push(ownIds.slice(start, start + ASSETS_PER_IN_QUERY));
  const [others, ...jobPages] = await Promise.all([
    otherIds.length ? firestore.getAll(...otherIds.map((id) => firestore.collection("mediaSourceAssets").doc(id))) : [],
    ...chunks.map((ids) =>
      jobs
        .where("assetId", "in", ids)
        .limit(TRANSCRIPTS_PER_READ)
        .select(...TRANSCRIPT_FIELDS)
        .get(),
    ),
  ]);
  for (const snapshot of others) {
    const asset = visible(snapshot);
    if (asset) videos.set(asset.id, asset);
  }

  const jobsByAsset = new Map();
  const seen = new Set();
  for (const row of [...recentJobs.docs, ...jobPages.flatMap((page) => page.docs)]) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    const job = row.data();
    const asset = videos.get(job.assetId);
    // A replaced file keeps its video ID. A job for the file before it says nothing about this one.
    // The parser takes only active videos and leaves the field out.
    if (!asset || !sameOriginal({ ...asset, lifecycle: "active" }, job)) continue;
    // For a colleague's video, only this person's own request makes it their work.
    if (asset.createdBy !== uid && job.requestedBy !== uid) continue;
    jobsByAsset.set(job.assetId, [...(jobsByAsset.get(job.assetId) ?? []), job]);
  }
  const fullPage = jobPages.some((page) => page.size === TRANSCRIPTS_PER_READ);
  return [...videos.values()].flatMap((asset) => {
    const jobsForAsset = jobsByAsset.get(asset.id) ?? [];
    const transcript = transcriptState(jobsForAsset);
    if (!transcript && asset.createdBy !== uid) return [];
    return [
      {
        id: asset.id,
        kind: "video",
        sourceId: asset.sourceId,
        title: asset.name,
        ...(transcript ?? {
          state: "uploaded",
          at: asset.createdAt,
          // Offer a transcript only when the read proves that there is none.
          ...(mayRequestTranscript.has(asset.sourceId) && !jobsForAsset.length && !fullPage
            ? { canRequestTranscript: true }
            : {}),
        }),
      },
    ];
  });
}

async function imageRows({ firestore, user, log }) {
  const audioReadAdmitted = isAudioReadAdmitted(user);
  const usable = (document) => {
    const asset = mediaAssetSummary(document.id, document.data());
    if (!asset || asset.kind !== "image") return null;
    if (!mayUseMedia(user.principal, asset.category, asset.kind, audioReadAdmitted)) return null;
    return {
      id: asset.id,
      kind: "image",
      title: asset.name,
      state: "uploaded",
      at: isoString(document.get("createdAt")),
    };
  };
  try {
    return await readUsable(
      firestore.collection("media_assets").where("createdBy", "==", user.uid).orderBy("createdAt", "desc"),
      { pageSize: OWN_IMAGES, wanted: ROWS_PER_GROUP, usable },
    );
  } catch (error) {
    // A new index needs time to build on each site. Until then the list has no images.
    if (error?.code !== FIRESTORE_FAILED_PRECONDITION && error?.code !== "failed-precondition") throw error;
    log.warn("Your work has no images: the index is not ready");
    return [];
  }
}

async function readableSources({ firestore, user, registry, isApprovedActiveAccountFn }) {
  // One account read and one archive read, however many sources there are.
  let account;
  let archive;
  const shared = {
    firestore,
    actor: user,
    isApprovedActiveAccountFn: (store, uid) =>
      (account ??=
        typeof user.approvedActive === "boolean"
          ? Promise.resolve(user.approvedActive)
          : isApprovedActiveAccountFn(store, uid)),
    archiveCategoryActiveFn: (store) => (archive ??= hasActiveArchiveCategory(store)),
  };
  const allows = async (source, operation) => {
    try {
      return await authorizeMediaSource({ ...shared, source, operation });
    } catch (error) {
      if (error instanceof MediaSourceAccessError) return false;
      throw error;
    }
  };
  const sources = new Map();
  const mayRequestTranscript = new Set();
  await Promise.all(
    [...registry.values()].map(async (source) => {
      if (!(await allows(source, "browse"))) return;
      sources.set(source.id, source);
      if (await allows(source, "transcript")) mayRequestTranscript.add(source.id);
    }),
  );
  return { sources, mayRequestTranscript };
}

async function readFiles({ firestore, user, registryFn, isApprovedActiveAccountFn, now, limit, log }) {
  const { sources, mayRequestTranscript } = await readableSources({
    firestore,
    user,
    registry: registryFn(),
    isApprovedActiveAccountFn,
  });
  const groups = await Promise.all([
    sources.size ? openUploads({ firestore, uid: user.uid, sources, now }) : [],
    sources.size ? videoRows({ firestore, uid: user.uid, sources, mayRequestTranscript }) : [],
    imageRows({ firestore, user, log }),
  ]);
  return shownRows(groups.flat(), Date.parse(now), { firstForMs: FAULT_FIRST_MS, limit });
}

function readableStory(principal, resource, story) {
  if (!authorizeContentRead(principal, { exists: true, resource }).allowed) return null;
  // The email tells a person without publish access whom to ask.
  return { ...story, needsPublisher: !can(principal, "content.publish", resource) };
}

function storyFromDocument(document, { uid, principal }, hiddenPostId) {
  const stored = document.data();
  const summary = contentRecordSummary(document.id, stored);
  if (!summary || document.id === hiddenPostId) return null;
  // The last editor keeps the draft in their list, and only the owner hears of the failed schedule.
  if (storyOwner(document) !== uid) delete stored.scheduledPublishFailure;
  return readableStory(principal, contentResource({ collection: "cmsPosts", stored }), { summary, stored });
}

function pageFromDocument(document, principal) {
  const { id } = document;
  const stored = document.data();
  if (stored.deleted || !publicPageDefinition(id)) return null;
  const title = typeof stored.title === "string" && stored.title.trim() ? stored.title.trim() : id;
  const summary = { id, kind: "page", title, status: stored.status, updatedAt: stored.updatedAt };
  return readableStory(principal, contentResource({ collection: "cmsPages", documentId: id, stored }), {
    summary,
    stored,
  });
}

async function publishedRow({ summary, stored, needsPublisher }, { queues, contractFor }) {
  const row = {
    id: summary.id,
    kind: summary.kind,
    title: summary.title,
    at: isoString(stored.published.publishedAt),
  };
  const version = summary.publishedSourceVersion;
  // An older version is on the site while the new one is on its way.
  const update = summary.liveSourceVersion !== undefined && summary.liveSourceVersion < version;
  const settlement = stored.publishBuildSettlement;
  const settledBadly = settlement?.sourceVersion === version && FAILED_PUBLICATIONS.has(settlement.status);
  // The check of the public page can fail after the publish request itself succeeded.
  const proof = postProofMetadata(stored);
  const pageFailed = proof.postServingConfirmed === false;
  if (summary.publicUpdatePending || settledBadly || pageFailed) {
    const queue = queues.get(summary.publicBuildQueueId);
    const failed =
      (pageFailed && !proof.postProofPending) ||
      (queue ? FAILED_PUBLICATIONS.has(queue.status) : !summary.publicBuildQueueId && settledBadly);
    return {
      ...row,
      state: "not_live",
      // The last version that reached the site, and whether its page failed the check. The check of that
      // version stays on record while a newer version is on its way.
      liveVersion: stored.publicSourceVersion ?? 0,
      ...(stored.publicPostProof?.status === "failed" &&
      stored.publicPostProof.sourceVersion === stored.publicSourceVersion
        ? { pageFailed: true }
        : {}),
      ...(update ? { update } : {}),
      ...(failed ? { fault: true, ...(needsPublisher ? { needsPublisher } : {}) } : {}),
    };
  }
  // contentRecordSummary also infers a live version for old records. Only a stored one is proof.
  if (stored.publicSourceVersion !== version || summary.liveSourceVersion !== version) {
    return { ...row, state: "published" };
  }
  let path;
  if (contractFor && summary.kind === "post" && !summary.contentLinkDomain) {
    try {
      path = postPathFor(stored.published.metadata, await contractFor(stored.published.metadata));
    } catch {
      // Without a valid address the row keeps its state and leaves the link out.
    }
  }
  return { ...row, state: "live", ...(path ? { path } : {}) };
}

const isPublished = ({ summary, stored }) =>
  summary.publishedSourceVersion !== undefined &&
  isoString(stored.published.publishedAt) &&
  (stored.publiclyVisible === true || (stored.publiclyVisible === undefined && summary.status === "published"));

/** The published row of one story for staff-notice-signals.js: the state without the link. Null when it has none. */
async function publicationRow(firestore, document) {
  const stored = document.data();
  const summary = contentRecordSummary(document.id, stored);
  if (!summary || summary.status === "archived" || !isPublished({ summary, stored })) return null;
  const queueId = summary.publicUpdatePending && summary.publicBuildQueueId;
  const queue = queueId ? await firestore.collection("cmsPublishQueue").doc(queueId).get() : null;
  const queues = new Map(queue?.exists ? [[queueId, queue.data()]] : []);
  return publishedRow({ summary, stored, needsPublisher: false }, { queues, contractFor: null });
}

async function readStories({ firestore, user, hiddenPostId, now, limit }) {
  if (!mayReachContentRead(user.principal) || !mayReadSomeContentRecord(user.principal)) {
    return { drafts: [], published: [] };
  }
  const lastEditedBy = (uid) =>
    firestore
      .collection("cmsPosts")
      .where("updatedBy", "==", uid)
      .orderBy("updatedAt", "desc")
      .select(...STORY_FIELDS);
  const usable = (document) => {
    const story = storyFromDocument(document, user, hiddenPostId);
    return story && story.summary.status !== "archived" ? story : null;
  };
  const failedSchedules = (collection) =>
    firestore
      .collection(collection)
      .orderBy("scheduledPublishFailure.failedAt", "desc")
      .select(...STORY_FIELDS)
      .limit(FAILED_SCHEDULES)
      .get();
  const [own, scheduled, failedPosts, failedPages] = await Promise.all([
    readUsable(lastEditedBy(user.uid), { pageSize: OWN_STORIES, wanted: OWN_STORIES, usable }),
    lastEditedBy(SCHEDULED_PUBLISH_ACTOR).limit(SCHEDULED_STORIES).get(),
    failedSchedules("cmsPosts"),
    failedSchedules("cmsPages"),
  ]);
  const mine = (row) => storyOwner(row) === user.uid;
  const others = [...scheduled.docs, ...failedPosts.docs].filter(mine).flatMap((row) => usable(row) ?? []);
  const stories = [...new Map([...own, ...others].map((story) => [story.summary.id, story])).values()];
  const pages = failedPages.docs.filter(mine).flatMap((row) => pageFromDocument(row, user.principal) ?? []);

  // Order by the last edit, so a date in the future does not hold the first place.
  const drafts = [...stories, ...pages]
    .filter(({ summary }) => ["draft", "approved", "scheduled"].includes(summary.status))
    .sort(({ summary: left }, { summary: right }) => time(right.updatedAt) - time(left.updatedAt))
    .slice(0, limit)
    .map(({ summary, stored, needsPublisher }) => {
      const isScheduled = summary.status === "scheduled" && summary.publishAt;
      return {
        id: summary.id,
        kind: summary.kind,
        title: summary.title,
        state: isScheduled ? "scheduled" : summary.status === "approved" ? "approved" : "draft",
        at: isScheduled ? summary.publishAt : (summary.updatedAt ?? null),
        // The scheduler made it a draft again. This stays until the story is published or gets a new time.
        ...(isoString(stored.scheduledPublishFailure?.failedAt)
          ? {
              scheduleFailedAt: stored.scheduledPublishFailure.failedAt,
              ...(isoString(stored.scheduledPublishFailure.plannedFor)
                ? { schedulePlannedFor: stored.scheduledPublishFailure.plannedFor }
                : {}),
              // A sentence for the editor, which the editor screen shows too.
              scheduleFailedReason: plainReason(stored.scheduledPublishFailure.reason),
              ...(needsPublisher ? { needsPublisher } : {}),
            }
          : {}),
      };
    });

  const out = stories
    .filter(isPublished)
    .sort((left, right) => time(right.stored.published.publishedAt) - time(left.stored.published.publishedAt));
  const queueIds = [
    ...new Set(
      out.flatMap(({ summary }) =>
        summary.publicUpdatePending && summary.publicBuildQueueId ? [summary.publicBuildQueueId] : [],
      ),
    ),
  ].slice(0, PUBLICATION_CHECKS);
  const queues = new Map(
    queueIds.length
      ? (
          await firestore.getAll(...queueIds.map((id) => firestore.collection("cmsPublishQueue").doc(id)), {
            fieldMask: ["status"],
          })
        ).flatMap((row) => (row.exists ? [[row.id, row.data()]] : []))
      : [],
  );
  const contractFor = postRouteContracts({ firestore, transaction: undefined });
  const published = await Promise.all(out.map((story) => publishedRow(story, { queues, contractFor })));
  // A failed story keeps a first place until it is on the site, whatever its age. Only two do, so
  // that old failures do not hide new stories; Home can open the others.
  const shown = shownRows(published, Date.parse(now), { places: FAILED_STORIES_FIRST, limit });
  const moreNotLive = published.filter((row) => row.state === "not_live" && !shown.includes(row)).sort(newestFirst);
  return { drafts, published: shown, ...(moreNotLive.length ? { moreNotLive } : {}) };
}

async function readYourWork({
  firestore,
  user,
  hiddenPostId,
  registryFn = require("./media-source-runtime").runtimeRegistry,
  isApprovedActiveAccountFn = require("./active-account").isApprovedActiveAccount,
  now = new Date().toISOString(),
  // Home shows a few rows. The staff email (staff-notices.js) needs each problem.
  limit = ROWS_PER_GROUP,
  log = console,
}) {
  const [files, stories] = await Promise.allSettled([
    readFiles({ firestore, user, registryFn, isApprovedActiveAccountFn, now, limit, log }),
    readStories({ firestore, user, hiddenPostId, now, limit }),
  ]);
  if (files.status === "rejected") log.error("Your work could not read files", files.reason);
  if (stories.status === "rejected") log.error("Your work could not read stories", stories.reason);
  const read = stories.status === "fulfilled" ? stories.value : null;
  // null means "could not be read". An empty list means there is nothing.
  return {
    files: files.status === "fulfilled" ? files.value : null,
    drafts: read ? read.drafts : null,
    published: read ? read.published : null,
    // The stories that are not live and had no place above. Left out when there are none.
    ...(read?.moreNotLive ? { moreNotLive: read.moreNotLive } : {}),
  };
}

module.exports = {
  readYourWork,
  ROWS_PER_GROUP,
  STORY_FIELDS,
  openUploadRows,
  publicationRow,
  storyOwner,
  transcriptState,
};
