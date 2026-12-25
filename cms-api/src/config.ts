import { MAX_DATASET_REQUEST_BYTES } from "../../packages/content-core/src/datasets.ts";

export type RateClass =
  | "liveProductionConnect"
  | "liveProduction"
  | "staffSite"
  | "read"
  | "sourcePosters"
  | "videoSearchManifest"
  | "mutation"
  | "metadata"
  | "usage"
  | "usageReport"
  | "transcription"
  | "lifecycle"
  | "upload"
  | "imageUpload"
  | "multipartControl"
  | "report"
  | "preview"
  | "publish"
  | "pluginFile"
  | "unverified"
  | "worker"
  | "accountRequest"
  | "accountRecovery"
  | "desktopPairingPoll"
  | "spotlightSearch";

export interface EndpointPolicy {
  contentType: "json" | "multipart" | "multipart-or-json";
  maxBytes: number;
  rateClass: RateClass;
  auth?: "anonymous" | "worker" | "desktop-pairing" | "github-oidc";
}

const KIB = 1024;
const MIB = 1024 * KIB;

export const ENDPOINTS = Object.freeze({
  cmsCuezStatus: { contentType: "json", maxBytes: 16 * KIB, rateClass: "read" },
  cmsCuezListDestinations: { contentType: "json", maxBytes: 16 * KIB, rateClass: "read" },
  cmsCuezPrepareExport: { contentType: "json", maxBytes: 16 * KIB, rateClass: "metadata" },
  cmsCuezSendExport: { contentType: "json", maxBytes: 16 * KIB, rateClass: "metadata" },
  cmsCuezOperationStatus: { contentType: "json", maxBytes: 16 * KIB, rateClass: "read" },
  cmsCuezListImportCandidates: { contentType: "json", maxBytes: 16 * KIB, rateClass: "read" },
  cmsCuezPreviewImport: { contentType: "json", maxBytes: 16 * KIB, rateClass: "read" },
  cmsCuezConfirmImport: { contentType: "json", maxBytes: 16 * KIB, rateClass: "metadata" },
  cmsCuezRetry: { contentType: "json", maxBytes: 16 * KIB, rateClass: "metadata" },
  cmsCuezReconcile: { contentType: "json", maxBytes: 16 * KIB, rateClass: "metadata" },
  cmsGetAnalytics: { contentType: "json", maxBytes: 2 * KIB, rateClass: "read" },
  cmsCollectBoardwalkUsage: { contentType: "json", maxBytes: 8 * KIB, rateClass: "usage" },
  cmsGetBoardwalkUsage: { contentType: "json", maxBytes: 2 * KIB, rateClass: "usageReport" },
  setStaffAccessLevel: { contentType: "json", maxBytes: 32 * KIB, rateClass: "mutation" },
  deactivateStaff: { contentType: "json", maxBytes: 8 * KIB, rateClass: "mutation" },
  reactivateStaff: { contentType: "json", maxBytes: 8 * KIB, rateClass: "mutation" },
  registerStaffProfile: { contentType: "json", maxBytes: 2 * KIB, rateClass: "mutation" },
  cmsSetNavigationPreferences: { contentType: "json", maxBytes: 32 * KIB, rateClass: "mutation" },
  submitStaffAccessRequest: {
    contentType: "json",
    maxBytes: 4 * KIB,
    rateClass: "accountRequest",
  },
  requestStaffPasswordReset: {
    contentType: "json",
    maxBytes: 2 * KIB,
    rateClass: "accountRecovery",
    auth: "anonymous",
  },
  getStaffAccessStatus: { contentType: "json", maxBytes: 2 * KIB, rateClass: "read" },
  listStaffAccessRequests: { contentType: "json", maxBytes: 2 * KIB, rateClass: "read" },
  decideStaffAccessRequest: { contentType: "json", maxBytes: 4 * KIB, rateClass: "mutation" },
  cmsSaveContent: { contentType: "json", maxBytes: 1.25 * MIB, rateClass: "mutation" },
  cmsGetContent: { contentType: "json", maxBytes: 16 * KIB, rateClass: "read" },
  cmsLiveProductionDevices: { contentType: "json", maxBytes: 2 * KIB, rateClass: "mutation" },
  cmsPairLiveProductionDevice: {
    contentType: "json",
    maxBytes: 2 * KIB,
    rateClass: "desktopPairingPoll",
    auth: "desktop-pairing",
  },
  cmsLiveProduction: { contentType: "json", maxBytes: 256 * KIB, rateClass: "liveProduction" },
  cmsRundownSource: { contentType: "json", maxBytes: 8 * KIB, rateClass: "liveProduction" },
  cmsRundownParser: { contentType: "json", maxBytes: 2 * KIB, rateClass: "liveProduction" },
  cmsRundownReview: { contentType: "json", maxBytes: 256 * KIB, rateClass: "liveProduction" },
  cmsLiveProductionAgent: { contentType: "json", maxBytes: 256 * KIB, rateClass: "liveProduction" },
  cmsDatasets: { contentType: "json", maxBytes: MAX_DATASET_REQUEST_BYTES, rateClass: "mutation" },
  cmsElectionResultsSources: { contentType: "json", maxBytes: 128 * KIB, rateClass: "mutation" },
  cmsPlugins: { contentType: "json", maxBytes: 16 * KIB, rateClass: "mutation" },
  // A plugin data workflow, signed in with its GitHub Actions OIDC token; the Function verifies it.
  cmsPluginNudge: { contentType: "json", maxBytes: 2 * KIB, rateClass: "worker", auth: "github-oidc" },
  // The host intake workflow's record job: a base64 plugin archive of at most 5 MB, with the same token check.
  cmsPluginIntake: { contentType: "json", maxBytes: 7 * MIB, rateClass: "worker", auth: "github-oidc" },
  cmsPostTemplates: { contentType: "json", maxBytes: 1.25 * MIB, rateClass: "mutation" },
  cmsStoryLists: { contentType: "json", maxBytes: 32 * KIB, rateClass: "mutation" },
  cmsGetCoverageLabels: { contentType: "json", maxBytes: 16 * KIB, rateClass: "read" },
  cmsGetSettings: { contentType: "json", maxBytes: 16 * KIB, rateClass: "read" },
  cmsSaveSettings: { contentType: "json", maxBytes: 512 * KIB, rateClass: "mutation" },
  cmsCostLedger: { contentType: "json", maxBytes: 16 * KIB, rateClass: "mutation" },
  cmsPublishSettings: {
    contentType: "json",
    maxBytes: 16 * KIB,
    rateClass: "publish",
  },
  cmsListRevisions: { contentType: "json", maxBytes: 16 * KIB, rateClass: "read" },
  cmsGetRevision: { contentType: "json", maxBytes: 16 * KIB, rateClass: "read" },
  cmsRestoreRevision: { contentType: "json", maxBytes: 32 * KIB, rateClass: "mutation" },
  cmsTransitionContent: { contentType: "json", maxBytes: 32 * KIB, rateClass: "lifecycle" },
  cmsListContent: { contentType: "json", maxBytes: 64 * KIB, rateClass: "read" },
  cmsListMedia: { contentType: "json", maxBytes: 16 * KIB, rateClass: "read" },
  cmsListBinnedMedia: { contentType: "json", maxBytes: 4 * KIB, rateClass: "read" },
  cmsPurgeBinnedImage: { contentType: "json", maxBytes: 4 * KIB, rateClass: "lifecycle" },
  cmsRestoreMedia: { contentType: "json", maxBytes: 4 * KIB, rateClass: "metadata" },
  cmsListMediaSources: { contentType: "json", maxBytes: 8 * KIB, rateClass: "read" },
  cmsListSourceMedia: { contentType: "json", maxBytes: 8 * KIB, rateClass: "read" },
  cmsSearchMedia: { contentType: "json", maxBytes: 2 * KIB, rateClass: "read" },
  cmsListMediaFavorites: { contentType: "json", maxBytes: 32 * KIB, rateClass: "read" },
  cmsSetMediaFavorite: { contentType: "json", maxBytes: 4 * KIB, rateClass: "mutation" },
  cmsSetMediaFavorites: { contentType: "json", maxBytes: 32 * KIB, rateClass: "mutation" },
  cmsListMediaCollections: { contentType: "json", maxBytes: 8 * KIB, rateClass: "read" },
  cmsListMediaCollectionItems: { contentType: "json", maxBytes: 8 * KIB, rateClass: "read" },
  cmsMutateMediaCollection: { contentType: "json", maxBytes: 8 * KIB, rateClass: "mutation" },
  cmsSetMediaCollectionItems: { contentType: "json", maxBytes: 64 * KIB, rateClass: "mutation" },
  cmsGetMediaReview: { contentType: "json", maxBytes: 4 * KIB, rateClass: "read" },
  cmsSaveMediaReview: { contentType: "json", maxBytes: 16 * KIB, rateClass: "mutation" },
  cmsListMediaComments: { contentType: "json", maxBytes: 4 * KIB, rateClass: "read" },
  cmsMutateMediaComment: { contentType: "json", maxBytes: 16 * KIB, rateClass: "mutation" },
  cmsRequestVideoClip: { contentType: "json", maxBytes: 4 * KIB, rateClass: "metadata" },
  cmsGetVideoClip: { contentType: "json", maxBytes: 4 * KIB, rateClass: "read" },
  cmsManageVideoSubclips: { contentType: "json", maxBytes: 4 * KIB, rateClass: "mutation" },
  cmsCreateVideoClipRead: { contentType: "json", maxBytes: 4 * KIB, rateClass: "read" },
  cmsCancelVideoClip: { contentType: "json", maxBytes: 4 * KIB, rateClass: "metadata" },
  cmsRegisterVideoClip: { contentType: "json", maxBytes: 4 * KIB, rateClass: "mutation" },
  cmsRequestVideoTranscript: { contentType: "json", maxBytes: 8 * KIB, rateClass: "mutation" },
  cmsGetVideoTranscript: { contentType: "json", maxBytes: 8 * KIB, rateClass: "read" },
  cmsGetVideoSearchCorpus: { contentType: "json", maxBytes: 8 * KIB, rateClass: "read" },
  cmsListTranscriptionCredentials: { contentType: "json", maxBytes: 8 * KIB, rateClass: "read" },
  cmsSaveTranscriptionCredential: { contentType: "json", maxBytes: 16 * KIB, rateClass: "mutation" },
  cmsDisconnectTranscriptionCredential: { contentType: "json", maxBytes: 8 * KIB, rateClass: "mutation" },
  cmsGetTranscriptionOptions: { contentType: "json", maxBytes: 8 * KIB, rateClass: "read" },
  cmsRequestByokVideoTranscript: { contentType: "json", maxBytes: 8 * KIB, rateClass: "mutation" },
  cmsListVideoTranscripts: { contentType: "json", maxBytes: 8 * KIB, rateClass: "read" },
  cmsSaveVideoTranscript: { contentType: "json", maxBytes: 2 * MIB, rateClass: "upload" },
  cmsCreateVideoTranscriptRead: { contentType: "json", maxBytes: 8 * KIB, rateClass: "read" },
  cmsSourceMediaOriginal: { contentType: "json", maxBytes: 4 * KIB, rateClass: "mutation" },
  cmsSourceVideoBin: { contentType: "json", maxBytes: 4 * KIB, rateClass: "metadata" },
  cmsCreateSourceMediaRead: { contentType: "json", maxBytes: 8 * KIB, rateClass: "read" },
  cmsPublishSourceVideo: { contentType: "json", maxBytes: 2 * KIB, rateClass: "lifecycle" },
  cmsStartSourceMediaUpload: { contentType: "json", maxBytes: 96 * KIB, rateClass: "upload" },
  cmsSignSourceMediaUploadParts: { contentType: "json", maxBytes: 16 * KIB, rateClass: "multipartControl" },
  cmsResumeSourceMediaUpload: { contentType: "json", maxBytes: 4 * KIB, rateClass: "multipartControl" },
  cmsCompleteSourceMediaUpload: { contentType: "json", maxBytes: 4 * KIB, rateClass: "multipartControl" },
  cmsCancelSourceMediaUpload: { contentType: "json", maxBytes: 4 * KIB, rateClass: "multipartControl" },
  cmsDeleteSourceMedia: { contentType: "json", maxBytes: 4 * KIB, rateClass: "metadata" },
  cmsUpdateSourceMediaMetadata: { contentType: "json", maxBytes: 96 * KIB, rateClass: "metadata" },
  cmsSourceMediaMetadataBatch: { contentType: "json", maxBytes: 4 * MIB, rateClass: "metadata" },
  cmsGetSourceVideoReplacement: { contentType: "json", maxBytes: 4 * KIB, rateClass: "read" },
  cmsRollbackSourceVideoReplacement: { contentType: "json", maxBytes: 4 * KIB, rateClass: "metadata" },
  cmsChooseSourceVideoReplacement: { contentType: "json", maxBytes: 4 * KIB, rateClass: "metadata" },
  cmsRequestVideoViewingCopy: { contentType: "json", maxBytes: 4 * KIB, rateClass: "metadata" },
  cmsListMediaUsage: { contentType: "json", maxBytes: 4 * KIB, rateClass: "read" },
  cmsListMediaCategories: { contentType: "json", maxBytes: 4 * KIB, rateClass: "read" },
  cmsMutateMediaCategory: { contentType: "json", maxBytes: 8 * KIB, rateClass: "metadata" },
  cmsUpdateMediaMetadata: { contentType: "json", maxBytes: 16 * KIB, rateClass: "metadata" },
  cmsMediaMetadataBatch: { contentType: "json", maxBytes: 4 * MIB, rateClass: "metadata" },
  cmsCreateMediaDownload: { contentType: "json", maxBytes: 2 * KIB, rateClass: "read" },
  // A new file is multipart. The request that puts an earlier file back into use is JSON.
  cmsReplaceMediaBinary: {
    contentType: "multipart-or-json",
    maxBytes: 25 * MIB + 128 * KIB,
    rateClass: "imageUpload",
  },
  // The file is multipart. The request that stops an upload is JSON.
  cmsUploadMedia: {
    contentType: "multipart-or-json",
    maxBytes: 25 * MIB + 128 * KIB,
    rateClass: "imageUpload",
  },
  cmsListUgcSubmissions: { contentType: "json", maxBytes: 4 * KIB, rateClass: "read" },
  cmsGetUgcSubmissionPreview: { contentType: "json", maxBytes: 4 * KIB, rateClass: "read" },
  cmsRejectUgcSubmission: { contentType: "json", maxBytes: 4 * KIB, rateClass: "metadata" },
  cmsImportUgcSubmission: { contentType: "json", maxBytes: 4 * KIB, rateClass: "upload" },
  // Matches functions/bug-report.js: up to MAX_SCREENSHOTS (3) files of 5 MiB each.
  cmsSubmitBugReport: {
    contentType: "multipart",
    maxBytes: 3 * 5 * MIB + 128 * KIB,
    rateClass: "report",
  },
  cmsListBugReports: { contentType: "json", maxBytes: 2 * KIB, rateClass: "read" },
  cmsNudgeBugReport: { contentType: "json", maxBytes: 2 * KIB, rateClass: "mutation" },
  // Best-effort error reports from Boardwalk use the analytics budget, never an editorial one.
  cmsReportClientError: { contentType: "json", maxBytes: 4 * KIB, rateClass: "usage" },
  cmsResolveBugReport: { contentType: "json", maxBytes: 8 * KIB, rateClass: "mutation" },
  cmsGetBugReport: { contentType: "json", maxBytes: 2 * KIB, rateClass: "read" },
  cmsGetBugReportEvidence: {
    contentType: "json",
    maxBytes: 2 * KIB,
    rateClass: "read",
  },
  cmsListGithubIssues: { contentType: "json", maxBytes: 2 * KIB, rateClass: "read" },
  cmsGetGithubIssue: { contentType: "json", maxBytes: 2 * KIB, rateClass: "read" },
  cmsScanMediaUsage: { contentType: "json", maxBytes: 4 * KIB, rateClass: "lifecycle" },
  cmsBulkArchiveContent: { contentType: "json", maxBytes: 64 * KIB, rateClass: "lifecycle" },
  cmsAssignContent: { contentType: "json", maxBytes: 16 * KIB, rateClass: "mutation" },
  cmsSpotlightArchive: { contentType: "json", maxBytes: 4 * KIB, rateClass: "read" },
  cmsListAudit: { contentType: "json", maxBytes: 16 * KIB, rateClass: "read" },
  cmsGetNewsroomBanner: { contentType: "json", maxBytes: 2 * KIB, rateClass: "read" },
  cmsVoiceoverReview: {
    contentType: "json",
    maxBytes: 8 * KIB,
    rateClass: "mutation",
  },
  cmsGetVoiceoverAudio: {
    contentType: "json",
    maxBytes: 2 * KIB,
    rateClass: "read",
  },
  cmsPreview: { contentType: "json", maxBytes: 64 * KIB, rateClass: "preview" },
  cmsPreviewStatus: { contentType: "json", maxBytes: 16 * KIB, rateClass: "read" },
  cmsRecheckPublication: { contentType: "json", maxBytes: 2 * KIB, rateClass: "publish" },
  cmsPublish: { contentType: "json", maxBytes: 64 * KIB, rateClass: "publish" },
  // Author/staff profile foundation (#1044). The two self reads are `read`; the
  // self and admin edits are `mutation`; owner Publish/Unpublish is `publish`
  // because it changes what the public site shows. All five require the same
  // signed-in, App Check-verified caller as every other cms* endpoint, so none
  // declares `auth: "anonymous"`.
  cmsGetAuthorProfile: { contentType: "json", maxBytes: 2 * KIB, rateClass: "read" },
  cmsUpdateAuthorProfile: {
    contentType: "json",
    maxBytes: 16 * KIB,
    rateClass: "mutation",
  },
  cmsSetAuthorProfileVisibility: {
    contentType: "json",
    maxBytes: 2 * KIB,
    rateClass: "publish",
  },
  // The byline picker's feed (#1040). A read, and a small one: the request is a
  // limit and a cursor, and the response is names and opaque ids.
  cmsListBylineAuthors: { contentType: "json", maxBytes: 2 * KIB, rateClass: "read" },
  // Safe, cursor-paged published Post summaries by stable byline identity (#1097).
  cmsListAuthorPagePosts: { contentType: "json", maxBytes: 2 * KIB, rateClass: "read" },
  cmsListAuthorProfiles: { contentType: "json", maxBytes: 2 * KIB, rateClass: "read" },
  cmsAdminUpdateAuthorProfile: {
    contentType: "json",
    maxBytes: 16 * KIB,
    rateClass: "mutation",
  },
  videoTranscriptWorkerClaim: { contentType: "json", maxBytes: 8 * KIB, rateClass: "worker", auth: "worker" },
  videoTranscriptWorkerHeartbeat: { contentType: "json", maxBytes: 8 * KIB, rateClass: "worker", auth: "worker" },
  videoTranscriptWorkerComplete: { contentType: "json", maxBytes: 16 * MIB, rateClass: "worker", auth: "worker" },
  videoTranscriptWorkerFail: { contentType: "json", maxBytes: 8 * KIB, rateClass: "worker", auth: "worker" },
  cmsRequestVideoTranscriptAlignment: { contentType: "json", maxBytes: 8 * KIB, rateClass: "transcription" },
  cmsCancelVideoTranscriptAlignment: { contentType: "json", maxBytes: 8 * KIB, rateClass: "mutation" },
} satisfies Record<string, EndpointPolicy>);

