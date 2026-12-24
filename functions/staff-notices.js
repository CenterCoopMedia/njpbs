"use strict";

// Emails a person about their own work, and about what colleagues did (#2107).
//
// - One job runs every ten minutes. From midnight to 7:00 AM ET it sends only urgent notices, which
//   are about stories that readers cannot find. The rest waits for the 7:00 AM run. That run reads the
//   state again, so a problem that was solved by then sends nothing.
// - Everything that is due for a person goes in one email.
// - The rules read the same rows as "Your work" on Home, so the email and Home say the same.
// - `staffNotices` holds one record for each problem. A record is written before the email goes, so a
//   run that stops halfway loses one email and never sends it twice. A known refusal opens it again.
// - The run reads the work of each named account. When the lock goes, it reads each active account.

const { randomUUID } = require("node:crypto");
const logger = require("firebase-functions/logger");
const { FieldValue } = require("firebase-admin/firestore");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { db } = require("./lib/firebase");
const { readAlertForEmail } = require("./lib/media-alerts");
const { njpbsEmailLogoAttachment } = require("./lib/njpbs-email-brand");
const { principalFromStoredUserDoc } = require("./lib/principal");
const { PUBLISHING_STATUS_PATH } = require("./lib/publishing-status");
const { emailsKind, isUrgent, namedStaffAccounts } = require("./lib/staff-email-choice");
const { publishedBlockResourceError } = require("./lib/published-resource-check");
const { inQuietHours, withReason, workNotices } = require("./lib/staff-notices");
const {
  MEDIA_ALERT_HEADINGS,
  STAFF_EMAIL_API_TOKEN,
  createCloudflareEmailSender,
  greeting,
  renderEmailHtml,
  renderEmailText,
  staffEmailAdminOrigin,
} = require("./staff-access-email");

const NOTICES_COLLECTION = "staffNotices";
const MAX_ATTEMPTS = 5;
const MAX_WAITING_ALERTS = 100;
const KEEP_MS = 30 * 24 * 60 * 60 * 1000;
const ALREADY_EXISTS = 6;
// "waiting" is a colleague's alert that waits for a run. "retry" is own work after a refused email.
const OPEN_STATES = new Set(["waiting", "retry"]);

const noticeId = (uid, key) => `${uid}--${key}`;
const newRecord = (uid, now) => ({ uid, attempts: 0, createdAt: now, expireAt: new Date(now.getTime() + KEEP_MS) });

/** Keeps a colleague's alert for the next run. The alert itself is read again before the email goes. */
async function holdAlertNotice({ firestore, uid, alertId, now }) {
  try {
    await firestore
      .collection(NOTICES_COLLECTION)
      .doc(noticeId(uid, `alert-${alertId}`))
      .create({ ...newRecord(uid, now), alertId, state: "waiting" });
  } catch (error) {
    if (error?.code !== ALREADY_EXISTS) throw error;
  }
  return { state: "waiting" };
}

/** The email header already says "Your work", so the card says what the title below it names. */
function cardTitle({ kind, titleLabel }) {
  if (isUrgent(kind)) return "Your story";
  return titleLabel === "Collection" ? "The collection" : "The file";
}

function renderStaffNoticeEmail({ displayName, notices, adminOrigin }) {
  const origin = adminOrigin.replace(/\/$/, "");
  const [first] = notices;
  const single = notices.length === 1;
  const problems = notices.filter((notice) => notice.needsMe).length;
  const heading = single
    ? first.heading
    : problems === notices.length
      ? `${problems} things need you`
      : `${notices.length} updates about your work`;
  const content = {
    serviceLabel: "Your work",
    preheader: single ? first.title : notices.map((notice) => notice.heading).join(". "),
    heading,
    paragraphs: [greeting(displayName), single ? first.note : null],
    details: single
      ? [{ label: first.titleLabel ?? "Title", value: first.title }]
      : notices.map((notice) => ({
          label: notice.heading,
          value: notice.title,
          note: notice.note,
          url: `${origin}${notice.path}`,
        })),
    detailsTitle: single ? cardTitle(first) : "What happened",
    ctaLabel: single ? "Open it in Boardwalk" : "Open Home",
    ctaUrl: single ? `${origin}${first.path}` : `${origin}/`,
    closing: { label: "Choose what comes by email", url: `${origin}/account/settings` },
  };
  return {
    subject: single ? `${heading}: ${first.title}` : heading,
    text: renderEmailText(content),
    html: renderEmailHtml(content),
    attachments: [njpbsEmailLogoAttachment()],
  };
}

