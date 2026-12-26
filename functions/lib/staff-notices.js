"use strict";

// Turns the rows of "Your work" into notices for email (#2107). It reads nothing and sends nothing.
//
// - `key` names the problem and not the attempt, so a retry that fails again is the same problem.
// - `solved` lists the problems that are over. The next failure of that story is a new problem.
// - A problem can end and start again between two runs. For a story, a higher `liveVersion` than at the
//   failure before shows that. For publishing, a start after the last email shows it.

const { emailsKind } = require("./staff-email-choice");

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
// Older problems were there before this email, or the person knows them from Home.
const PROBLEM_WINDOW_MS = 48 * HOUR_MS;
// More than a day, because some news is found only by the first run after 7:00 AM. A video that finished
// during that run waits for the next morning.
const NEWS_WINDOW_MS = 26 * HOUR_MS;
// A stopped upload is often started again at once, while the person looks at it.
const UPLOAD_GRACE_MS = 10 * MINUTE_MS;
// Normal publishing and its automatic retries end well before this.
const STORY_LATE_MS = 30 * MINUTE_MS;
// The same limit as the line on every screen (admin/src/lib/publishing-status.ts).
const STATUS_STALE_MS = 12 * MINUTE_MS;

const SEE_WHY = "Open the story to see why, and";
/** The next step, also for a person who sees the failure but cannot publish. */
const publishStep = (row, step) => (row.needsPublisher ? `ask a person with publish access to ${step}` : step);

const clock = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const stationHour = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  hour: "2-digit",
  hourCycle: "h23",
});
const stationTime = (value) => `${clock.format(new Date(value))} ET`;
const stationDate = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" });
/** The date in New Jersey, as 2026-12-24. */
const stationDay = (now) => stationDate.format(now);
const inQuietHours = (now) => Number(stationHour.format(now)) < 7;

const storyPath = (row) => `/content/${row.kind === "page" ? "pages" : row.kind}/${encodeURIComponent(row.id)}/edit`;
const videosPath = (row) => `/media/videos/${encodeURIComponent(row.sourceId)}`;
const videoPath = (row) => `${videosPath(row)}?asset=${encodeURIComponent(row.id)}`;

function storyNotice(row, nowMs) {
  const key = `story-${row.id}`;
  const what = row.update ? "update" : "story";
  const item = {
    key,
    storyId: row.id,
    liveVersion: row.liveVersion,
    pageFailed: row.pageFailed === true,
    title: row.title,
    path: storyPath(row),
    at: row.at,
    needsMe: true,
  };
  if (row.fault) {
    return {
      ...item,
      kind: "story_failed",
      heading: `Your ${what} did not go live`,
      note: `${row.update ? "The site still shows the earlier version. " : ""}${SEE_WHY} ${publishStep(row, "publish it again.")}`,
    };
  }
  if (nowMs - Date.parse(row.at) < STORY_LATE_MS) return null;
  return {
    ...item,
    kind: "story_late",
    heading: `Your ${what} is not live yet`,
    note: `It was sent ${stationTime(row.at)}, and the site does not show it yet. Open the story to see its state.`,
  };
}

function publishingFailures(status, nowMs) {
  return Object.values(status?.failed ?? {}).filter((page) => nowMs - page.checkedAt < STATUS_STALE_MS);
}

