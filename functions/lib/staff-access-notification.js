"use strict";

// Durable alerts that are not staff problem reports. The transaction of the
// event writes one deterministic row.
//
// A new, verified Boardwalk account request needs a person's decision, so it goes
// to the private administrator chat in Telegram: the Firestore trigger makes the
// first attempt, and the existing Telegram scheduler recovers safe retries.
//
// Boardwalk client errors (client-error-report.js), old public video copies that
// cannot go (public-video-withdrawal.js) and publishing problems
// (post-background-alerts.js) need repair work. Nothing sends them. Their row
// starts in its final state, and the fleet coordinator's read-only watch reads it.

const { db } = require("./firebase");

const STAFF_ACCESS_NOTIFICATION_COLLECTION = "staffAccessNotificationOutbox";
const MAX_ATTEMPTS = 5;
const LEASE_MILLIS = 2 * 60 * 1_000;
const BATCH_SIZE = 25;
const MAX_ALERT_PLACES = 5;
const MAX_ALERT_TEXT = 4_000;
const FOR_COORDINATOR = "for_coordinator";

function notificationId(uid, requestVersion) {
  return `${uid}--${requestVersion}--pending`;
}

function timestampMillis(value) {
  if (typeof value?.toMillis === "function") return value.toMillis();
  if (value instanceof Date) return value.getTime();
  if (typeof value === "string") return Date.parse(value);
  if (typeof value === "number") return value;
  return Number.NaN;
}

function plainText(value, maxLength) {
  const normalized = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, maxLength - 1).trimEnd()}…`;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function escapeHtmlBounded(value, maxBytes) {
  let result = "";
  for (const character of String(value ?? "")) {
    const encoded = escapeHtml(character);
    if (Buffer.byteLength(`${result}${encoded}…`, "utf8") > maxBytes) {
      return `${result}…`;
    }
    result += encoded;
  }
  return result;
}

function validRequest(row) {
  return (
    row?.eventType === "request_pending" &&
    typeof row.uid === "string" &&
    row.uid.length > 0 &&
    row.uid.length <= 1_500 &&
    !row.uid.includes("/") &&
    Number.isInteger(row.requestVersion) &&
    row.requestVersion > 0 &&
    row.requestVersion <= Number.MAX_SAFE_INTEGER &&
    plainText(row.email, 255).length > 0 &&
    plainText(row.reason, 500).length >= 5 &&
    plainText(row.reference, 100).length > 0
  );
}

function validClientErrorAlert(row) {
  return (
    row?.eventType === "client_error" &&
    ["new", "spreading"].includes(row.reason) &&
    /^[0-9a-f]{32}$/.test(row.fingerprint ?? "") &&
    plainText(row.message, 500).length > 0 &&
    Number.isSafeInteger(row.count) &&
    row.count > 0 &&
    Number.isSafeInteger(row.userCount) &&
    row.userCount > 0
  );
}

function validPublicVideoCopyAlert(row) {
  return (
    row?.eventType === "public_video_copy" &&
    ["linked", "failing"].includes(row.reason) &&
    /^[A-Za-z0-9_-]{1,128}$/.test(row.assetId ?? "") &&
    Array.isArray(row.places) &&
    (row.reason === "failing" ? plainText(row.stage, 40).length > 0 : row.places.length > 0)
  );
}

/** The final state of an alert that the fleet coordinator reads. */
function forCoordinator(now) {
  return { state: FOR_COORDINATOR, createdAt: now, updatedAt: now };
}

/** An alert that Telegram delivers starts with this state. */
function pendingDelivery(now) {
  return {
    state: "pending",
    attemptCount: 0,
    nextAttemptAt: now,
    leaseUntil: null,
    telegramChatId: null,
    telegramMessageId: null,
    lastError: null,
    createdAt: now,
    updatedAt: now,
  };
}

/** `key` names the copy or the run of failures. The caller queues each key once. */
function queuePublicVideoCopyAlert(transaction, firestore, { reason, assetId, key, stage = null, places = [] }, now) {
  const row = {
    eventType: "public_video_copy",
    reason,
    assetId,
    stage,
    places: places
      .slice(0, MAX_ALERT_PLACES)
      .map(({ path, title }) => ({ path: plainText(path, 300), title: plainText(title, 120) || null })),
    placeCount: places.length,
  };
  if (!validPublicVideoCopyAlert(row)) throw new Error("A valid public video copy alert is required");
  const id = `public-video-copy--${key}--${reason}`;
  transaction.set(firestore.collection(STAFF_ACCESS_NOTIFICATION_COLLECTION).doc(id), {
    ...row,
    ...forCoordinator(now),
  });
  return id;
}

/** Resolves when the row is stored. The caller keeps each problem to one alert, and tries again after a failure. */
async function queuePublishingAlert(firestore, text, now = new Date()) {
  const message = plainText(text, MAX_ALERT_TEXT);
  if (!message) throw new Error("A publishing alert needs a text");
  const row = { eventType: "publishing", message, ...forCoordinator(now) };
  const ref = await firestore.collection(STAFF_ACCESS_NOTIFICATION_COLLECTION).add(row);
  return ref.id;
}

// One row per fingerprint and reason, so a repeated intake cannot alert twice. A group alerts
// again when a later outage spreads (functions/client-error-report.js), so each spread alert
// gets its own row instead of overwriting one that was already read.
function queueClientErrorAlert(transaction, firestore, alert, now = new Date()) {
  const row = {
    eventType: "client_error",
    reason: alert.reason,
    fingerprint: alert.fingerprint,
    kind: plainText(alert.kind, 40),
    message: plainText(alert.message, 500),
    route: plainText(alert.route, 200) || null,
    build: plainText(alert.build, 64) || null,
    status: Number.isSafeInteger(alert.status) ? alert.status : null,
    path: plainText(alert.path, 300) || null,
    stackTop: plainText(alert.stackTop, 600) || null,
    count: alert.count,
    userCount: alert.userCount,
    recentUserCount: alert.recentUserCount ?? null,
  };
  if (!validClientErrorAlert(row)) throw new Error("A valid client error alert is required");
  const id = `client-error--${row.fingerprint}--${row.reason}${row.reason === "spreading" ? `--${now.getTime()}` : ""}`;
  transaction.set(firestore.collection(STAFF_ACCESS_NOTIFICATION_COLLECTION).doc(id), {
    ...row,
    ...forCoordinator(now),
  });
  return id;
}

function queueStaffAccessNotification(transaction, firestore, request, now = new Date()) {
  if (!validRequest({ ...request, eventType: "request_pending" })) {
    throw new Error("A valid pending staff access request is required");
  }
  const id = notificationId(request.uid, request.requestVersion);
  const ref = firestore.collection(STAFF_ACCESS_NOTIFICATION_COLLECTION).doc(id);
  transaction.set(ref, {
    eventType: "request_pending",
    uid: request.uid,
    requestVersion: request.requestVersion,
    email: plainText(request.email, 255).toLowerCase(),
    displayName: plainText(request.displayName, 120) || null,
    reason: plainText(request.reason, 500),
    reference: plainText(request.reference, 100),
    requestedAt: request.requestedAt ?? now,
    ...pendingDelivery(now),
  });
  return id;
}

function reviewUrl(origin = "https://admin.njpbs.org") {
  return `${origin.replace(/\/$/, "")}/staff-access#staff-request-heading`;
}