async function alertNotices({ firestore, uid, profile, waiting, registryFn, authorizeFn }) {
  const notices = [];
  for (const record of waiting) {
    const { alertId } = record.data();
    const alert = await readAlertForEmail({ firestore, uid, alertId, registryFn, authorizeFn, held: true });
    // Turned off, cleared, solved in the meantime, or no longer open to this person.
    if (!alert || !emailsKind(profile, alert.kind)) await record.ref.delete();
    else
      notices.push({
        key: `alert-${alertId}`,
        kind: alert.kind,
        alertId,
        needsMe: alert.kind === "assignment" || alert.kind === "mention",
        heading: MEDIA_ALERT_HEADINGS[alert.kind](alert.byName),
        title: alert.itemName,
        titleLabel: alert.kind === "collection_shared" ? "Collection" : "File",
        path: alert.path,
      });
  }
  return notices;
}

/** The page check names a refused embed in plain words. All other failures stay technical. */
async function explain(firestore, notice) {
  if (notice.kind !== "story_failed") return notice;
  try {
    const story = await firestore.collection("cmsPosts").doc(notice.storyId).get();
    return withReason(notice, publishedBlockResourceError(story.get("published.blocks") ?? [], "/posts/"));
  } catch (error) {
    // The email matters more than its reason.
    logger.warn("The reason of a failed story could not be read", { error: error?.message });
    return notice;
  }
}

/** The problem of this record ended, and this is the next one. */
function isNewProblem(notice, record) {
  if (!record.exists) return false;
  if (notice.startedAt !== undefined) return notice.startedAt > record.get("mailedAt").toMillis();
  return notice.pageFailed === false && notice.liveVersion > record.get("liveVersion");
}

/** Marks what goes into this email, in one step with the end of the problems that are over. */
function claimNotices({ firestore, uid, due, solved, readAt, clock }) {
  const ref = (key) => firestore.collection(NOTICES_COLLECTION).doc(noticeId(uid, key));
  const claimId = randomUUID();
  return firestore.runTransaction(async (transaction) => {
    if (!due.length && !solved.length) return [];
    const records = await transaction.getAll(...[...due.map((notice) => notice.key), ...solved].map(ref));
    const now = clock();
    const claimed = due.flatMap((notice, index) => {
      const record = records[index];
      const isNew = isNewProblem(notice, record);
      if (record.exists && !isNew && !OPEN_STATES.has(record.get("state"))) return [];
      return [{ notice, record, claimId, attempts: isNew ? 1 : (record.get("attempts") ?? 0) + 1 }];
    });
    for (const { notice, record, attempts } of claimed)
      transaction.set(record.ref, {
        ...newRecord(uid, now),
        state: "mailed",
        claimId,
        attempts,
        mailedAt: now,
        // A version whose page failed the check was not live yet. It counts when the check passes later.
        ...(notice.liveVersion === undefined
          ? {}
          : { liveVersion: notice.pageFailed ? notice.liveVersion - 1 : notice.liveVersion }),
      });
    // A run that started later can have mailed a newer failure. What this run read says nothing about it.
    for (const record of records.slice(due.length))
      if (record.exists && record.get("mailedAt").toMillis() < readAt.getTime()) transaction.delete(record.ref);
    return claimed;
  });
}

/** Lets the next run send these again. A record that a later run took in the meantime stays as it is. */
function reopenNotices(firestore, claimed) {
  return firestore.runTransaction(async (transaction) => {
    const records = await transaction.getAll(...claimed.map(({ record }) => record.ref));
    claimed.forEach(({ notice, attempts, claimId }, index) => {
      if (records[index].get("claimId") !== claimId) return;
      transaction.update(records[index].ref, {
        state: attempts >= MAX_ATTEMPTS ? "failed" : notice.alertId ? "waiting" : "retry",
        ...(notice.alertId ? { alertId: notice.alertId } : {}),
      });
    });
  });
}

