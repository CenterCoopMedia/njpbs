// The staff content API edge. Browsers never read or write content documents
// directly; staff requests come through this Worker, which verifies the Firebase
// token, checks the origin, rate limits, and forwards any App Check token with the
// edge secret. Functions refuse requests without that secret and keep capability
// checks and content validation next to the data they guard, so one server path
// owns authorization and no browser role needs a second, coarser content path.

import { CONTENT_LINK_DIRECTORY_MAX_BYTES } from "../../packages/content-core/src/content-link.ts";
import { postSlugForPath } from "../../packages/content-core/src/post-slugs";
import { spotlightPages } from "../../packages/content-core/src/spotlight-move";
import { wakeAcceptedPreviewPair, type PreviewPairBinding, type PreviewPairWakeEnvironment } from "./preview-pair-wake";
import { parseSelectorReceipt, type SelectorReceipt } from "../../packages/content-core/src/public-release-routing";
import { consumeReleaseRate, ReleaseRateRefusal, reportReleaseRateRefusal } from "./public-release-rate-control";
import type { ReleaseAdmissionReply } from "../../workers/src/public-release-rate-control";
import type { CodePostReply } from "../../packages/content-core/src/code-post-context";
import { handlePrivateRecordCode, type RecordCodeBinding } from "./record-code";
import { WorkerEntrypoint } from "cloudflare:workers";
import {
  LiveProductionRelay,
  LIVE_STREAM_PATH,
  streamBinding,
  readLiveReply,
  isLiveCommandRequest,
} from "./live-production-relay";
import { parseLiveCommand } from "../../packages/content-core/src/live-production";
import { PLUGIN_FILE_FUNCTION, PLUGIN_FILE_PREFIX, sealPluginResponse, servePluginFile } from "./plugin-files";
import { endpointPolicy, RATE_POLICIES, type EndpointPolicy, type RateClass } from "./config";
import { DEV_WITHHELD_ENDPOINTS } from "./dev-endpoints";
import { CONTENT_OPS_ENDPOINT, CONTENT_OPS_POLICY, handleContentOps, isContentOpsPublish } from "./content-ops-route";
import { bylineFailureReason, readBylineDirectory } from "./byline-directory";
import { FirebaseTokenError, verifyFirebaseIdToken } from "./firebase-auth";
import { viewOnlyBody, viewOnlyEndpoint } from "./view-only";
import { CmsRateLimiter, type ConsumeResult, type DonationHealth } from "./rate-limiter";
import {
  handleSpotlightFiles,
  handleSpotlightPodcast,
  handleSpotlightStories,
  readSpotlightStories,
  SpotlightStories,
  type PodcastFeedEpisode,
  type PodcastPage,
  type SpotlightFeedStory,
  type SpotlightTopicFeed,
  type SpotlightNewsPage,
  type SpotlightSearch,
  type SpotlightSearchReply,
  type SpotlightSitemapStories,
  type SpotlightSitemapYears,
  type SpotlightTopicPage,
  type SpotlightTopicSection,
} from "./spotlight-stories";
import {
  PUBLIC_CONTENT_FUNCTION,
  PublicContentRpcError,
  boundedJson,
  fetchPublicPageProjection,
  type PublicPageProjection,
} from "./public-page-projection";
import type { DatasetDownloadReply } from "../../packages/content-core/src/dataset-downloads";
import {
  isPluginEmbedRequest,
  MAX_PLUGIN_EMBED_REPLY_BYTES,
  type PluginEmbedReply,
  type PluginEmbedRequest,
} from "../../packages/content-core/src/plugin-embed";
import {
  datasetReleaseDownloadable,
  isDatasetDownloadRequest,
  isPublicTableRelease,
  isDatasetList,
  type DatasetDownloadRequest,
  type DatasetListEntry,
} from "../../packages/content-core/src/datasets";
import { isDatasetPublicProjection } from "../../packages/content-core/src/data-figure-render";

export { CmsRateLimiter, LiveProductionRelay, SpotlightStories };

export type CmsApiEnv = PreviewPairWakeEnvironment &
  Omit<
    Env,
    | "ALLOW_LOCAL_ORIGINS"
    | "CMS_BYLINE_EDGE_ENABLED"
    | "RATE_LIMITERS"
    | "PREVIEW_RENDERER"
    | "FIREBASE_PROJECT_ID"
    | "FUNCTIONS_ORIGIN"
    | "LIVE_PRODUCTION_RELAYS"
    | "LIVE_PRODUCTION_STREAM_ENABLED"
  > & {
    ALLOW_LOCAL_ORIGINS: string;
    CMS_DEPLOYMENT_ENVIRONMENT?: string;
    CMS_DEV_REPORT_INTAKE_MODE?: string;
    PUBLIC_RELEASE_READERS_ENABLED?: string;
    PUBLIC_RELEASE_RATE_CONTROLS_ENABLED?: string;
    FIREBASE_PROJECT_ID: string;
    FUNCTIONS_ORIGIN: string;
    ADMIN_ORIGIN?: string;
    CMS_EDGE_ORIGIN_SECRET: string;
    CMS_BYLINE_EDGE_ENABLED?: string;
    FIREBASE_WEB_API_KEY?: string;
    RATE_LIMITERS: DurableObjectNamespace<CmsRateLimiter>;
    LIVE_PRODUCTION_RELAYS?: DurableObjectNamespace<LiveProductionRelay>;
    /** Only where the section is part of the site (#1395). */
    SPOTLIGHT_STORIES?: DurableObjectNamespace<SpotlightStories>;
    LIVE_PRODUCTION_STREAM_ENABLED?: string;
    PREVIEW_RENDERER?: PreviewPairBinding & RecordCodeBinding;
  };

interface HandlerDependencies {
  fetchOrigin?: typeof fetch;
  now?: () => number;
  randomUUID?: () => string;
  verifyToken?: typeof verifyFirebaseIdToken;
}

// The gateway checks this tuple over RPC before trusting the dev binding.
function staffSiteEnvironment(env: CmsApiEnv): "production" | "development" | null {
  const dev = env.CMS_DEPLOYMENT_ENVIRONMENT === "development" || env.FIREBASE_PROJECT_ID === "njpbs-site-dev";
  if (!dev) return "production";
  return env.CMS_DEPLOYMENT_ENVIRONMENT === "development" &&
    env.FIREBASE_PROJECT_ID === "njpbs-site-dev" &&
    env.FUNCTIONS_ORIGIN === "https://us-central1-njpbs-site-dev.cloudfunctions.net" &&
    env.ADMIN_ORIGIN === "https://dev-admin.example.org"
    ? "development"
    : null;
}

export async function validateStaffSiteAccess(
  env: CmsApiEnv,
  token: string,
  ip: string,
  deps: HandlerDependencies = {},
  preview?: { schemaVersion: 1; queueId: string },
): Promise<number> {
  if (staffSiteEnvironment(env) === null) return 503;
  if (
    preview &&
    (preview.schemaVersion !== 1 || typeof preview.queueId !== "string" || !/^[A-Za-z0-9]{20}$/.test(preview.queueId))
  )
    return 404;
  if (!/^[A-Za-z0-9._-]{1,3500}$/.test(token)) return 401;
  if (!env.CMS_EDGE_ORIGIN_SECRET?.trim()) return 503;
  const now = (deps.now ?? Date.now)();
  let actor: { uid: string };
  try {
    actor = await (deps.verifyToken ?? verifyFirebaseIdToken)(token, env.FIREBASE_PROJECT_ID);
  } catch (error) {
    if (!(await consume(env, "ip", "unverified", ip || "missing", now)).allowed) return 429;
    return error instanceof FirebaseTokenError ? 401 : 503;
  }
  if (!(await consumeStaff(env, "staffSite", actor.uid, ip, now)).allowed) return 429;
  const response = await (deps.fetchOrigin ?? fetch)(`${env.FUNCTIONS_ORIGIN}/cmsValidateSiteAccess`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "x-njpbs-cms-edge": env.CMS_EDGE_ORIGIN_SECRET,
      ...(preview ? { "content-type": "application/json" } : {}),
    },
    ...(preview ? { body: JSON.stringify({ preview }) } : {}),
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
  });
  await response.body?.cancel();
  // An older Function can accept this body as generic staff admission. Its
  // success is not a preview authorization decision.
  if (preview) {
    if (response.status === 204) return response.headers.get("x-njpbs-preview-access") === "1" ? 204 : 503;
    return [401, 404].includes(response.status) ? response.status : 503;
  }
  return [204, 401, 403].includes(response.status) ? response.status : 503;
}

// Only a service binding can call this entrypoint. The gateway supplies the
// edge-written client IP; the signed token supplies the actor identity.
export class StaffSiteEntrypoint extends WorkerEntrypoint<CmsApiEnv> {
  async getSiteEnvironment(): Promise<"production" | "development" | null> {
    return staffSiteEnvironment(this.env);
  }

  async validateAccess(token: string, ip: string): Promise<number> {
    return validateStaffSiteAccess(this.env, token, ip);
  }

  async validatePreviewAccess(
    token: string,
    ip: string,
    target: { schemaVersion: 1; queueId: string },
  ): Promise<number> {
    // Missing identity must never fall through to generic admission.
    if (!target) return 404;
    return validateStaffSiteAccess(this.env, token, ip, {}, target);
  }
}

export type NoBuildPostReadOptions =
  | { buildBatchId: string; versionId: string }
  | {
      withdrawalCatalog?: true;
      withdrawnAddresses?: true;
      meaningWithdrawalSources?: true;
      retainedAggregate?: true;
      /** The Worker removes a withdrawn Program or Event by its address. */
      withdrawnRecords?: true;
      /** The Worker removes the links to the outside address of a withdrawn Page. */
      withdrawnLinks?: true;
      /** The Worker can render this list from the accepted Programs or Posts. */
      liveRecords?: true;
      /** The Worker renews an answer that it already holds. Only the timing log uses this. */
      background?: true;
      /** The SHA-256 of a large file that the Worker keeps, or "" when it has none (#2098). */
      held?: string;
    };

