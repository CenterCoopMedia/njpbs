"use strict";

// What a person gets by email about their own work and from colleagues (#2107).
//
// - "needs_me" is the default: my story did not go live, my upload failed, my transcript failed.
// - "everything" adds news that needs nothing from the person: finished work and colleague alerts.
// - "urgent" is only a story that did not go live.
// - A person who turned on email for media alerts before this choice existed keeps it: "everything".

const { defineString } = require("firebase-functions/params");

// The account IDs that get this email and see the choice, with commas between them. Empty means
// nobody. This is the only lock: delete when the new default is on for all staff.
const STAFF_EMAIL_ACCOUNTS = defineString("CMS_STAFF_EMAIL_ACCOUNTS", { default: "" });

const DEFAULT_LEVEL = "needs_me";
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
  transcript_ready: NEWS,
  uploaded: NEWS,
  colleague: NEWS,
};

function namedStaffAccounts() {
  // config-input: CMS_STAFF_EMAIL_ACCOUNTS
  const value = process.env.CMS_STAFF_EMAIL_ACCOUNTS ?? STAFF_EMAIL_ACCOUNTS.value();
  return new Set(
    value
      .split(",")
      .map((uid) => uid.trim())
      .filter(Boolean),
  );
}

function staffEmailLevel(profile) {
  const level = profile?.preferences?.staffEmail?.level;
  if (level === "needs_me" || level === "everything" || level === "urgent") return level;
  return profile?.preferences?.mediaAlerts?.email === true ? "everything" : DEFAULT_LEVEL;
}

const emailsKind = (profile, kind) => KIND_LEVELS[kind].includes(staffEmailLevel(profile));

module.exports = { KIND_LEVELS, emailsKind, namedStaffAccounts, staffEmailLevel };