function renderStaffAccessTelegram(row, origin) {
  const name = plainText(row.displayName, 120);
  const email = plainText(row.email, 255);
  const reason = plainText(row.reason, 500);
  const reference = plainText(row.reference, 100);
  const url = reviewUrl(origin);
  const applicant = name ? `${name} (${email})` : email;
  const text = [
    "<b>New Boardwalk account request</b>",
    "",
    `<b>Applicant</b> ${escapeHtmlBounded(applicant, 720)}`,
    `<b>Reason</b> ${escapeHtmlBounded(reason, 2_400)}`,
    `<b>Reference</b> <code>${escapeHtmlBounded(reference, 200)}</code>`,
    "",
    "Review and decide this request in Boardwalk.",
  ].join("\n");
  return {
    text,
    keyboard: {
      inline_keyboard: [[{ text: "Review request", url }]],
    },
  };
}

async function claimStaffAccessNotification(firestore, id, now = new Date()) {
  const ref = firestore.collection(STAFF_ACCESS_NOTIFICATION_COLLECTION).doc(id);
  return firestore.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists) return null;
    const row = snapshot.data();
    if (row.state !== "pending") return null;
    if (timestampMillis(row.nextAttemptAt) > now.getTime()) return null;
    if (!validRequest(row)) {
      transaction.update(ref, {
        state: "terminal_failed",
        nextAttemptAt: null,
        leaseUntil: null,
        lastError: "invalid_request",
        updatedAt: now,
      });
      return { state: "terminal_failed" };
    }
    const attemptCount = Number(row.attemptCount || 0) + 1;
    transaction.update(ref, {
      state: "sending",
      attemptCount,
      leaseUntil: new Date(now.getTime() + LEASE_MILLIS),
      lastError: null,
      updatedAt: now,
    });
    return { id, ref, ...row, attemptCount };
  });
}

async function settleNotificationSuccess(row, receipt, deps = {}) {
  const firestore = deps.firestore ?? db;
  const now = deps.now ?? (() => new Date());
  const at = now();
  await firestore.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(row.ref);
    if (!snapshot.exists || snapshot.data().state !== "sending") return;
    transaction.update(row.ref, {
      state: "delivered",
      leaseUntil: null,
      nextAttemptAt: null,
      telegramChatId: String(receipt.chatId),
      telegramMessageId: String(receipt.messageId),
      lastError: null,
      deliveredAt: at,
      updatedAt: at,
    });
  });
}

