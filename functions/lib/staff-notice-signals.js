"use strict";

// Finds the people whose work changed since the last run of the staff email job (#2107), so that a run
// does not read the work of all staff.
//
// - It reads what is new for everybody at once: stories published lately, schedules that failed, open
//   uploads and transcripts. The rows and the rules are those of "Your work" and of staff-notices.js.
// - It only says whose work to read. That read decides what goes into the email.
// - It looks back a few hours, and it follows an open transcript until its end. The first run of each
//   morning reads the work of all staff, and so finds what this does not see: a story that fails later
//   than that, a transcript that a colleague asked for, and a finished upload.

const { needsPerson } = require("./staff-email-choice");
const { workNotices } = require("./staff-notices");
const { STORY_FIELDS, openUploadRows, publicationRow, storyOwner, transcriptState } = require("./your-work");

const LOOK_BACK_MS = 6 * 60 * 60 * 1000;
// Every kind of notice, so that the choice of a person is applied only once, where their work is read.
const ALL_KINDS = { preferences: { staffEmail: { level: "everything" } } };

const JOB_FIELDS = ["requestedBy", "phase", "active", "createdAt"];
const OPEN_JOB = "transcript_started";

/** Each job stands alone. Which job counts for a video with more of them is for the read of "Your work". */
function transcriptJob(row) {
  const job = row.data();
  const kind = job.active === true ? OPEN_JOB : transcriptState([job])?.state;
  return [job.requestedBy, "jobs", kind && { id: row.id, kind }];
}

/** Each source gives rows of [account ID, group of "Your work", row], for the kinds of notice it names. */
const SOURCES = [
  {
    kinds: ["story_failed", "story_late", "publishing_down"],
    async read({ firestore, posts, since }) {
      const { docs } = await posts.where("published.publishedAt", ">=", since).get();
      return Promise.all(docs.map(async (row) => [storyOwner(row), "published", await publicationRow(firestore, row)]));
    },
  },
  {
    kinds: ["schedule_failed"],
    async read({ firestore, posts, since }) {
      const failed = (query) => query.where("scheduledPublishFailure.failedAt", ">=", since).get();
      const [stories, pages] = await Promise.all([
        failed(posts),
        failed(firestore.collection("cmsPages").select(...STORY_FIELDS)),
      ]);
      const signal = (row, kind) => [
        storyOwner(row),
        "drafts",
        { id: row.id, kind, scheduleFailedAt: row.get("scheduledPublishFailure.failedAt") },
      ];
      return [...stories.docs.map((row) => signal(row, "post")), ...pages.docs.map((row) => signal(row, "page"))];
    },
  },
  {
    kinds: ["upload_failed"],
    async read({ firestore, now }) {
      const rows = await openUploadRows({ firestore, now: now.toISOString() });
      return rows.map(({ actorUid, ...row }) => [actorUid, "files", row]);
    },
  },
  {
    kinds: ["transcript_failed", "transcript_ready", OPEN_JOB],
    async read({ firestore, since }) {
      const jobs = firestore.collection("mediaSourceTranscriptJobs").select(...JOB_FIELDS);
      // An open job counts at any age, so its end is seen too.
      const [recent, open] = await Promise.all([
        jobs.where("createdAt", ">=", since).get(),
        jobs.where("active", "==", true).get(),
      ]);
      return [...new Map([...open.docs, ...recent.docs].map((row) => [row.id, row])).values()].map(transcriptJob);
    },
  },
];

/**
 * Per account ID, the notices that its new work can give: notice key to kind. `seen` is what the run
 * before found. It stays for a source that cannot be read now, so the others go on and nothing is lost.
 */
async function readSignals({ firestore, status, now, from, seen, log = console }) {
  const since = new Date(Math.max(from.getTime(), now.getTime() - LOOK_BACK_MS)).toISOString();
  const posts = firestore.collection("cmsPosts").select(...STORY_FIELDS);
  const results = await Promise.allSettled(SOURCES.map(({ read }) => read({ firestore, posts, now, since })));
  const signals = new Map();
  const found = (uid, notices) => signals.set(uid, { ...signals.get(uid), ...notices });
  const people = new Map();
  results.forEach((result, index) => {
    if (result.status === "fulfilled") {
      for (const [uid, group, row] of result.value) {
        if (typeof uid !== "string" || !uid || !row) continue;
        const work = people.get(uid) ?? { drafts: [], published: [], files: [], jobs: [] };
        work[group].push(row);
        people.set(uid, work);
      }
      return;
    }
    const { kinds } = SOURCES[index];
    log.error("Staff notices could not read what is new", { kinds, error: result.reason?.message });
    for (const [uid, before] of Object.entries(seen)) {
      const kept = Object.entries(before).filter(([, kind]) => kinds.includes(kind));
      if (kept.length) found(uid, Object.fromEntries(kept));
    }
  });
  // A new version, a page that passed its check or a new outage of the same problem is news too.
  const key = (notice) =>
    [
      notice.key,
      notice.kind,
      notice.liveVersion ?? notice.startedAt ?? "",
      ...(notice.pageFailed ? ["page"] : []),
    ].join(" ");
  for (const [uid, work] of people) {
    const { due } = workNotices({ work, status, profile: ALL_KINDS, now, from });
    const news = [...due.map((notice) => [key(notice), notice.kind]), ...work.jobs.map(({ id, kind }) => [id, kind])];
    if (news.length) found(uid, Object.fromEntries(news));
  }
  return signals;
}

/**
 * Whose work to read now: account ID to the new kinds, or to null when a problem or an open transcript
 * ended. A ready transcript can end an earlier failure, so it matters to a person who gets no email about it.
 */
function changedSince(seen, signals) {
  const changed = new Map();
  for (const uid of new Set([...Object.keys(seen), ...signals.keys()])) {
    const before = seen[uid] ?? {};
    const after = signals.get(uid) ?? {};
    const added = Object.keys(after)
      .filter((key) => after[key] !== before[key] && after[key] !== OPEN_JOB)
      .map((key) => after[key]);
    const ended = Object.keys(before).some(
      (key) => !Object.hasOwn(after, key) && (before[key] === OPEN_JOB || needsPerson(before[key])),
    );
    if (ended || added.includes("transcript_ready")) changed.set(uid, null);
    else if (added.length) changed.set(uid, [...new Set(added)]);
  }
  return changed;
}

module.exports = { changedSince, readSignals };