export interface NoBuildPostReply {
  kind:
    | "pass"
    | "post"
    | "alias"
    | "gone"
    | "receipts"
    | "partial-receipts"
    | "background"
    | "record"
    | "baseline-probe"
    | "static";
  receipt?: {
    schemaVersion: 1;
    postId: string;
    operationId: string;
    rendererSha: string;
    sourceVersion: number;
    slug: string;
    ownedSlugs: string[];
    generation: number;
    visible: boolean;
    contextDigest: string;
    admissionRevision?: number | null;
    snapshotDigest?: string;
    datasetFiguresDigest?: string;
    contentRedirectUrl?: string;
    /** The Post is in the NJ Spotlight section; its other address answers 301. */
    spotlight?: true;
    mode?: "static";
  };
  catalog?: {
    schemaVersion: 1;
    rendererSha: string;
    generation: number;
    contextDigest: string;
    admissionRevision: number;
    posts: NonNullable<NoBuildPostReply["receipt"]>[];
    refusedPosts?: { postId: string; ownedSlugs: string[] }[];
  };
  /** Only a publication changes this catalog, so the edge keeps it until the purge of the next one. */
  catalogLasts?: true;
  staticFile?: { path: string; bytes: number; digest: string } | null;
  published?: unknown;
  location?: string;
  status?: number;
  headers?: Record<string, string>;
  bytes?: string;
  /** Every withdrawal since these background bytes were verified. The Worker removes them. */
  withdrawn?: { revision: number; posts: { postId: string; slugs: string[] }[]; pages: string[]; links?: string[] };
  /** Only for a request with `held`: the large file of this answer. With `held: true`, `bytes` is empty. */
  file?: { digest: string; held: boolean };
}

/** The origin's own limit (functions/lib/public-page-reuse.js). */
const PAGE_REUSE_MAX_MS = 10 * 60_000;

export interface NoBuildPageReply {
  decisionCacheUntil?: number;
  /** Names the control documents of this decision; isPublicDecisionCurrent answers for it. */
  decisionDigest?: string;
  /** No finished page serves past this time without a full decision, even under a current digest. */
  decisionReuseUntil?: number;
  /** Stays the same through an edit elsewhere, but not through a withdrawal, a setting, a control or this Page's own publication. */
  decisionRemovalDigest?: string;
  kind:
    | "pass"
    | "page"
    | "alias"
    | "gone"
    | "home-sources"
    | "context-page"
    | "context-home-sources"
    | "redirect"
    | "schedule-export"
    | "schedule-unavailable";
  path?: string;
  pageId?: "schedule" | "live";
  // Imported from the type-only module: the packet module that also exports this
  // type reaches PDF code this package does not install.
  scheduleReceipt?: import("../../site/src/lib/page-schedule-receipt").PageScheduleReceipt;
  bytes?: string;
  contextReceipt?: {
    rendererSha: string;
    contextRevision: number;
    contextDigest: string;
    codeGeneration: number;
    path: string;
    source: "cms" | "site";
    sourceVersion?: number;
    contentKey?: string;
  };
  renderContext?: unknown;
  receipt?: {
    schemaVersion: 1;
    pageId: string;
    operationId: string;
    rendererSha: string;
    sourceVersion: number;
    snapshotDigest: string;
    path: string;
    ownedPaths: string[];
    generation: number;
    operationGeneration?: number;
    codeGeneration: number;
    visible: boolean;
    contextDigest: string;
    admissionRevision: number | null;
    datasetFiguresDigest?: string;
    homeRefreshRevision?: number;
  };
  location?: string;
  published?: unknown;
  homeSources?: import("../../site/src/lib/home-sources").HomeSourceSnapshot | null;
  publication?: import("../../site/src/lib/home-sources").HomeSourceSnapshot["publication"];
  needsBaseline?: boolean;
  homeRefresh?: {
    schemaVersion: number;
    revision: number;
    status: string;
    taskPath: string;
    sourceOperationId: string;
    postId: string;
    sourceVersion: number;
  } | null;
}

function pageReaderEnvironment(env: CmsApiEnv): "production" | "development" | null {
  const development = env.CMS_DEPLOYMENT_ENVIRONMENT === "development";
  const project = development ? "njpbs-site-dev" : "njpbs-site";
  const origin = development ? "https://dev-admin.example.org" : PRODUCTION_ADMIN_ORIGIN;
  if (
    (env.CMS_DEPLOYMENT_ENVIRONMENT !== undefined &&
      !["production", "development"].includes(env.CMS_DEPLOYMENT_ENVIRONMENT)) ||
    env.FIREBASE_PROJECT_ID !== project ||
    env.FUNCTIONS_ORIGIN !== `https://us-central1-${project}.cloudfunctions.net` ||
    (env.ADMIN_ORIGIN ?? PRODUCTION_ADMIN_ORIGIN) !== origin
  )
    return null;
  return development ? "development" : "production";
}

// The runtime decompresses a gzip reply before boundedJson reads it, and the
// decompressed size bound still applies. Gzip cuts Cloud Run egress.
const publicDecisionHeaders = (secret: string) => ({
  "content-type": "application/json",
  "accept-encoding": "gzip",
  "x-njpbs-cms-edge": secret,
});

export class PublicContentEntrypoint extends WorkerEntrypoint<CmsApiEnv> {
  /** Private service binding only. No HTTP request exposes these admissions. */
  async consumeReleaseViewer(ip: string, budgetMs: number): Promise<ReleaseAdmissionReply> {
    return this.releaseAdmission("viewer", budgetMs, ip);
  }
  async consumeReleaseAuthority(budgetMs: number): Promise<ReleaseAdmissionReply> {
    return this.releaseAdmission("authority", budgetMs);
  }
  async consumeReleaseProof(budgetMs: number): Promise<ReleaseAdmissionReply> {
    return this.releaseAdmission("proof", budgetMs);
  }
  private async releaseAdmission(
    role: "viewer" | "authority" | "proof",
    budgetMs: number,
    ip?: string,
  ): Promise<ReleaseAdmissionReply> {
    try {
      if (!pageReaderEnvironment(this.env) || !Number.isSafeInteger(budgetMs) || budgetMs < 1 || budgetMs > 3_000) {
        const refusal = new ReleaseRateRefusal(503, 1, "malformed");
        reportReleaseRateRefusal(role, refusal);
        throw refusal;
      }
      await consumeReleaseRate(this.env, role, performance.now() + budgetMs, ip);
      return { status: 200 };
    } catch (error) {
      return {
        status: error instanceof ReleaseRateRefusal ? error.status : 503,
        retryAfterSeconds: error instanceof ReleaseRateRefusal ? error.retryAfterSeconds : 1,
      };
    }
  }
  /** Private binding only. All visitors of the site share one answer about the PBS donation form. */
  async getDonationHealth(): Promise<DonationHealth> {
    return this.env.RATE_LIMITERS.getByName("donation-health").donationHealth();
  }
  /** Private binding only. The default HTTP router exposes no selector mode. */
  async getReleaseSelector(budgetMs = 3_000, proof = false): Promise<SelectorReceipt> {
    const deadline = performance.now() + budgetMs;
    const environment = pageReaderEnvironment(this.env);
    if (
      this.env.PUBLIC_RELEASE_READERS_ENABLED !== "true" ||
      !environment ||
      !this.env.CMS_EDGE_ORIGIN_SECRET?.trim() ||
      !Number.isSafeInteger(budgetMs) ||
      budgetMs < 1 ||
      budgetMs > 3_000 ||
      typeof proof !== "boolean"
    )
      throw new PublicContentRpcError("Release selector request was refused");
    await consumeReleaseRate(this.env, proof ? "proof" : "rpc", deadline);
    const remaining = Math.floor(deadline - performance.now());
    if (remaining < 1) throw new PublicContentRpcError("Release selector is unavailable");
    const response = await fetch(`${this.env.FUNCTIONS_ORIGIN}/${PUBLIC_CONTENT_FUNCTION}`, {
      method: "POST",
      headers: publicDecisionHeaders(this.env.CMS_EDGE_ORIGIN_SECRET),
      redirect: "manual",
      body: JSON.stringify({ mode: "release-selector-v2" }),
      signal: AbortSignal.timeout(remaining),
    });
    if (!response.ok) throw new PublicContentRpcError("Release selector is unavailable");
    return parseSelectorReceipt(await boundedJson(response, 32 * 1024), environment);
  }

