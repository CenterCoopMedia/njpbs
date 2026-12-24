import type { YourWorkResponse } from "../lib/functions";

// Invented work for the gallery. Times are relative to now, so the rows read like a working day.
const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
const post = (id: string, title: string) => ({ id, title, kind: "post" as const });
const video = (id: string, title: string) => ({ id, title, kind: "video" as const, sourceId: "video-library" });

export function yourWorkFixture(): YourWorkResponse {
  return {
    files: [
      {
        id: "upload-1",
        kind: "upload",
        sourceId: "video-library",
        title: "Harbor interview",
        state: "upload_stopped",
        at: ago(4),
        fault: true,
      },
      { ...video("video-1", "Marsh walk with the restoration crew"), state: "transcript_ready", at: ago(3) },
      { ...video("video-2", "Bay Avenue pumps before dawn"), state: "transcript_started", at: ago(1) },
      { ...video("video-3", "Drone view of the bridge"), state: "uploaded", at: ago(5), canRequestTranscript: true },
    ],
    drafts: [
      { ...post("draft-1", "Shore towns prepare for a winter of higher tides"), state: "draft", at: ago(1) },
      { ...post("draft-2", "Why the reservoir is low after a wet fall"), state: "scheduled", at: ago(-64) },
      {
        ...post("draft-3", "The last oyster crew on the bay"),
        state: "draft",
        at: ago(26),
        scheduleFailedAt: ago(26),
        schedulePlannedFor: ago(26),
      },
      { ...post("draft-4", "What a colder winter means for heating bills"), state: "approved", at: ago(52) },
    ],
    published: [
      {
        ...post("out-1", "Ice on the back bays: what boat owners should do"),
        state: "not_live",
        at: ago(2),
        fault: true,
      },
      { ...post("out-2", "School meals: what families need to know"), state: "live", at: ago(5), path: "/posts/a/" },
      { ...post("out-3", "A town votes to move its firehouse uphill"), state: "live", at: ago(120), path: "/posts/b/" },
      { ...post("out-4", "New rules for building near the water"), state: "published", at: ago(290) },
    ],
  };
}

/** Six stories are not live. Two have a row, and the heading offers the other four. */
export function notLiveFixture(): YourWorkResponse {
  const work = yourWorkFixture();
  const stuck = (number: number) => ({
    ...post(`stuck-${number}`, `Storm notes, part ${number}`),
    state: "not_live" as const,
    at: ago(24 * number),
    fault: true,
  });
  return {
    ...work,
    published: [stuck(1), stuck(2), ...work.published!.slice(1, 3)],
    moreNotLive: [3, 4, 5, 6].map(stuck),
  };
}

export const NO_WORK: YourWorkResponse = { files: [], drafts: [], published: [] };
