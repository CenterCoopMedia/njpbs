"use strict";

// Boardwalk sends one compact report when a staff session hits an uncaught error, a route crash, a
// failed app file, or a failed guide request (admin/src/lib/client-error-reports.ts). Reports group
// by fingerprint: build, kind, message, route, and the status and path of a failed file. A new
// fingerprint raises one alert for the fleet coordinator, and a fingerprint that 2 or more staff
// hit within 10 minutes raises one more (lib/staff-access-notification.js). A lost connection on a
// staff device raises no new-fingerprint alert: all such reports for one build share a group, and
// it alerts only when 2 or more staff hit it within the window, which means an outage. Staff never
// see these alerts.
//
// The client redacts every text field with the console-capture redaction before it sends it.

const { createHash } = require("node:crypto");
const logger = require("firebase-functions/logger");
const { cmsOnRequest } = require("./lib/cms-edge");
const { db } = require("./lib/firebase");
const { requirePrincipal, verifyAppCheckToken, AuthError, ForbiddenError } = require("./lib/auth");
const { deploymentEnvironment } = require("./lib/admin-status-revision");
const { queueClientErrorAlert } = require("./lib/staff-access-notification");

const CLIENT_ERROR_GROUPS = "clientErrorGroups";
const KINDS = new Set(["window_error", "unhandled_rejection", "route_crash", "asset_load", "request_failed"]);
const FIELDS = new Set(["kind", "message", "stack", "route", "status", "path", "build"]);
const SPREAD_WINDOW_MS = 10 * 60 * 1_000;
// Boardwalk sends a repeat of the same error at most once a minute (REPORT_WINDOW_MS in
// admin/src/lib/client-error-reports.ts), so a person's latest hit can be up to a minute newer
// than their last report. Counting that minute keeps a 10-minute spread from going unseen.
const CLIENT_REPEAT_WINDOW_MS = 60 * 1_000;
const SPREAD_STAFF = 2;
// The messages a browser or the Firebase SDK gives when the device loses its connection
// (Chromium, Firefox and Safari fetch, Firebase Auth, Firestore). A failed page file load is not
// here: the client already sorts release-removed files from real faults (admin/src/lib/page-file-load.ts).
const CONNECTION_LOST =
  /auth\/network-request-failed|failed to fetch(?! dynamically)|networkerror when attempting to fetch|^typeerror: load failed|client is offline/i;
// Bounds the group document. Boardwalk has far fewer staff than this.
const MAX_TRACKED_STAFF = 100;

class ClientErrorRequestError extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
  }
}

function boundedText(value, maxLength, { required = false } = {}) {
  if (value === undefined || value === null || value === "") {
    if (required) throw new ClientErrorRequestError("The error report is incomplete.");
    return null;
  }
  if (typeof value !== "string") throw new ClientErrorRequestError("The error report is invalid.");
  const text = value.trim();
  if (required && !text) throw new ClientErrorRequestError("The error report is incomplete.");
  return text.slice(0, maxLength) || null;
}

function parseClientError(body) {
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((key) => !FIELDS.has(key))) {
    throw new ClientErrorRequestError("The error report is invalid.");
  }
  if (!KINDS.has(body.kind)) throw new ClientErrorRequestError("The error report is invalid.");
  const status = body.status ?? null;
  if (status !== null && !(Number.isInteger(status) && status >= 400 && status <= 599)) {
    throw new ClientErrorRequestError("The error report is invalid.");
  }
  const route = boundedText(body.route, 200);
  const path = boundedText(body.path, 300);
  if ((route && !route.startsWith("/")) || (path && !path.startsWith("/"))) {
    throw new ClientErrorRequestError("The error report is invalid.");
  }
  const stack = boundedText(body.stack, 1_500);
  return {
    kind: body.kind,
    message: boundedText(body.message, 500, { required: true }),
    stackTop: stack ? stack.split("\n").slice(0, 4).join("\n") : null,
    route,
    status,
    path,
    build: boundedText(body.build, 64),
  };
}

// IDs in a route or message would split one fault into a group per record.
function routeShape(route) {
  return (route ?? "")
    .split("/")
    .map((segment) =>
      /^\d+$/.test(segment) || /^[0-9a-f-]{8,}$/i.test(segment) || (segment.length >= 20 && /\d/.test(segment))
        ? ":id"
        : segment,
    )
    .join("/");
}