async function notifyPerson({ firestore, uid, status, clock, sendEmail, adminOrigin, deps }) {
  const now = clock();
  const profile = (await firestore.collection("users").doc(uid).get()).data();
  if (!profile || profile.active === false || !profile.email) return { state: "no_account" };
  const work = await (deps.readYourWorkFn ?? require("./lib/your-work").readYourWork)({
    firestore,
    user: {
      uid,
      // Staff sign in with a verified address.
      emailVerified: true,
      approvedActive: true,
      principal: await principalFromStoredUserDoc(firestore, uid, profile),
    },
    limit: Infinity,
    now: now.toISOString(),
    log: logger,
    ...(deps.registryFn ? { registryFn: deps.registryFn } : {}),
  });
  const { due, solved } = workNotices({ work, status, profile, now });
  if (!inQuietHours(now)) {
    const waiting = await firestore
      .collection(NOTICES_COLLECTION)
      .where("uid", "==", uid)
      .where("state", "==", "waiting")
      .limit(MAX_WAITING_ALERTS)
      .get();
    due.push(...(await alertNotices({ firestore, uid, profile, waiting: waiting.docs, ...deps })));
  }
  const claimed = await claimNotices({ firestore, uid, due, solved, readAt: now, clock });
  if (!claimed.length) return { state: "nothing" };
  const message = renderStaffNoticeEmail({
    displayName: profile.displayName,
    notices: await Promise.all(claimed.map(({ notice }) => explain(firestore, notice))),
    adminOrigin,
  });
  try {
    await sendEmail({ to: profile.email.trim().toLowerCase(), ...message });
    return { state: "sent", notices: claimed.length };
  } catch (error) {
    // Only a refusal that is known to be temporary may go again. An unknown result may have arrived.
    if (error?.kind !== "retryable") return { state: "failed" };
    await reopenNotices(firestore, claimed);
    return { state: "retry" };
  }
}

/** The settings screen shows the choice to the accounts that the server names, without a request. */
async function shareNamedAccounts(firestore, named) {
  const users = firestore.collection("users");
  const marked = await users.where("staffEmailChoice", "==", true).select().get();
  const markedIds = new Set(marked.docs.map((row) => row.id));
  await Promise.all([
    ...marked.docs
      .filter((row) => !named.has(row.id))
      .map((row) => row.ref.update({ staffEmailChoice: FieldValue.delete() })),
    ...[...named]
      .filter((uid) => !markedIds.has(uid))
      .map(async (uid) => {
        const profile = await users.doc(uid).get();
        if (profile.exists) await profile.ref.update({ staffEmailChoice: true });
      }),
  ]);
}

async function sendStaffNotices(deps = {}) {
  const firestore = deps.firestore ?? db;
  const clock = deps.now ?? (() => new Date());
  const named = deps.named ?? namedStaffAccounts();
  await shareNamedAccounts(firestore, named);
  if (!named.size) return {};
  const status = await firestore.doc(PUBLISHING_STATUS_PATH).get();
  const sendEmail = deps.sendEmail ?? createCloudflareEmailSender(deps);
  const adminOrigin = deps.adminOrigin ?? staffEmailAdminOrigin();
  const results = {};
  for (const uid of named) {
    try {
      results[uid] = await notifyPerson({
        firestore,
        uid,
        status: status.data() ?? { failed: {} },
        clock,
        sendEmail,
        adminOrigin,
        deps,
      });
    } catch (error) {
      // One account must not stop the email of the others. The next run tries again.
      logger.error("Staff notices could not be read", { error: error?.message });
      results[uid] = { state: "error" };
    }
  }
  return results;
}

const onStaffNoticeTick = onSchedule(
  {
    schedule: "*/10 * * * *",
    timeZone: "America/New_York",
    timeoutSeconds: 300,
    memory: "512MiB",
    maxInstances: 1,
    retryCount: 0,
    secrets: [STAFF_EMAIL_API_TOKEN],
  },
  async () => {
    const states = Object.values(await sendStaffNotices()).map(({ state }) => state);
    logger.info("Staff notices processed", {
      sent: states.filter((state) => state === "sent").length,
      problems: states.filter((state) => ["failed", "retry", "error"].includes(state)).length,
    });
  },
);

module.exports = { NOTICES_COLLECTION, holdAlertNotice, onStaffNoticeTick, renderStaffNoticeEmail, sendStaffNotices };