function storyNotices({ drafts, published, status, nowMs }) {
  /** @type {any[]} */
  const due = [];
  const solved = [];
  for (const row of drafts ?? []) {
    if (!row.scheduleFailedAt) continue;
    const what = row.kind === "page" ? "page" : "story";
    const next = publishStep(row, "publish it or choose a new time.");
    due.push({
      // Each planned time fails once, and a new time is a new plan.
      key: `${row.kind === "page" ? "page-schedule" : "schedule"}-${row.id}-${Date.parse(row.scheduleFailedAt)}`,
      kind: "schedule_failed",
      heading: `Your scheduled ${what} did not go live`,
      what,
      title: row.title,
      note: row.scheduleFailedReason
        ? `${row.scheduleFailedReason} It is a draft again. Open it, then ${next}`
        : `It is a draft again. Open it to see why. Then ${next}`,
      path: storyPath(row),
      at: row.scheduleFailedAt,
      needsMe: true,
    });
  }
  const failures = publishingFailures(status, nowMs);
  const since = Math.min(...failures.map((page) => page.since));
  const behind = [];
  for (const row of published ?? []) {
    if (row.state === "not_live") due.push(storyNotice(row, nowMs));
    if (row.state === "live") {
      solved.push(`story-${row.id}`);
      // Only Posts are on the homepage and in the story lists.
      if (row.kind === "post" && Date.parse(row.at) >= since) behind.push(row);
    }
  }
  if (behind.length) {
    due.push({
      key: "publishing",
      kind: "publishing_down",
      startedAt: since,
      heading: "Publishing is behind",
      title: behind.length === 1 ? behind[0].title : `${behind[0].title}, and ${behind.length - 1} more`,
      note: "Your story has its own page. The homepage or the story lists do not show it yet. You do not need to publish it again.",
      path: storyPath(behind[0]),
      at: behind[0].at,
      needsMe: true,
    });
  }
  if (status && !Object.keys(status.failed ?? {}).length) solved.push("publishing");
  return { due: due.filter(Boolean), solved };
}

function fileNotices({ files, nowMs }) {
  /** @type {any[]} */
  const due = [];
  const solved = [];
  for (const row of files ?? []) {
    const item = { title: row.title, at: row.at };
    if (row.state === "upload_stopped" && nowMs - Date.parse(row.at) >= UPLOAD_GRACE_MS) {
      due.push({
        ...item,
        key: `upload-${row.id}`,
        kind: "upload_failed",
        heading: "Your upload stopped",
        note: "Choose the same file again in the media library, and the upload continues.",
        path: videosPath(row),
        needsMe: true,
      });
    } else if (row.state === "transcript_failed") {
      due.push({
        ...item,
        key: `transcript-${row.id}`,
        kind: "transcript_failed",
        heading: "Your transcript did not finish",
        note: "Open the video to ask for it again.",
        path: videoPath(row),
        needsMe: true,
      });
    } else if (row.state === "transcript_ready") {
      solved.push(`transcript-${row.id}`);
      due.push({
        ...item,
        key: `ready-${row.id}-${Date.parse(row.at)}`,
        kind: "transcript_ready",
        heading: "Your transcript is ready",
        path: videoPath(row),
      });
    } else if (row.state === "uploaded" && row.kind === "video") {
      // Images finish while the person looks at them.
      due.push({
        ...item,
        key: `uploaded-${row.id}`,
        kind: "uploaded",
        heading: "Your video is uploaded",
        path: videoPath(row),
      });
    }
  }
  return { due, solved };
}

/** Puts the reason in place of "see why" when the page check has it in plain words. */
function withReason(notice, reason) {
  if (!reason) return notice;
  return { ...notice, note: notice.note.replace(SEE_WHY, `${reason} Then`) };
}

/**
 * What this person may get an email about now, and which problems are over. `from` is when staff email
 * started: nothing older goes out.
 */
function workNotices({ work, status, profile, now, from }) {
  const nowMs = now.getTime();
  const stories = storyNotices({ ...work, status, nowMs });
  const files = fileNotices({ files: work.files, nowMs });
  return {
    due: [...stories.due, ...files.due].filter(
      (notice) =>
        emailsKind(profile, notice.kind) &&
        Date.parse(notice.at) >= from.getTime() &&
        nowMs - Date.parse(notice.at) < (notice.needsMe ? PROBLEM_WINDOW_MS : NEWS_WINDOW_MS),
    ),
    solved: [...stories.solved, ...files.solved],
  };
}

module.exports = { inQuietHours, stationDay, withReason, workNotices };