async function settleNotificationFailure(row, error, deps = {}) {
  const firestore = deps.firestore ?? db;
  const now = deps.now ?? (() => new Date());
  const at = now();
  const retryable = error?.kind === "retryable";
  const ambiguous = error?.kind !== "terminal" && !retryable;
  const canRetry = retryable && row.attemptCount < MAX_ATTEMPTS;
  const state = ambiguous ? "unknown" : canRetry ? "pending" : "terminal_failed";
  const nextAttemptAt = canRetry ? new Date(at.getTime() + 2 ** Math.max(0, row.attemptCount - 1) * 60 * 1_000) : null;
  const safeError = `${error?.kind || "ambiguous"}${error?.status ? ` (${error.status})` : ""}`;
  await firestore.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(row.ref);
    if (!snapshot.exists || snapshot.data().state !== "sending") return;
    transaction.update(row.ref, {
      state,
      leaseUntil: null,
      nextAttemptAt,
      lastError: safeError,
      updatedAt: at,
    });
  });
  return state;
}

async function deliverStaffAccessNotification(id, deps = {}) {
  const firestore = deps.firestore ?? db;
  const now = deps.now ?? (() => new Date());
  const row = await claimStaffAccessNotification(firestore, id, now());
  if (!row) return { state: "skipped" };
  if (row.state === "terminal_failed") return { state: row.state };
  try {
    const chatId = String(deps.chatId ?? "").trim();
    if (!/^[1-9][0-9]{0,19}$/.test(chatId)) {
      const error = new Error("The private administrator chat is not configured");
      error.kind = "retryable";
      throw error;
    }
    if (!deps.telegramClient?.sendMessage) {
      const error = new Error("Telegram delivery is not configured");
      error.kind = "retryable";
      throw error;
    }
    const rendered = renderStaffAccessTelegram(row, deps.adminOrigin);
    const message = await deps.telegramClient.sendMessage(chatId, rendered.text, rendered.keyboard);
    if (!message || !Number.isSafeInteger(Number(message.message_id))) {
      const error = new Error("Telegram returned an invalid receipt");
      error.kind = "ambiguous";
      throw error;
    }
    await settleNotificationSuccess(
      row,
      {
        chatId: message.chat?.id ?? chatId,
        messageId: message.message_id,
      },
      { firestore, now },
    );
    return { state: "delivered" };
  } catch (error) {
    return {
      state: await settleNotificationFailure(row, error, { firestore, now }),
    };
  }
}

// The rows the delivery work takes: expired sends to settle and pending rows that are due.
function dueStaffAccessNotificationQueries(firestore, at) {
  const rows = firestore.collection(STAFF_ACCESS_NOTIFICATION_COLLECTION);
  return {
    expired: rows.where("state", "==", "sending").where("leaseUntil", "<=", at).orderBy("leaseUntil", "asc"),
    pending: rows.where("state", "==", "pending").where("nextAttemptAt", "<=", at).orderBy("nextAttemptAt", "asc"),
  };
}

async function recoverExpiredStaffAccessNotifications(deps = {}) {
  const firestore = deps.firestore ?? db;
  const now = deps.now ?? (() => new Date());
  const at = now();
  const snapshot = await dueStaffAccessNotificationQueries(firestore, at).expired.limit(BATCH_SIZE).get();
  const results = [];
  for (const document of snapshot.docs) {
    const state = await firestore.runTransaction(async (transaction) => {
      const current = await transaction.get(document.ref);
      if (!current.exists) return "skipped";
      const row = current.data();
      if (row.state !== "sending" || timestampMillis(row.leaseUntil) > at.getTime()) {
        return "skipped";
      }
      // The process may have stopped after Telegram accepted the message. Do
      // not send again when the result is ambiguous.
      transaction.update(document.ref, {
        state: "unknown",
        leaseUntil: null,
        nextAttemptAt: null,
        lastError: "ambiguous_expired_lease",
        updatedAt: at,
      });
      return "unknown";
    });
    results.push({ state });
  }
  return results;
}

async function processPendingStaffAccessNotifications(deps = {}) {
  const firestore = deps.firestore ?? db;
  const now = deps.now ?? (() => new Date());
  const snapshot = await dueStaffAccessNotificationQueries(firestore, now()).pending.limit(BATCH_SIZE).get();
  const results = [];
  for (const document of snapshot.docs) {
    results.push(await deliverStaffAccessNotification(document.id, deps));
  }
  return results;
}

module.exports = {
  BATCH_SIZE,
  FOR_COORDINATOR,
  dueStaffAccessNotificationQueries,
  LEASE_MILLIS,
  MAX_ATTEMPTS,
  STAFF_ACCESS_NOTIFICATION_COLLECTION,
  claimStaffAccessNotification,
  deliverStaffAccessNotification,
  notificationId,
  processPendingStaffAccessNotifications,
  queueClientErrorAlert,
  queuePublishingAlert,
  queuePublicVideoCopyAlert,
  queueStaffAccessNotification,
  recoverExpiredStaffAccessNotifications,
  renderStaffAccessTelegram,
  reviewUrl,
  settleNotificationFailure,
  settleNotificationSuccess,
};