// A lost connection groups by build only: an outage reaches staff on any route and in any
// browser, and the 2-staff alert must count them together.
function fingerprintFor(report) {
  const message = report.message.replace(/\d+/g, "#");
  const parts = CONNECTION_LOST.test(report.message)
    ? [report.build ?? "", "connection_lost"]
    : [report.build ?? "", report.kind, message, routeShape(report.route), report.status ?? "", report.path ?? ""];
  return createHash("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 32);
}

function staffKey(uid) {
  return createHash("sha256").update(`client-error-staff\u0000${uid}`).digest("hex").slice(0, 16);
}

/** Records one report and queues at most one alert for each reason. */
async function recordClientError({ firestore, report, uid, now, queueAlerts }) {
  const fingerprint = fingerprintFor(report);
  const ref = firestore.collection(CLIENT_ERROR_GROUPS).doc(fingerprint);
  const staff = staffKey(uid);
  return firestore.runTransaction(async (transaction) => {
    const current = (await transaction.get(ref)).data();
    const at = now.getTime();
    const staffKeys = current?.staffKeys ?? [];
    const nextStaff =
      staffKeys.includes(staff) || staffKeys.length >= MAX_TRACKED_STAFF ? staffKeys : [...staffKeys, staff];
    const inWindow = (entry) => at - entry.at < SPREAD_WINDOW_MS + CLIENT_REPEAT_WINDOW_MS;
    // A group with no hit inside the window has gone quiet: its last spread has ended, so the
    // next spread is a new outage and alerts again.
    const quiet = !(current?.recent ?? []).some(inWindow);
    const recent = [
      ...(current?.recent ?? []).filter((entry) => entry.staff !== staff && inWindow(entry)),
      { staff, at },
    ];
    const recentStaff = recent.length;
    const count = (current?.count ?? 0) + 1;
    const reason = !current
      ? CONNECTION_LOST.test(report.message)
        ? null
        : "new"
      : (quiet || !current.spreadAlertedAt) && recentStaff >= SPREAD_STAFF
        ? "spreading"
        : null;
    transaction.set(
      ref,
      {
        ...(current ? {} : { ...report, fingerprint, firstSeenAt: now }),
        count,
        staffKeys: nextStaff,
        userCount: nextStaff.length,
        recent,
        lastSeenAt: now,
        ...(reason === "spreading"
          ? { spreadAlertedAt: now }
          : quiet && current?.spreadAlertedAt
            ? { spreadAlertedAt: null }
            : {}),
      },
      { merge: true },
    );
    if (reason && queueAlerts) {
      queueClientErrorAlert(
        transaction,
        firestore,
        {
          ...(current ?? report),
          reason,
          fingerprint,
          count,
          userCount: nextStaff.length,
          recentUserCount: recentStaff,
        },
        now,
      );
    }
    return { fingerprint, count, alerted: Boolean(reason && queueAlerts) };
  });
}

function createCmsReportClientErrorHandler(deps = {}) {
  const firestore = deps.firestore ?? db;
  const requirePrincipalFn = deps.requirePrincipalFn ?? requirePrincipal;
  const verifyAppCheckFn = deps.verifyAppCheckFn ?? verifyAppCheckToken;
  const environmentFn = deps.deploymentEnvironment ?? deploymentEnvironment;
  return async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    try {
      if (req.method !== "POST") {
        res.set("Allow", "POST");
        res.status(405).json({ error: "Method not allowed" });
        return;
      }
      await verifyAppCheckFn(req.headers?.["x-firebase-appcheck"]);
      const actor = await requirePrincipalFn(req, { includeAccountStatus: true });
      if (actor.emailVerified !== true || actor.approvedActive !== true) {
        throw new ForbiddenError("An active, verified staff account is required");
      }
      const report = parseClientError(req.body);
      const result = await recordClientError({
        firestore,
        report,
        uid: actor.uid,
        now: deps.now?.() ?? new Date(),
        queueAlerts: environmentFn() !== "development",
      });
      res.status(200).json({ success: true, fingerprint: result.fingerprint });
    } catch (error) {
      const status =
        error instanceof AuthError
          ? 401
          : error instanceof ForbiddenError
            ? 403
            : error instanceof ClientErrorRequestError
              ? 400
              : 500;
      if (status === 500) (deps.log ?? logger).error("cmsReportClientError failed", { code: error?.code ?? null });
      res.status(status).json({ error: status === 500 ? "The error report was not recorded." : error.message });
    }
  };
}

const cmsReportClientError = cmsOnRequest({ cors: true }, createCmsReportClientErrorHandler());

module.exports = {
  CLIENT_ERROR_GROUPS,
  cmsReportClientError,
  createCmsReportClientErrorHandler,
  fingerprintFor,
  parseClientError,
  recordClientError,
};