export type CmsEndpoint = keyof typeof ENDPOINTS;

export interface BucketPolicy {
  capacity: number;
  refillPerSecond: number;
}

export interface RatePolicy {
  actor: BucketPolicy;
  ip: BucketPolicy;
}

// A limit here stops a script or a client bug in a loop. It must never stop a person,
// so each staff limit is about ten times faster than the fastest normal work (#2044).
// The paid services have their own daily limits in the Functions.
//
// Signed-in routes check the token first. A valid token spends the person's row and
// then the office row, which fits 50 people at full speed behind one address. A missing
// or refused token spends the strict `unverified` row instead, so a stranger cannot
// use up the newsroom's row and the newsroom cannot use up the strict one.
const OFFICE_PEOPLE = 50;
function staff(capacity: number, refillPerSecond: number): RatePolicy {
  return {
    actor: { capacity, refillPerSecond },
    ip: { capacity: capacity * OFFICE_PEOPLE, refillPerSecond: refillPerSecond * OFFICE_PEOPLE },
  };
}

export const RATE_POLICIES = Object.freeze({
  liveProductionConnect: staff(30, 1 / 2),
  liveProduction: staff(600, 20),
  // Page loads need a larger burst than individual CMS reads because each
  // private asset is admitted separately. These buckets do not spend CMS quota.
  staffSite: staff(2_400, 80),
  read: staff(600, 20),
  // Charge one token per requested poster, up to the Function's 100-item page.
  sourcePosters: staff(3_000, 20),
  // A full manifest can read 5,001 descriptors and 5,000 catalog records.
  videoSearchManifest: staff(30, 1 / 5),
  mutation: staff(300, 10),
  metadata: staff(200, 5),
  // Best-effort analytics must never consume an editorial action's request budget.
  usage: staff(120, 5),
  // History needs up to 87 native count queries.
  usageReport: staff(30, 1 / 5),
  transcription: staff(20, 1 / 10),
  lifecycle: staff(120, 2),
  upload: staff(200, 2),
  // Each image spends at least one token, then one per additional 2 MiB received.
  // 100 photos of 10 MB fit in one batch.
  imageUpload: staff(1_000, 10),
  // A call signs at most six parts.
  multipartControl: staff(400, 40),
  report: staff(30, 1 / 30),
  preview: staff(60, 1),
  // A direct live blog update spends this budget too, in addition to `mutation`.
  publish: staff(60, 1),

  // The rows below belong to callers without a staff token. They stay strict.
  unverified: {
    actor: { capacity: 120, refillPerSecond: 2 },
    ip: { capacity: 120, refillPerSecond: 2 },
  },
  // A plugin frame loads its files without a token.
  pluginFile: {
    actor: { capacity: 240, refillPerSecond: 8 },
    ip: { capacity: 960, refillPerSecond: 32 },
  },
  desktopPairingPoll: {
    actor: { capacity: 60, refillPerSecond: 1 },
    ip: { capacity: 60, refillPerSecond: 1 },
  },
  // The IP bucket runs before worker authentication or origin forwarding.
  // Its small burst permits normal claim, heartbeat and completion retries.
  worker: {
    actor: { capacity: 10, refillPerSecond: 0.5 },
    ip: { capacity: 10, refillPerSecond: 0.5 },
  },
  accountRequest: {
    actor: { capacity: 5, refillPerSecond: 1 / 86_400 },
    ip: { capacity: 5, refillPerSecond: 1 / 21_600 },
  },
  accountRecovery: {
    actor: { capacity: 2, refillPerSecond: 1 / 900 },
    ip: { capacity: 5, refillPerSecond: 1 / 180 },
  },
  // Readers have no account. One search at a time uses the database of NJ Spotlight stories,
  // and the site search asks after each pause in typing.
  spotlightSearch: {
    actor: { capacity: 60, refillPerSecond: 1 },
    ip: { capacity: 60, refillPerSecond: 1 },
  },
} satisfies Record<RateClass, RatePolicy>);

export function endpointPolicy(pathname: string): { endpoint: CmsEndpoint; policy: EndpointPolicy } | null {
  const match = /^\/([A-Za-z][A-Za-z0-9]*)$/.exec(pathname);
  if (!match) return null;
  const endpoint = match[1] as CmsEndpoint;
  const policy = Object.hasOwn(ENDPOINTS, endpoint) ? ENDPOINTS[endpoint] : undefined;
  return policy ? { endpoint, policy } : null;
}
