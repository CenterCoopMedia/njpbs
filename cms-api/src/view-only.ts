// What a view-only agent account may call: a token with the claim agentAccess "view", which
// scripts/set-agent-view-only.mjs sets. Every endpoint, action and field value that is not here is
// refused, so new code is refused until someone adds it. Add a request only if it reads what a
// Viewer can open, sends nothing to a person and starts no paid work. The rate class is no guide:
// some "read" endpoints write, and some "mutation" endpoints also read.
//
// Some reads below keep internal records for every reader: the sign-in audit row, search cursors,
// the transcript search index, the check of an original's storage state, a queued web copy for a
// video that has none, and removal of the reader's own alerts for items they can no longer open.
import type { CmsEndpoint } from "./config";

type Allowed = true | ((body: Record<string, unknown>) => boolean);
const actions =
  (...values: string[]): Allowed =>
  ({ action }) =>
    typeof action === "string" && values.includes(action);

const VIEW_ONLY: Partial<Record<CmsEndpoint, Allowed>> = {
  // Admits a session to Boardwalk. It writes only the sign-in audit row.
  registerStaffProfile: true,

  cmsGetContent: true,
  cmsListContent: true,
  cmsListRevisions: true,
  cmsGetRevision: true,
  cmsGetSettings: true,
  cmsGetCoverageLabels: true,
  cmsGetNewsroomBanner: true,
  cmsListBylineAuthors: true,
  cmsListAuthorPagePosts: true,
  cmsPostTemplates: actions("list", "get"),
  cmsStoryLists: actions("list", "get", "story"),
  cmsSpotlightArchive: actions("search", "titles"),
  cmsDatasets: actions("list", "get", "figure", "refresh", "release", "releases"),
  cmsPlugins: actions("list", "status", "icon", "screens", "embeds"),

  cmsListMedia: true,
  cmsSearchMedia: true,
  cmsListMediaSources: true,
  cmsListSourceMedia: true,
  cmsListMediaCategories: true,
  cmsListMediaFavorites: true,
  cmsListMediaCollections: true,
  cmsListMediaCollectionItems: true,
  cmsGetMediaReview: true,
  // A CSV export writes an audit row.
  cmsListMediaComments: (body) => !Object.hasOwn(body, "export"),
  cmsCreateMediaDownload: true,
  cmsCreateSourceMediaRead: true,
  cmsSourceMediaOriginal: actions("notices"),
  cmsGetSourceVideoReplacement: true,
  cmsGetVoiceoverAudio: true,
  cmsVoiceoverReview: actions("get-media"),
  cmsGetVideoClip: true,
  cmsCreateVideoClipRead: true,
  cmsManageVideoSubclips: actions("list", "open"),
  cmsGetVideoTranscript: true,
  cmsListVideoTranscripts: true,
  cmsGetVideoSearchCorpus: true,
  // The other formats build and store an export file.
  cmsCreateVideoTranscriptRead: ({ format }) => format === "txt",

  cmsGetBoardwalkUsage: true,
  cmsListBugReports: true,
  cmsGetBugReport: true,
  cmsGetBugReportEvidence: true,
};

const allowed = (endpoint: string): Allowed | undefined =>
  Object.hasOwn(VIEW_ONLY, endpoint) ? VIEW_ONLY[endpoint as CmsEndpoint] : undefined;

/** False when no request to this endpoint is allowed, so its body need not be read. */
export function viewOnlyEndpoint(endpoint: string): boolean {
  return allowed(endpoint) !== undefined;
}

/**
 * The body to forward, or null for a refusal. It is written again from the values checked here and
 * must be sent as plain JSON: the caller's bytes and charset could read differently in the Function.
 */
export function viewOnlyBody(endpoint: string, body: ArrayBuffer): ArrayBuffer | null {
  const rule = allowed(endpoint);
  if (!rule) return null;
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  if (rule !== true && !rule(value as Record<string, unknown>)) return null;
  return new TextEncoder().encode(JSON.stringify(value)).buffer;
}
