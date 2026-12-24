"use strict";

// What a person gets by email about their own work and from colleagues (#2107).
//
// - "needs_me" is the default: my story did not go live, my upload or transcript failed, or a
//   colleague waits for me (an assigned comment or a mention).
// - "everything" adds news that needs nothing from the person: finished work, replies, resolved
//   comments and shared collections.
// - "urgent" is only a story that did not go live, or one that publishing holds back.
// - "none" stops all of it, also urgent email. Home still shows the work.
// - Urgent email also comes at night, because the person who publishes then is awake. All other email
//   waits for the morning.
// - A person who turned on email for media alerts before this choice existed keeps it: "everything".

const DEFAULT_LEVEL = "needs_me";
const LEVELS = new Set(["needs_me", "everything", "urgent", "none"]);
const URGENT = ["urgent", "needs_me", "everything"];
const NEEDS_ME = ["needs_me", "everything"];
const NEWS = ["everything"];
const KIND_LEVELS = {
  story_failed: URGENT,
  story_late: URGENT,
  schedule_failed: URGENT,
  publishing_down: URGENT,
  upload_failed: NEEDS_ME,
  transcript_failed: NEEDS_ME,
  assignment: NEEDS_ME,
  mention: NEEDS_ME,
  transcript_ready: NEWS,
  uploaded: NEWS,
  reply: NEWS,
  resolved: NEWS,
  reopened: NEWS,
  collection_shared: NEWS,
};

function staffEmailLevel(profile) {
  const level = profile?.preferences?.staffEmail?.level;
  if (LEVELS.has(level)) return level;
  return profile?.preferences?.mediaAlerts?.email === true ? "everything" : DEFAULT_LEVEL;
}

const emailsKind = (profile, kind) => Boolean(KIND_LEVELS[kind]?.includes(staffEmailLevel(profile)));

/** A problem or a waiting colleague. The other kinds are news. */
const needsPerson = (kind) => KIND_LEVELS[kind] !== NEWS;

const isUrgent = (kind) => KIND_LEVELS[kind] === URGENT;

module.exports = { isUrgent, needsPerson, emailsKind, staffEmailLevel };