  async getNoBuildCodePost(path: string, rendererSha: string, method = "GET"): Promise<CodePostReply> {
    if (
      !pageReaderEnvironment(this.env) ||
      !this.env.CMS_EDGE_ORIGIN_SECRET?.trim() ||
      typeof path !== "string" ||
      path.length > 512 ||
      !postSlugForPath(path) ||
      !/^[a-f0-9]{40}$/.test(rendererSha) ||
      !["GET", "HEAD"].includes(method)
    )
      throw new PublicContentRpcError("Code Post request was refused");
    const response = await fetch(`${this.env.FUNCTIONS_ORIGIN}/${PUBLIC_CONTENT_FUNCTION}`, {
      method: "POST",
      headers: publicDecisionHeaders(this.env.CMS_EDGE_ORIGIN_SECRET),
      redirect: "manual",
      body: JSON.stringify({ mode: "no-build-code-post-v1", path, rendererSha, method }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new PublicContentRpcError("Code Post context is unavailable");
    const value = (await boundedJson(response, 8 * 1024 * 1024)) as CodePostReply;
    if (
      !value ||
      !["pass", "code-post-unavailable", "code-post", "code-post-alias"].includes(value.kind) ||
      ((value.kind === "code-post" || value.kind === "code-post-alias") &&
        (value.receipt?.rendererSha !== rendererSha || value.receipt.path !== path))
    )
      throw new PublicContentRpcError("Invalid code Post context");
    return value;
  }

  /** The approved projection a public dataset download serves, or why there is none (#1179). */
  async getDatasetDownload(
    request: DatasetDownloadRequest,
    environment: SelectorReceipt["environment"],
    budgetMs = 5_000,
  ): Promise<DatasetDownloadReply> {
    const owner = pageReaderEnvironment(this.env);
    if (
      !owner ||
      owner !== environment ||
      !this.env.CMS_EDGE_ORIGIN_SECRET?.trim() ||
      !isDatasetDownloadRequest(request) ||
      !Number.isSafeInteger(budgetMs) ||
      budgetMs < 1 ||
      budgetMs > 5_000
    ) {
      throw new PublicContentRpcError("Dataset download request was refused");
    }
    const response = await fetch(`${this.env.FUNCTIONS_ORIGIN}/${PUBLIC_CONTENT_FUNCTION}`, {
      method: "POST",
      headers: publicDecisionHeaders(this.env.CMS_EDGE_ORIGIN_SECRET),
      body: JSON.stringify({ mode: "dataset-download-v1", request }),
      redirect: "manual",
      signal: AbortSignal.timeout(budgetMs),
    });
    if (!response.ok) throw new PublicContentRpcError("Public content service is unavailable");
    const value = (await boundedJson(response, 1024 * 1024)) as { kind?: unknown; projection?: unknown };
    if (value?.kind === "missing" || value?.kind === "gone") return { kind: value.kind };
    const projection = value?.projection;
    const table = isPublicTableRelease(projection);
    if (
      value?.kind !== "download" ||
      !(table || isDatasetPublicProjection(projection)) ||
      projection.datasetId !== request.datasetId ||
      (request.releaseId !== null && projection.releaseId !== request.releaseId) ||
      (request.revision !== null && projection.revision !== request.revision) ||
      !datasetReleaseDownloadable(table ? projection.reuse : projection.release.reuse)
    )
      throw new PublicContentRpcError("Invalid dataset download reply");
    return { kind: "download", projection };
  }

  /** What the public address of a plugin embed shows (docs/cms/plugins.md, "Framed embeds"). */
  async getPluginEmbed(
    request: PluginEmbedRequest,
    environment: SelectorReceipt["environment"],
  ): Promise<PluginEmbedReply> {
    const owner = pageReaderEnvironment(this.env);
    if (!owner || owner !== environment || !this.env.CMS_EDGE_ORIGIN_SECRET?.trim() || !isPluginEmbedRequest(request))
      throw new PublicContentRpcError("Plugin embed request was refused");
    const response = await fetch(`${this.env.FUNCTIONS_ORIGIN}/${PLUGIN_FILE_FUNCTION}`, {
      method: "POST",
      headers: publicDecisionHeaders(this.env.CMS_EDGE_ORIGIN_SECRET),
      body: JSON.stringify({ mode: "plugin-embed-v1", request }),
      redirect: "manual",
      // The first read after a quiet time unpacks the build.
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new PublicContentRpcError("Plugin embed service is unavailable");
    const value = (await boundedJson(response, MAX_PLUGIN_EMBED_REPLY_BYTES)) as Record<string, unknown> | null;
    const { kind, projection, html, base64 } = value ?? {};
    if (kind === "missing" || kind === "gone") return { kind };
    if (request.file !== null) {
      if (kind === "file" && typeof base64 === "string") return { kind, base64 };
    } else if (kind === "page" && typeof html === "string" && html) return { kind, html };
    else if (kind === "figure" && isDatasetPublicProjection(projection) && projection.datasetId === request.datasetId)
      return { kind, projection };
    throw new PublicContentRpcError("Invalid plugin embed reply");
  }

  /** The datasets that a published page uses, for the public list. */
  async getDatasetList(environment: SelectorReceipt["environment"]): Promise<DatasetListEntry[]> {
    const owner = pageReaderEnvironment(this.env);
    if (!owner || owner !== environment || !this.env.CMS_EDGE_ORIGIN_SECRET?.trim())
      throw new PublicContentRpcError("Dataset list request was refused");
    const response = await fetch(`${this.env.FUNCTIONS_ORIGIN}/${PUBLIC_CONTENT_FUNCTION}`, {
      method: "POST",
      headers: publicDecisionHeaders(this.env.CMS_EDGE_ORIGIN_SECRET),
      body: JSON.stringify({ mode: "dataset-list-v1" }),
      redirect: "manual",
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) throw new PublicContentRpcError("Public content service is unavailable");
    const value = (await boundedJson(response, 1024 * 1024)) as { datasets?: unknown };
    if (!isDatasetList(value?.datasets)) throw new PublicContentRpcError("Invalid dataset list reply");
    return value.datasets;
  }

  /** True when the owned content at this path is withdrawn now. A failure is unknown, never "visible". */
  async getPublicAbsence(path: string): Promise<boolean> {
    if (
      !pageReaderEnvironment(this.env) ||
      !this.env.CMS_EDGE_ORIGIN_SECRET?.trim() ||
      typeof path !== "string" ||
      path.length > 512 ||
      !/^\/(?:[^/%?#\\]+\/)+$/.test(path)
    ) {
      throw new PublicContentRpcError("Public absence request was refused");
    }
    const response = await fetch(`${this.env.FUNCTIONS_ORIGIN}/${PUBLIC_CONTENT_FUNCTION}`, {
      method: "POST",
      headers: publicDecisionHeaders(this.env.CMS_EDGE_ORIGIN_SECRET),
      body: JSON.stringify({ mode: "public-absence-v1", path }),
      redirect: "manual",
      // The public Worker ends a stalled check after 10 s and then refuses its copy. This later limit only stops the call.
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) throw new PublicContentRpcError("Public content service is unavailable");
    const value = (await boundedJson(response, 1024)) as { absent?: unknown };
    if (typeof value?.absent !== "boolean") throw new PublicContentRpcError("Invalid public absence reply");
    return value.absent;
  }

  /** The archive story at a Spotlight address, or null. Only where the section is part of the site (#1395). */
  async getArchiveStory(path: string): Promise<unknown> {
    const reply = await this.#readArchive("archive-story-v1", path, /^\/njspotlight\/[a-z0-9-]{1,480}\/$/);
    return (reply as { story?: unknown } | null)?.story ?? null;
  }

  /** One page of an archive author's stories, or null. Only where the section is part of the site (#1395). */
  async getArchiveAuthor(path: string): Promise<unknown> {
    const reply = await this.#readArchive("archive-author-v1", path, /^\/authors\/[a-z0-9-]{1,200}\/[a-z0-9/]{0,20}$/);
    return (reply as { author?: unknown } | null)?.author ?? null;
  }

  /** The first page of each archive author with more than one story. Only where the section is part of the site (#1395). */
  async getArchiveAuthorPaths(): Promise<string[] | null> {
    const reply = await this.#readArchive("archive-author-paths-v1", "/authors/", /^\/authors\/$/);
    return (reply as { paths?: string[] | null } | null)?.paths ?? null;
  }

  /** A search in the NJ Spotlight stories, or null without their database. Only where the section is part of the site (#1395). */
  async searchSpotlight(
    search: SpotlightSearch,
    address: string,
  ): Promise<SpotlightSearchReply | { retryAfterSeconds: number } | null> {
    return this.#readSpotlight(address, (stories) => stories.search(search));
  }

  /** The stories of the NJ Spotlight feed, or null without their database. Only where the section is part of the site (#1395). */
  async getSpotlightFeed(address: string): Promise<SpotlightFeedStory[] | { retryAfterSeconds: number } | null> {
    return this.#readSpotlight(address, (stories) => stories.feed());
  }

  /** The feed of one topic, by the address name of the topic. */
  async getSpotlightTopicFeed(
    slug: string,
    address: string,
  ): Promise<SpotlightTopicFeed | { retryAfterSeconds: number } | null> {
    return this.#readSpotlight(address, (stories) => stories.topicFeed(slug));
  }

  async getSpotlightSitemapYears(
    address: string,
  ): Promise<SpotlightSitemapYears | { retryAfterSeconds: number } | null> {
    return this.#readSpotlight(address, (stories) => stories.sitemapYears());
  }

  async getSpotlightSitemapStories(
    year: string,
    address: string,
  ): Promise<SpotlightSitemapStories | { retryAfterSeconds: number } | null> {
    return this.#readSpotlight(address, (stories) => stories.sitemapStories(year));
  }

  /** One page of the NJ Spotlight section. */
  async getSpotlightNews(
    page: number,
    address: string,
  ): Promise<SpotlightNewsPage | { retryAfterSeconds: number } | null> {
    return this.#readSpotlight(address, (stories) => stories.news(page));
  }

  async getSpotlightTopic(
    slug: string,
    page: number,
    address: string,
  ): Promise<SpotlightTopicPage | { retryAfterSeconds: number } | null> {
    return this.#readSpotlight(address, (stories) => stories.topic(slug, page));
  }

  async getSpotlightTopicSections(
    address: string,
  ): Promise<SpotlightTopicSection[] | { retryAfterSeconds: number } | null> {
    return this.#readSpotlight(address, (stories) => stories.topicSections());
  }

  async getSpotlightTopicSlugs(address: string): Promise<string[] | { retryAfterSeconds: number } | null> {
    return this.#readSpotlight(address, (stories) => stories.topicSlugs());
  }

  /** The number of episodes of each NJ Spotlight podcast. Development only (#1395). */
  async getSpotlightPodcastTotals(
    address: string,
  ): Promise<{ show: string; total: number }[] | { retryAfterSeconds: number } | null> {
    return this.#readSpotlight(address, (stories) => stories.podcastTotals());
  }

  async getSpotlightPodcast(
    show: string,
    page: number,
    address: string,
  ): Promise<PodcastPage | { retryAfterSeconds: number } | null> {
    return this.#readSpotlight(address, (stories) => stories.podcast(show, page));
  }

  async getSpotlightPodcastFeed(
    show: string,
    address: string,
  ): Promise<PodcastFeedEpisode[] | { retryAfterSeconds: number } | null> {
    return this.#readSpotlight(address, (stories) => stories.podcastFeed(show));
  }

  /** The slug that the lists show in place of this story, or null. Each story page asks, so no limit counts it. */
  async getSpotlightMainStory(slug: string): Promise<string | null> {
    if (!spotlightPages(pageReaderEnvironment(this.env)) || !this.env.SPOTLIGHT_STORIES) return null;
    return this.env.SPOTLIGHT_STORIES.getByName("published").mainStory(slug);
  }

  /** The path of this story on the old site, or null. Each story page asks before the move, so no limit counts it. */
  async getSpotlightOldPath(slug: string): Promise<string | null> {
    if (!spotlightPages(pageReaderEnvironment(this.env)) || !this.env.SPOTLIGHT_STORIES) return null;
    return this.env.SPOTLIGHT_STORIES.getByName("published").oldPath(slug);
  }

  /** The slug of the story that had this path on the old site, or null. */
  async getSpotlightStoryAtOldPath(path: string): Promise<string | null> {
    if (!spotlightPages(pageReaderEnvironment(this.env)) || !this.env.SPOTLIGHT_STORIES) return null;
    return this.env.SPOTLIGHT_STORIES.getByName("published").storyAtOldPath(path);
  }

  /** The slug of the story that had this number in WordPress, or null. */
  async getSpotlightStoryWithOldNumber(number: number): Promise<string | null> {
    if (!spotlightPages(pageReaderEnvironment(this.env)) || !this.env.SPOTLIGHT_STORIES) return null;
    return this.env.SPOTLIGHT_STORIES.getByName("published").storyWithOldNumber(number);
  }

  /** The present address of the file that had this path on the old site, or null. */
  async getSpotlightFileAtOldPath(path: string): Promise<string | null> {
    if (!spotlightPages(pageReaderEnvironment(this.env)) || !this.env.SPOTLIGHT_STORIES) return null;
    return this.env.SPOTLIGHT_STORIES.getByName("published").fileAtOldPath(path);
  }

  /** The address name of the topic page for a tag of the old site, or null. */
  async getSpotlightTopicOfOldTag(tag: string): Promise<string | null> {
    if (!spotlightPages(pageReaderEnvironment(this.env)) || !this.env.SPOTLIGHT_STORIES) return null;
    return this.env.SPOTLIGHT_STORIES.getByName("published").topicOfOldTag(tag);
  }

  async #readSpotlight<T>(
    address: string,
    read: (stories: DurableObjectStub<SpotlightStories>) => Promise<T>,
  ): Promise<T | { retryAfterSeconds: number } | null> {
    if (!spotlightPages(pageReaderEnvironment(this.env)) || !this.env.SPOTLIGHT_STORIES) return null;
    const limit = await consume(this.env, "ip", "spotlightSearch", address, Date.now());
    if (!limit.allowed) return { retryAfterSeconds: limit.retryAfterSeconds };
    return read(this.env.SPOTLIGHT_STORIES.getByName("published"));
  }

  async #readArchive(mode: string, path: string, allowed: RegExp): Promise<unknown> {
    if (!spotlightPages(pageReaderEnvironment(this.env))) return null;
    if (!this.env.CMS_EDGE_ORIGIN_SECRET?.trim() || !allowed.test(path))
      throw new PublicContentRpcError("Archive request was refused");
    const response = await fetch(`${this.env.FUNCTIONS_ORIGIN}/${PUBLIC_CONTENT_FUNCTION}`, {
      method: "POST",
      headers: publicDecisionHeaders(this.env.CMS_EDGE_ORIGIN_SECRET),
      body: JSON.stringify({ mode, path }),
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new PublicContentRpcError("Public content service is unavailable");
    return boundedJson(response, 2 * 1024 * 1024);
  }

  async getNoBuildPage(
    path: string,
    rendererSha: string,
    method = "GET",
    includeCacheLease = false,
    scheduleProof = false,
    pageStatus = false,
    includeReuse = false,
    background = false,
  ): Promise<NoBuildPageReply> {
    const environment = pageReaderEnvironment(this.env);
    const schedulePath = ["/_schedule-sources.json", "/schedule/downloads/nj-pbs-schedule.pdf"].includes(path);
    if (
      !environment ||
      !this.env.CMS_EDGE_ORIGIN_SECRET?.trim() ||
      typeof path !== "string" ||
      !path.startsWith("/") ||
      path.length > 512 ||
      /[%?#\\]/.test(path) ||
      !/^[a-f0-9]{40}$/.test(rendererSha) ||
      !["GET", "HEAD"].includes(method) ||
      typeof pageStatus !== "boolean" ||
      (pageStatus && method !== "HEAD") ||
      typeof scheduleProof !== "boolean" ||
      (scheduleProof && (environment !== "development" || !schedulePath || method !== "GET"))
    ) {
      throw new PublicContentRpcError("Dev Page request was refused");
    }
    const response = await fetch(`${this.env.FUNCTIONS_ORIGIN}/${PUBLIC_CONTENT_FUNCTION}`, {
      method: "POST",
      headers: publicDecisionHeaders(this.env.CMS_EDGE_ORIGIN_SECRET),
      body: JSON.stringify({
        mode: "no-build-page-v1",
        path,
        rendererSha,
        method,
        ...(scheduleProof ? { scheduleProof } : {}),
        ...(pageStatus ? { pageStatus } : {}),
        ...(background === true ? { background } : {}),
      }),
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new PublicContentRpcError("Public Page service is unavailable");
    const value = (await boundedJson(
      response,
      (schedulePath ? 24 : 8) * 1024 * 1024 + CONTENT_LINK_DIRECTORY_MAX_BYTES,
    )) as NoBuildPageReply;
    if (schedulePath) {
      if (
        value?.kind !== "schedule-export" ||
        value.path !== path ||
        !/^[a-f0-9]{40}$/.test(value.scheduleReceipt?.code?.commitSha ?? "") ||
        (!scheduleProof && value.scheduleReceipt?.code.commitSha !== rendererSha) ||
        typeof value.bytes !== "string"
      ) {
        throw new PublicContentRpcError("Invalid Page schedule projection");
      }
    } else if (value?.kind === "schedule-unavailable") {
      if (
        value.path !== path ||
        !["schedule", "live"].includes(value.pageId ?? "") ||
        value.receipt ||
        value.contextReceipt ||
        value.bytes
      ) {
        throw new PublicContentRpcError("Invalid Page schedule refusal");
      }
    } else if (
      !value ||
      !["pass", "page", "alias", "gone", "home-sources", "context-page", "context-home-sources", "redirect"].includes(
        value.kind,
      ) ||
      (value.kind !== "pass" && (value.receipt ?? value.contextReceipt)?.rendererSha !== rendererSha)
    )
      throw new PublicContentRpcError("Invalid Page projection");
    delete value.decisionCacheUntil;
    delete value.decisionDigest;
    delete value.decisionReuseUntil;
    delete value.decisionRemovalDigest;
    const until = Number(response.headers.get("x-njpbs-public-decision-valid-until"));
    // The origin's existing cache owns the lifetime. Missing, expired or
    // implausible metadata cannot authorize an edge response-cache hit.
    const now = Date.now();
    if (
      includeCacheLease === true &&
      Number.isSafeInteger(until) &&
      until > now &&
      until <= now + 65_000 &&
      !["schedule-export", "schedule-unavailable"].includes(value.kind)
    ) {
      value.decisionCacheUntil = Math.min(until, now + 60_000);
      const digest = response.headers.get("x-njpbs-public-decision-digest") ?? "";
      const reuseUntil = Number(response.headers.get("x-njpbs-public-decision-reuse-until"));
      if (
        includeReuse === true &&
        ["page", "context-page"].includes(value.kind) &&
        /^[a-f0-9]{64}$/.test(digest) &&
        Number.isSafeInteger(reuseUntil) &&
        reuseUntil > now &&
        reuseUntil <= now + PAGE_REUSE_MAX_MS + 5_000
      ) {
        value.decisionDigest = digest;
        value.decisionReuseUntil = Math.min(reuseUntil, now + PAGE_REUSE_MAX_MS);
        const removalDigest = response.headers.get("x-njpbs-public-decision-removal-digest") ?? "";
        if (value.kind === "page" && /^[a-f0-9]{64}$/.test(removalDigest)) value.decisionRemovalDigest = removalDigest;
      }
    }
    return value;
  }

  /** Whether the control documents behind a stored page are unchanged. Only a plain yes counts.
   * With `removal`, "renewable" says that only an edit elsewhere changed them. */
  async isPublicDecisionCurrent(
    digest: string,
    removal?: { digest: string; pageId: string },
  ): Promise<boolean | "renewable"> {
    pageReaderEnvironment(this.env);
    if (!this.env.CMS_EDGE_ORIGIN_SECRET?.trim() || !/^[a-f0-9]{64}$/.test(digest))
      throw new PublicContentRpcError("Public decision request was refused");
    const response = await fetch(`${this.env.FUNCTIONS_ORIGIN}/${PUBLIC_CONTENT_FUNCTION}`, {
      method: "POST",
      headers: publicDecisionHeaders(this.env.CMS_EDGE_ORIGIN_SECRET),
      body: JSON.stringify({ mode: "public-decision-current-v1", digest, ...(removal ? { removal } : {}) }),
      redirect: "manual",
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) throw new PublicContentRpcError("Public decision service is unavailable");
    const value = (await boundedJson(response, 1024)) as {
      kind?: unknown;
      current?: unknown;
      renewable?: unknown;
    } | null;
    if (value?.kind !== "decision-current") return false;
    if (value.current === true) return true;
    return removal !== undefined && value.renewable === true ? "renewable" : false;
  }

  async getNoBuildPost(
    path: string,
    rendererSha: string,
    method = "GET",
    options?: NoBuildPostReadOptions,
  ): Promise<NoBuildPostReply> {
    const dev =
      this.env.CMS_DEPLOYMENT_ENVIRONMENT === "development" ||
      this.env.FIREBASE_PROJECT_ID === "njpbs-site-dev" ||
      this.env.FUNCTIONS_ORIGIN === "https://us-central1-njpbs-site-dev.cloudfunctions.net" ||
      this.env.ADMIN_ORIGIN === "https://dev-admin.example.org";
    const invalidEnvironment =
      this.env.CMS_DEPLOYMENT_ENVIRONMENT !== undefined &&
      !["production", "development"].includes(this.env.CMS_DEPLOYMENT_ENVIRONMENT);
    if (invalidEnvironment || (dev && staffSiteEnvironment(this.env) !== "development")) {
      throw new PublicContentRpcError("Dev API target was refused");
    }
    if (
      !this.env.CMS_EDGE_ORIGIN_SECRET?.trim() ||
      !path.startsWith("/") ||
      path.length > 512 ||
      !/^[a-f0-9]{40}$/.test(rendererSha) ||
      !["GET", "HEAD"].includes(method)
    ) {
      throw new PublicContentRpcError("Public content request was refused");
    }
    const probe = options && "buildBatchId" in options ? options : undefined;
    const withdrawalCatalog = options && "withdrawalCatalog" in options ? options.withdrawalCatalog : undefined;
    const withdrawnAddresses = options && "withdrawnAddresses" in options ? options.withdrawnAddresses : undefined;
    const meaningWithdrawalSources =
      options && "meaningWithdrawalSources" in options ? options.meaningWithdrawalSources : undefined;
    const retainedAggregate = options && "retainedAggregate" in options ? options.retainedAggregate : undefined;
    const liveRecords = options && "liveRecords" in options ? options.liveRecords : undefined;
    const withdrawnRecords = options && "withdrawnRecords" in options ? options.withdrawnRecords : undefined;
    const withdrawnLinks = options && "withdrawnLinks" in options ? options.withdrawnLinks : undefined;
    const background = options && "background" in options ? options.background : undefined;
    const held = options && "held" in options ? options.held : undefined;
    const response = await fetch(`${this.env.FUNCTIONS_ORIGIN}/${PUBLIC_CONTENT_FUNCTION}`, {
      method: "POST",
      headers: publicDecisionHeaders(this.env.CMS_EDGE_ORIGIN_SECRET),
      body: JSON.stringify({
        mode: "no-build-post-v1",
        path,
        rendererSha,
        method,
        probe,
        withdrawalCatalog,
        withdrawnAddresses,
        meaningWithdrawalSources,
        retainedAggregate,
        liveRecords,
        withdrawnRecords,
        withdrawnLinks,
        background,
        held,
      }),
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new PublicContentRpcError("Public content service is unavailable");
    const value = (await boundedJson(response, 24 * 1024 * 1024)) as NoBuildPostReply;
    if (
      !value ||
      ![
        "pass",
        "post",
        "alias",
        "gone",
        "receipts",
        "partial-receipts",
        "background",
        "record",
        "baseline-probe",
        "static",
      ].includes(value.kind)
    ) {
      throw new PublicContentRpcError("Invalid projection");
    }
    if (
      ["post", "alias", "gone", "receipts", "partial-receipts"].includes(value.kind) &&
      value.receipt?.mode !== "static"
    ) {
      const catalogReceipt =
        value.kind === "partial-receipts" || (value.kind === "receipts" && value.receipt === undefined);
      const catalog = value.catalog;
      const identity = catalogReceipt ? catalog : value.receipt;
      if (
        catalogReceipt &&
        (!catalog ||
          catalog.schemaVersion !== 1 ||
          !Number.isSafeInteger(catalog.generation) ||
          catalog.generation < 1 ||
          !/^[a-f0-9]{64}$/.test(catalog.contextDigest) ||
          !Array.isArray(catalog.posts) ||
          (value.kind === "partial-receipts"
            ? !Array.isArray(catalog.refusedPosts) || !catalog.refusedPosts.length
            : catalog.refusedPosts !== undefined))
      ) {
        throw new PublicContentRpcError("Invalid admission receipt");
      }
      const revision = identity?.admissionRevision;
      const validRevision = Number.isSafeInteger(revision) && revision! > 0;
      // A missing or paused admission must not restore a withdrawn route.
      if ((!validRevision && !(value.kind === "gone" && revision === null)) || identity?.rendererSha !== rendererSha) {
        throw new PublicContentRpcError("Invalid admission receipt");
      }
    }
    delete value.catalogLasts;
    if (value.kind === "receipts" && value.catalog && response.headers.get("x-njpbs-public-catalog-lasts") === "1")
      value.catalogLasts = true;
    return value;
  }

  async getPublishedPage(pageId: string): Promise<PublicPageProjection> {
    return fetchPublicPageProjection(this.env, pageId);
  }
}

const PRODUCTION_ADMIN_ORIGIN = "https://admin.njpbs.org";
const SETTINGS_CONTRACT_HEADER = "x-njpbs-cms-settings-contract";
const SETTINGS_CONTRACT = "newsroom-milestone-v1";
const SETTINGS_CONTRACT_ENDPOINTS = new Set([
  "cmsGetNewsroomBanner",
  "cmsGetSettings",
  "cmsGetCoverageLabels",
  "cmsPublishSettings",
  "cmsSaveSettings",
]);
const ALLOWED_REQUEST_HEADERS = "authorization, content-type, if-match, x-firebase-appcheck";
const EXPOSED_RESPONSE_HEADERS =
  "etag, retry-after, x-njpbs-request-id, x-rate-limit-scope, x-njpbs-cms-settings-contract, x-njpbs-byline-runtime";

function jsonResponse(status: number, body: object, headers: HeadersInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "cache-control": "private, no-store",
      "content-type": "application/json; charset=utf-8",
      ...headers,
    },
  });
}

function allowedOrigin(origin: string, allowLocalOrigins: boolean, adminOrigin = PRODUCTION_ADMIN_ORIGIN): boolean {
  if (adminOrigin === "https://dev-admin.example.org") {
    return origin === adminOrigin || /^https:\/\/(?:[a-z0-9-]+\.)?template-dev-admin\.pages\.dev$/.test(origin);
  }
  if (origin === PRODUCTION_ADMIN_ORIGIN) return true;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.protocol === "https:" && /^(?:[a-z0-9-]+\.)?njpbs-admin\.pages\.dev$/.test(url.hostname)) {
    return true;
  }
  return (
    allowLocalOrigins &&
    url.protocol === "http:" &&
    (url.hostname === "localhost" || url.hostname === "127.0.0.1") &&
    url.port.length > 0
  );
}

function corsHeaders(origin: string | null, allowLocalOrigins: boolean, adminOrigin?: string): Headers {
  const headers = new Headers({
    "access-control-allow-headers": ALLOWED_REQUEST_HEADERS,
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-expose-headers": EXPOSED_RESPONSE_HEADERS,
    "access-control-max-age": "3600",
    vary: "Origin",
  });
  if (origin && allowedOrigin(origin, allowLocalOrigins, adminOrigin)) {
    headers.set("access-control-allow-origin", origin);
  }
  return headers;
}

function withCors(
  response: Response,
  origin: string | null,
  allowLocalOrigins: boolean,
  adminOrigin?: string,
): Response {
  const headers = new Headers(response.headers);
  for (const [name, value] of corsHeaders(origin, allowLocalOrigins, adminOrigin)) {
    headers.set(name, value);
  }
  headers.set("cache-control", "private, no-store");
  headers.set("referrer-policy", "no-referrer");
  headers.set("x-content-type-options", "nosniff");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function bearerToken(request: Request): string | null {
  const authorization = request.headers.get("authorization");
  if (!authorization || authorization.length > 16_384) return null;
  const match = /^Bearer ([^\s]+)$/.exec(authorization);
  return match?.[1] ?? null;
}

function contentTypeAllowed(request: Request, type: EndpointPolicy["contentType"]) {
  const value = request.headers.get("content-type") ?? "";
  if (type !== "multipart" && value.split(";", 1)[0]?.trim().toLowerCase() === "application/json") return true;
  if (type === "json") return false;
  return /^multipart\/form-data\s*;.*\bboundary=(?:"[^"]+"|[^;\s]+)(?:;|$)/i.test(value);
}

function declaredBodyError(request: Request, maxBytes: number): Response | null {
  const declared = request.headers.get("content-length");
  if (declared !== null) {
    const declaredBytes = Number(declared);
    if (!Number.isSafeInteger(declaredBytes) || declaredBytes < 0) {
      return jsonResponse(400, { error: "Content-Length is invalid" });
    }
    if (declaredBytes > maxBytes) {
      return jsonResponse(413, { error: "Request body is too large" });
    }
  }
  return null;
}

async function boundedBody(
  request: Request,
  maxBytes: number,
  admitBytes?: (bytes: number) => Promise<Response | null>,
): Promise<ArrayBuffer | Response> {
  if (!request.body) return new ArrayBuffer(0);

  const reader = request.body.getReader();
  let body = new Uint8Array(Math.min(maxBytes, 64 * 1024));
  let bytesRead = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value?.byteLength) continue;
      if (value.byteLength > maxBytes - bytesRead) {
        await reader.cancel().catch(() => undefined);
        return jsonResponse(413, { error: "Request body is too large" });
      }
      const refused = await admitBytes?.(bytesRead + value.byteLength);
      if (refused) {
        await reader.cancel().catch(() => undefined);
        return refused;
      }
      if (body.byteLength < bytesRead + value.byteLength) {
        const expanded = new Uint8Array(
          Math.min(maxBytes, Math.max(body.byteLength * 2, bytesRead + value.byteLength)),
        );
        expanded.set(body);
        body = expanded;
      }
      body.set(value, bytesRead);
      bytesRead += value.byteLength;
    }
  } catch {
    return jsonResponse(400, { error: "Request body could not be read" });
  } finally {
    reader.releaseLock();
  }

  return body.buffer.slice(0, bytesRead);
}

async function hashedName(scope: "actor" | "ip", rateClass: RateClass, value: string): Promise<string> {
  const bytes = new TextEncoder().encode(`${scope}\0${rateClass}\0${value}`);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const encoded = btoa(String.fromCharCode(...digest))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
  return `v1:${scope}:${rateClass}:${encoded}`;
}

async function consume(
  env: CmsApiEnv,
  scope: "actor" | "ip",
  rateClass: RateClass,
  value: string,
  nowMs: number,
  cost = 1,
): Promise<ConsumeResult> {
  const policy = RATE_POLICIES[rateClass][scope];
  const name = await hashedName(scope, rateClass, value);
  return env.RATE_LIMITERS.getByName(name).consume({
    ...policy,
    nowMs,
    cost,
  });
}

// The person's row comes first, so a refused person never spends the office row.
async function consumeStaff(
  env: CmsApiEnv,
  rateClass: RateClass,
  uid: string,
  ip: string | null,
  nowMs: number,
): Promise<ConsumeResult & { scope: "actor" | "ip" }> {
  const actor = await consume(env, "actor", rateClass, uid, nowMs);
  if (!actor.allowed) return { ...actor, scope: "actor" };
  return { ...(await consume(env, "ip", rateClass, ip || "missing", nowMs)), scope: "ip" };
}

function sourcePosterCost(endpoint: string, body: ArrayBuffer): number {
  if (endpoint !== "cmsListSourceMedia") return 0;
  try {
    const value = JSON.parse(new TextDecoder().decode(body));
    if (value?.posters !== true) return 0;
    if (value.assetId !== undefined) return 1;
    // Match the Function's default and ceiling. Invalid limits are charged at
    // the ceiling; request validation remains with the Function.
    const limit = value.limit === undefined ? 30 : value.limit;
    return Number.isSafeInteger(limit) && limit >= 1 && limit <= 100 ? limit : 100;
  } catch {
    return 0;
  }
}

function isVideoSearchManifest(endpoint: string, body: ArrayBuffer): boolean {
  if (endpoint !== "cmsGetVideoSearchCorpus") return false;
  try {
    return JSON.parse(new TextDecoder().decode(body))?.action === "manifest";
  } catch {
    return false;
  }
}

// Only `liveBlogUpdate: true` selects the direct path in the Function; any
// other value is refused there before work starts.
function isLiveBlogUpdate(endpoint: string, body: ArrayBuffer): boolean {
  if (endpoint !== "cmsSaveContent") return false;
  try {
    return JSON.parse(new TextDecoder().decode(body))?.liveBlogUpdate === true;
  } catch {
    return false;
  }
}

function clientIp(request: Request): string | null {
  // Cloudflare writes this header at the edge. A missing value still shares
  // one restrictive bucket, but it is not forwarded as an audit address.
  return request.headers.get("cf-connecting-ip")?.trim() || null;
}

function logEvent(event: Record<string, unknown>) {
  console.log(JSON.stringify(event));
}

function scheduleAcceptedPreviewWake({
  endpoint,
  status,
  headers,
  env,
  ctx,
  requestId,
  now,
}: {
  endpoint: string;
  status: number;
  headers: Headers;
  env: CmsApiEnv;
  ctx?: ExecutionContext;
  requestId: string;
  now: () => number;
}) {
  const wakeSha = headers.get("x-njpbs-preview-wake");
  const wakePair = headers.get("x-njpbs-preview-pair");
  headers.delete("x-njpbs-preview-wake");
  headers.delete("x-njpbs-preview-pair");
  // cmsPreviewStatus answers 202 only to an open editor that asks for a ready
  // renderer. No job is queued yet, so the renderer may start without one.
  const startWhenReady = endpoint === "cmsPreviewStatus";
  if (
    (endpoint === "cmsPreview" || startWhenReady) &&
    status === 202 &&
    wakeSha &&
    /^[a-f0-9]{40}$/.test(wakeSha) &&
    ctx
  ) {
    // Acceptance is already durable. Missing bindings, old targets and wake
    // failures leave this response intact; cron recovers the existing queue.
    try {
      ctx.waitUntil(
        Promise.resolve()
          .then(async () => {
            const wakeStartedAt = now();
            if (wakePair !== null) await wakeAcceptedPreviewPair(env, wakePair, wakeSha, requestId, startWhenReady);
            else {
              if (!env.PREVIEW_RENDERER) throw new Error("Wake binding unavailable");
              await env.PREVIEW_RENDERER.wake(wakeSha, requestId, startWhenReady);
            }
            logEvent({
              event: "cms_preview_wake_completed",
              requestId,
              rendererSha: wakeSha,
              reason: startWhenReady ? "editor" : "preview",
              durationMs: Math.max(0, now() - wakeStartedAt),
            });
          })
          .catch(() => {
            console.warn("CMS preview wake failed", { requestId });
          }),
      );
    } catch {
      console.warn("CMS preview wake could not be scheduled", { requestId });
    }
  }
}

// The Admin's own registerStaffProfile call is only a hint (#4624). A client that skips it still
// reaches the same server decision and the same one-row-per-sign-in key. Each isolate asks once
// per sign-in; the row key absorbs requests from other isolates. An unfinished attempt waits out
// the retry delay, so an account that cannot be admitted cannot spend the admission Function.
const SIGN_IN_AUDIT_MEMORY = 1024;
const SIGN_IN_AUDIT_ENDPOINT = "registerStaffProfile";
const SIGN_IN_AUDIT_TIMEOUT_MS = 20_000;
const SIGN_IN_AUDIT_RETRY_MS = 60_000;

function scheduleSignInAudit({
  nextAttempt,
  sessionKey,
  token,
  ip,
  env,
  ctx,
  fetchOrigin,
  requestId,
  now,
}: {
  nextAttempt: Map<string, number>;
  sessionKey: string;
  token: string;
  ip: string | null;
  env: CmsApiEnv;
  ctx: ExecutionContext;
  fetchOrigin: typeof fetch;
  requestId: string;
  now: () => number;
}) {
  if ((nextAttempt.get(sessionKey) ?? 0) > now()) return;
  if (nextAttempt.size >= SIGN_IN_AUDIT_MEMORY) nextAttempt.clear();
  nextAttempt.set(sessionKey, now() + SIGN_IN_AUDIT_RETRY_MS);
  const headers = new Headers({
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
    "x-njpbs-cms-edge": env.CMS_EDGE_ORIGIN_SECRET!,
    "x-njpbs-request-id": requestId,
  });
  if (ip) headers.set("x-njpbs-client-ip", ip);
  ctx.waitUntil(
    fetchOrigin(`${env.FUNCTIONS_ORIGIN}/${SIGN_IN_AUDIT_ENDPOINT}`, {
      method: "POST",
      headers,
      body: "{}",
      redirect: "manual",
      signal: AbortSignal.timeout(SIGN_IN_AUDIT_TIMEOUT_MS),
    })
      .then(async (response) => {
        // Only a success or a named admission refusal has reached the audit writer. An unverified
        // address writes no row, and neither verification nor a token refresh changes auth_time.
        const reply = (await response.json().catch(() => null)) as { code?: unknown; auditPending?: unknown } | null;
        const refused = response.status === 403 && typeof reply?.code === "string" && reply.code !== "unverified_email";
        if (reply === null || (!response.ok && !refused) || reply.auditPending === true) {
          throw new Error("Sign-in audit incomplete");
        }
        nextAttempt.set(sessionKey, Number.POSITIVE_INFINITY);
      })
      .catch(() => {
        console.warn("CMS sign-in audit failed", { requestId });
      }),
  );
}

export function createCmsApiHandler(deps: HandlerDependencies = {}) {
  const fetchOrigin = deps.fetchOrigin ?? fetch;
  const now = deps.now ?? Date.now;
  const randomUUID = deps.randomUUID ?? crypto.randomUUID.bind(crypto);
  const verifyToken = deps.verifyToken ?? verifyFirebaseIdToken;
  const signInAuditNextAttempt = new Map<string, number>();

  return {
    async fetch(request: Request, env: CmsApiEnv, ctx?: ExecutionContext): Promise<Response> {
      const isDev = env.CMS_DEPLOYMENT_ENVIRONMENT === "development" || env.FIREBASE_PROJECT_ID === "njpbs-site-dev";
      const startedAt = now();
      const requestId = randomUUID();
      const origin = request.headers.get("origin");
      const pathname = new URL(request.url).pathname;
      const route =
        endpointPolicy(pathname) ??
        (pathname === `/${CONTENT_OPS_ENDPOINT}`
          ? { endpoint: CONTENT_OPS_ENDPOINT, policy: CONTENT_OPS_POLICY }
          : null);
      const pluginFile = pathname.startsWith(PLUGIN_FILE_PREFIX);
      const allowLocalOrigins = !isDev && env.ALLOW_LOCAL_ORIGINS === "true";

      const respond = (response: Response, endpoint = "unknown") => {
        const headers = new Headers(response.headers);
        headers.set("x-njpbs-request-id", requestId);
        if (response.status === 401 && SETTINGS_CONTRACT_ENDPOINTS.has(endpoint)) {
          headers.set(SETTINGS_CONTRACT_HEADER, SETTINGS_CONTRACT);
        }
        const adminOrigin = isDev ? "https://dev-admin.example.org" : env.ADMIN_ORIGIN;
        const answer = new Response(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers,
        });
        // The one exit for plugin files: no refusal can leave without the seal.
        const finalResponse = pluginFile
          ? sealPluginResponse(answer, adminOrigin ?? PRODUCTION_ADMIN_ORIGIN)
          : withCors(answer, origin, allowLocalOrigins, adminOrigin);
        logEvent({
          event: "cms_api_request",
          endpoint,
          requestId,
          status: finalResponse.status,
          durationMs: Math.max(0, now() - startedAt),
        });
        return finalResponse;
      };

      if (
        isDev &&
        (env.CMS_DEPLOYMENT_ENVIRONMENT !== "development" ||
          env.FIREBASE_PROJECT_ID !== "njpbs-site-dev" ||
          env.FUNCTIONS_ORIGIN !== "https://us-central1-njpbs-site-dev.cloudfunctions.net" ||
          env.ADMIN_ORIGIN !== "https://dev-admin.example.org" ||
          env.ALLOW_LOCAL_ORIGINS !== "false")
      ) {
        return respond(jsonResponse(503, { error: "Dev API target was refused" }), route?.endpoint);
      }

      if (pathname === "/_internal/record-code") {
        return handlePrivateRecordCode(request, env);
      }
      // The Functions and the fill script save the published NJ Spotlight stories here.
      if (pathname === "/_internal/spotlight-stories" && env.SPOTLIGHT_STORIES)
        return handleSpotlightStories(request, env.CMS_EDGE_ORIGIN_SECRET, env.SPOTLIGHT_STORIES);
      if (pathname === "/_internal/spotlight-files" && env.SPOTLIGHT_STORIES)
        return handleSpotlightFiles(request, env.CMS_EDGE_ORIGIN_SECRET, env.SPOTLIGHT_STORIES);
      // The stories are public, so this read needs no sign-in.
      if (
        spotlightPages(pageReaderEnvironment(env)) &&
        env.SPOTLIGHT_STORIES &&
        request.method === "GET" &&
        pathname.startsWith("/spotlight/")
      ) {
        const limit = await consume(env, "ip", "spotlightSearch", clientIp(request) ?? "missing", startedAt);
        const rows = limit.allowed
          ? await readSpotlightStories(new URL(request.url), env.SPOTLIGHT_STORIES.getByName("published"))
          : null;
        return respond(
          limit.allowed
            ? jsonResponse(rows ? 200 : 404, rows ?? { error: "Endpoint not found" })
            : new Response(null, { status: 429, headers: { "retry-after": String(limit.retryAfterSeconds) } }),
          "spotlightStories",
        );
      }
      if (pathname === "/_internal/spotlight-podcasts" && env.SPOTLIGHT_STORIES)
        return handleSpotlightPodcast(request, env.CMS_EDGE_ORIGIN_SECRET, env.SPOTLIGHT_STORIES);
      if (pluginFile) {
        if (!env.CMS_EDGE_ORIGIN_SECRET?.trim()) return respond(new Response(null, { status: 503 }), "cmsPluginFile");
        try {
          const limit = await consume(env, "ip", "pluginFile", clientIp(request) ?? "missing", startedAt);
          if (!limit.allowed)
            return respond(
              new Response(null, { status: 429, headers: { "retry-after": String(limit.retryAfterSeconds) } }),
              "cmsPluginFile",
            );
        } catch {
          return respond(new Response(null, { status: 503 }), "cmsPluginFile");
        }
        const file = await servePluginFile(request, {
          functionsOrigin: env.FUNCTIONS_ORIGIN,
          edgeSecret: env.CMS_EDGE_ORIGIN_SECRET,
          fetchOrigin,
        });
        return respond(file, "cmsPluginFile");
      }
      if (pathname === LIVE_STREAM_PATH) {
        const streamResponse = (response: Response) => {
          logEvent({
            event: "cms_live_stream_upgrade",
            requestId,
            status: response.status,
            durationMs: Math.max(0, now() - startedAt),
          });
          return response;
        };
        if (env.LIVE_PRODUCTION_STREAM_ENABLED !== "true" || !env.LIVE_PRODUCTION_RELAYS)
          return streamResponse(new Response(null, { status: 503 }));
        const binding = streamBinding(request);
        // Only the outbound native connector subscribes. Browser origins are refused.
        if (
          !binding ||
          origin ||
          request.method !== "GET" ||
          request.headers.get("upgrade")?.toLowerCase() !== "websocket"
        ) {
          return streamResponse(new Response(null, { status: 400 }));
        }
        try {
          const ip = clientIp(request);
          const limited = (limit: ConsumeResult) =>
            streamResponse(
              new Response(null, { status: 429, headers: { "retry-after": String(limit.retryAfterSeconds) } }),
            );
          const refuse = async (status: 401 | 503) => {
            const limit = await consume(env, "ip", "unverified", ip ?? "missing", startedAt);
            return limit.allowed ? streamResponse(new Response(null, { status })) : limited(limit);
          };
          const token = bearerToken(request);
          if (!token) return refuse(401);
          let uid: string;
          let viewOnly: true | undefined;
          try {
            ({ uid, viewOnly } = await verifyToken(token, env.FIREBASE_PROJECT_ID));
          } catch (error) {
            return refuse(error instanceof FirebaseTokenError ? 401 : 503);
          }
          const staffLimit = await consumeStaff(env, "liveProductionConnect", uid, ip, startedAt);
          if (!staffLimit.allowed) return limited(staffLimit);
          if (viewOnly) return streamResponse(new Response(null, { status: 403 }));
          return streamResponse(await env.LIVE_PRODUCTION_RELAYS.getByName(binding.deviceId).fetch(request));
        } catch {
          return streamResponse(new Response(null, { status: 503 }));
        }
      }
      if (pathname === "/health") {
        if (request.method !== "GET" && request.method !== "HEAD") {
          return respond(jsonResponse(405, { error: "Method not allowed" }, { allow: "GET, HEAD" }), "health");
        }
        return respond(
          request.method === "HEAD"
            ? new Response(null, { status: 200 })
            : jsonResponse(200, { ok: true, service: "njpbs-cms-api" }),
          "health",
        );
      }
      // A release deploys this API before Boardwalk, so a tab from the last release can still call a
      // route that the release removed. The preflight must pass, or the browser hides the answer.
      // 410 keeps screens from reading it as a missing record.
      if (!route) {
        if (request.method === "OPTIONS") return respond(new Response(null, { status: 204 }));
        return respond(
          jsonResponse(410, {
            error: "Boardwalk was updated while this page was open. Reload the page to load the new version.",
          }),
        );
      }
      if (origin && !allowedOrigin(origin, allowLocalOrigins, env.ADMIN_ORIGIN)) {
        return respond(jsonResponse(403, { error: "Origin is not allowed" }), route.endpoint);
      }
      if (
        route.endpoint === "cmsSubmitBugReport" &&
        (isDev ||
          env.CMS_DEV_REPORT_INTAKE_MODE !== undefined ||
          new URL(request.url).hostname === "dev-api.example.org" ||
          env.FUNCTIONS_ORIGIN === "https://us-central1-njpbs-site-dev.cloudfunctions.net" ||
          env.ADMIN_ORIGIN === "https://dev-admin.example.org") &&
        (env.CMS_DEPLOYMENT_ENVIRONMENT !== "development" ||
          env.FIREBASE_PROJECT_ID !== "njpbs-site-dev" ||
          env.FUNCTIONS_ORIGIN !== "https://us-central1-njpbs-site-dev.cloudfunctions.net" ||
          env.ADMIN_ORIGIN !== "https://dev-admin.example.org" ||
          env.ALLOW_LOCAL_ORIGINS !== "false" ||
          env.CMS_DEV_REPORT_INTAKE_MODE !== "stored-only")
      ) {
        return respond(jsonResponse(503, { error: "Dev report intake is not configured" }), route.endpoint);
      }
      if (request.method === "OPTIONS") {
        return respond(new Response(null, { status: 204 }), route.endpoint);
      }
      if (isDev && DEV_WITHHELD_ENDPOINTS.has(route.endpoint)) {
        return respond(jsonResponse(404, { error: "Endpoint not found" }), route.endpoint);
      }
      if (request.method !== "POST") {
        return respond(jsonResponse(405, { error: "Method not allowed" }, { allow: "POST, OPTIONS" }), route.endpoint);
      }

      const encoding = request.headers.get("content-encoding");
      if (encoding && encoding.toLowerCase() !== "identity") {
        return respond(jsonResponse(415, { error: "Compressed request bodies are not allowed" }), route.endpoint);
      }
      if (!contentTypeAllowed(request, route.policy.contentType)) {
        return respond(jsonResponse(415, { error: "Content-Type is not allowed" }), route.endpoint);
      }
      const declaredError = declaredBodyError(request, route.policy.maxBytes);
      if (declaredError) return respond(declaredError, route.endpoint);

      const checkLimit = async (
        scope: "ip" | "actor",
        value: string,
        rateClass: RateClass = route.policy.rateClass,
        cost = 1,
      ): Promise<ConsumeResult | Response> => {
        try {
          return await consume(env, scope, rateClass, value, now(), cost);
        } catch {
          console.error("CMS rate limit service failed", { requestId, endpoint: route.endpoint, scope });
          return respond(
            jsonResponse(503, { error: "Request limit service is unavailable. Try again later." }),
            route.endpoint,
          );
        }
      };
      const ip = clientIp(request);
      // Returns the refusal, or null when the row admits the request.
      const spend = async (
        scope: "ip" | "actor",
        value: string,
        rateClass: RateClass = route.policy.rateClass,
        message = "Too many requests. Try again later.",
      ): Promise<Response | null> => {
        const limit = await checkLimit(scope, value, rateClass);
        if (limit instanceof Response) return limit;
        if (limit.allowed) return null;
        return respond(
          jsonResponse(
            429,
            { error: message },
            {
              "retry-after": String(limit.retryAfterSeconds),
              "x-rate-limit-scope": scope,
            },
          ),
          route.endpoint,
        );
      };
      // The person's row comes first, so a refused person never spends the office row.
      const spendStaff = async (uid: string, rateClass?: RateClass, message?: string): Promise<Response | null> =>
        (await spend("actor", uid, rateClass, message)) ?? (await spend("ip", ip ?? "missing", rateClass, message));
      const viewOnlyRefusal = () =>
        respond(
          jsonResponse(403, { error: "This account can only view Boardwalk.", code: "view_only" }),
          route.endpoint,
        );
      const signInRefusal = async (status: number, body: Record<string, unknown>): Promise<Response> =>
        (await spend("ip", ip ?? "missing", "unverified")) ?? respond(jsonResponse(status, body), route.endpoint);

      if (route.policy.auth) {
        // These callers hold no staff token, so their own strict row admits them first.
        const refused = await spend("ip", ip ?? "missing");
        if (refused) return refused;
      }

      const anonymous = route.policy.auth === "anonymous";
      const worker = route.policy.auth === "worker";
      const desktopPairing = route.policy.auth === "desktop-pairing";
      const githubOidc = route.policy.auth === "github-oidc";
      const token = bearerToken(request);
      let uid: string | null = null;
      let authTime: number | undefined;
      let deviceIdentity: true | undefined;
      let viewOnly: true | undefined;
      if (worker) {
        if (!token || !/^[A-Za-z0-9]{48}$/.test(token)) {
          return respond(jsonResponse(401, { error: "Worker authentication required" }), route.endpoint);
        }
      } else if (githubOidc) {
        // The Function checks the signature and claims against the install record; the edge bounds the shape.
        if (!token || token.length > 4096 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) {
          return respond(jsonResponse(401, { error: "GitHub Actions token required" }), route.endpoint);
        }
      } else if (!anonymous && !desktopPairing) {
        if (!token) {
          return signInRefusal(401, { error: "Missing or invalid authorization header", code: "session_expired" });
        }
        try {
          ({ uid, authTime, deviceIdentity, viewOnly } = await verifyToken(token, env.FIREBASE_PROJECT_ID));
        } catch (error) {
          if (error instanceof FirebaseTokenError) {
            return signInRefusal(401, {
              error: error.message,
              code: "session_expired",
              ...(error.reason === "token_expired" ? { reason: error.reason } : {}),
            });
          }
          console.error("Firebase token verification failed", { requestId, error });
          return signInRefusal(503, { error: "Authentication service is unavailable" });
        }

        const refused = await spendStaff(uid);
        if (refused) return refused;
        // Before the body: a refused upload is never received.
        if (viewOnly && !viewOnlyEndpoint(route.endpoint)) return viewOnlyRefusal();
      } else if (anonymous && !request.headers.get("x-firebase-appcheck")?.trim()) {
        return respond(jsonResponse(401, { error: "Missing App Check token" }), route.endpoint);
      }

      if (!env.CMS_EDGE_ORIGIN_SECRET?.trim()) {
        console.error("CMS edge origin secret is missing", { requestId });
        return respond(jsonResponse(503, { error: "CMS API edge is not configured" }), route.endpoint);
      }

      // Initial actor/IP admission already paid for the first 2 MiB. Charge actual
      // received bytes before retaining them, even without a Content-Length.
      let imageUnits = 1;
      const admitImageBytes =
        route.policy.rateClass === "imageUpload"
          ? async (bytes: number): Promise<Response | null> => {
              const units = Math.max(1, Math.ceil(bytes / (2 * 1024 * 1024)));
              const cost = units - imageUnits;
              if (cost <= 0) return null;
              for (const scope of ["actor", "ip"] as const) {
                const limit = await checkLimit(
                  scope,
                  scope === "actor" ? uid! : (ip ?? "missing"),
                  "imageUpload",
                  cost,
                );
                if (limit instanceof Response) return limit;
                if (!limit.allowed) {
                  // A streamed refusal already spent some units. Let a retry rebuild
                  // enough allowance for a whole maximum-size upload, rather than
                  // repeatedly consuming its partial budget and never finishing.
                  const wholeUpload = Math.ceil(route.policy.maxBytes / (2 * 1024 * 1024));
                  const retryAfterSeconds = Math.max(
                    limit.retryAfterSeconds,
                    Math.ceil((wholeUpload - limit.remaining) / RATE_POLICIES.imageUpload[scope].refillPerSecond),
                  );
                  return jsonResponse(
                    429,
                    { error: "Too many image upload bytes. Try again later." },
                    {
                      "retry-after": String(retryAfterSeconds),
                      "x-rate-limit-scope": scope,
                    },
                  );
                }
              }
              imageUnits = units;
              return null;
            }
          : undefined;
      let body: ArrayBuffer | Response | null = await boundedBody(request, route.policy.maxBytes, admitImageBytes);
      if (body instanceof Response) return respond(body, route.endpoint);
      if (viewOnly) {
        body = viewOnlyBody(route.endpoint, body);
        if (!body) return viewOnlyRefusal();
      }

      // A client's own admission call can fail before it reaches the audit writer, so it never
      // stands in for this check. A studio connector is not a person signing in.
      if (uid && authTime !== undefined && !deviceIdentity && ctx && route.endpoint !== SIGN_IN_AUDIT_ENDPOINT) {
        scheduleSignInAudit({
          nextAttempt: signInAuditNextAttempt,
          sessionKey: `${uid}:${authTime}`,
          token: token!,
          ip,
          env,
          ctx,
          fetchOrigin,
          requestId,
          now,
        });
      }

      if (isVideoSearchManifest(route.endpoint, body)) {
        const refused = await spendStaff(uid!, "videoSearchManifest", "Too many search refreshes. Try again later.");
        if (refused) return refused;
      }

      // A live blog update and a publish through the content API spend the same budget as a
      // publish from Boardwalk, in addition to the mutation budget.
      if (
        isLiveBlogUpdate(route.endpoint, body) ||
        (route.endpoint === CONTENT_OPS_ENDPOINT && isContentOpsPublish(body))
      ) {
        const refused = await spendStaff(uid!, "publish");
        if (refused) return refused;
      }

      const posterCost = sourcePosterCost(route.endpoint, body);
      if (posterCost > 0) {
        // Refused actors do not spend the shared IP poster budget.
        for (const scope of ["actor", "ip"] as const) {
          const value = scope === "ip" ? (ip ?? "missing") : (uid ?? "missing");
          const limit = await checkLimit(scope, value, "sourcePosters", posterCost);
          if (limit instanceof Response) return limit;
          if (!limit.allowed) {
            // Keep the list available through the existing tile fallback.
            // A positive cost already proved this is a parsed poster request.
            const plainList = JSON.parse(new TextDecoder().decode(body));
            delete plainList.posters;
            body = new TextEncoder().encode(JSON.stringify(plainList)).buffer;
            break;
          }
        }
      }

      if (route.endpoint === "cmsListBylineAuthors" && env.CMS_BYLINE_EDGE_ENABLED === "true") {
        if (token && uid && authTime !== undefined && env.FIREBASE_WEB_API_KEY) {
          let stage = "request";
          try {
            const result = await readBylineDirectory({
              token,
              uid,
              authTime,
              apiKey: env.FIREBASE_WEB_API_KEY,
              projectId: env.FIREBASE_PROJECT_ID,
              body,
              fetcher: fetchOrigin,
              onStage: (current) => {
                stage = current;
              },
            });
            return respond(
              jsonResponse(
                200,
                { ...result },
                {
                  "x-njpbs-byline-runtime": "cloudflare",
                },
              ),
              route.endpoint,
            );
          } catch (error) {
            console.warn("CMS byline edge read failed", { requestId, stage, reason: bylineFailureReason(error) });
          }
        } else {
          console.warn("CMS byline edge read is not configured", { requestId });
        }
      }

      const forwardHeaders = new Headers({
        "content-type": viewOnly ? "application/json" : request.headers.get("content-type")!,
        "x-njpbs-cms-edge": env.CMS_EDGE_ORIGIN_SECRET,
        "x-njpbs-request-id": requestId,
      });
      if (token) forwardHeaders.set("authorization", `Bearer ${token}`);
      if (ip) forwardHeaders.set("x-njpbs-client-ip", ip);
      if (route.endpoint === CONTENT_OPS_ENDPOINT) {
        // Each nested video copy spends the lifecycle budget a direct copy request spends.
        const chargeVideoCopy = async (): Promise<Response | null> => {
          for (const scope of ["actor", "ip"] as const) {
            let limit: ConsumeResult;
            try {
              // Copies run long, so each charge uses the current time, not the request start.
              limit = await consume(env, scope, "lifecycle", scope === "ip" ? (ip ?? "missing") : uid!, now());
            } catch {
              console.error("CMS rate limit service failed", { requestId, endpoint: route.endpoint, scope });
              return jsonResponse(503, { error: "Request limit service is unavailable. Try again later." });
            }
            if (!limit.allowed) {
              return jsonResponse(
                429,
                { error: "Too many video copies in a short time. Try again later." },
                {
                  "retry-after": String(limit.retryAfterSeconds),
                  "x-rate-limit-scope": scope,
                },
              );
            }
          }
          return null;
        };
        return respond(
          await handleContentOps({
            body,
            token: token!,
            uid: uid!,
            projectId: env.FIREBASE_PROJECT_ID,
            functionsOrigin: env.FUNCTIONS_ORIGIN,
            forwardHeaders,
            fetcher: (input, init) => fetchOrigin(input, init),
            now,
            randomUUID,
            chargeVideoCopy,
          }),
          route.endpoint,
        );
      }
      const ifMatch = request.headers.get("if-match");
      if (ifMatch) forwardHeaders.set("if-match", ifMatch);
      const appCheck = request.headers.get("x-firebase-appcheck");
      if (appCheck) forwardHeaders.set("x-firebase-appcheck", appCheck);

      // Only opted-in addressed status waits receive the longer origin budget.
      // The Function keeps its own five-second bound if disconnect propagation fails.
      let statusWait = false;
      if (route.endpoint === "cmsPreviewStatus") {
        try {
          const statusBody = JSON.parse(new TextDecoder().decode(body));
          statusWait =
            statusBody.pageId === undefined &&
            typeof statusBody.queueId === "string" &&
            Number.isInteger(statusBody.waitMs) &&
            statusBody.waitMs > 0 &&
            statusBody.waitMs <= 5000 &&
            ["pending", "building"].includes(statusBody.observedStatus);
        } catch {
          /* Body validation stays with the Function. */
        }
      }
      let upstream: Response;
      try {
        upstream = await fetchOrigin(`${env.FUNCTIONS_ORIGIN}/${route.endpoint}`, {
          method: "POST",
          headers: forwardHeaders,
          body,
          redirect: "manual",
          ...(statusWait ? { signal: AbortSignal.any([request.signal, AbortSignal.timeout(10000)]) } : {}),
        });
      } catch (error) {
        console.error("CMS Function request failed", { requestId, error });
        return respond(jsonResponse(502, { error: "CMS service is unavailable" }), route.endpoint);
      }

      const responseHeaders = new Headers(upstream.headers);
      if (
        route.endpoint === "cmsLiveProduction" &&
        upstream.ok &&
        isLiveCommandRequest(body) &&
        env.LIVE_PRODUCTION_STREAM_ENABLED === "true" &&
        env.LIVE_PRODUCTION_RELAYS &&
        ctx
      ) {
        // Admission is already durable. A missed wake is recovered by the same one-second journal scan.
        const relay = env.LIVE_PRODUCTION_RELAYS;
        ctx.waitUntil(
          readLiveReply(upstream.clone())
            .then(async (result) => {
              const command = result.command ? parseLiveCommand(result.command) : undefined;
              if (command)
                await relay.getByName(command.deviceId).notify({
                  sessionId: command.sessionId,
                  deviceId: command.deviceId,
                  sessionGeneration: command.sessionGeneration,
                  mappingVersion: command.mappingVersion,
                });
            })
            .catch(() => {
              console.warn("Live production wake unavailable", { requestId });
            }),
        );
      }
      scheduleAcceptedPreviewWake({
        endpoint: route.endpoint,
        status: upstream.status,
        headers: responseHeaders,
        env,
        ctx,
        requestId,
        now,
      });
      for (const name of [...responseHeaders.keys()]) {
        if (name.toLowerCase().startsWith("access-control-")) {
          responseHeaders.delete(name);
        }
      }
      return respond(
        new Response(upstream.body, {
          status: upstream.status,
          statusText: upstream.statusText,
          headers: responseHeaders,
        }),
        route.endpoint,
      );
    },
  };
}

export default createCmsApiHandler();
