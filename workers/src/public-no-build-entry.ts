import { spotlightMoved, spotlightPages } from "../../packages/content-core/src/spotlight-move";
import { withoutEndedSections } from "./ended-sections";
import { publicRecordFamily, readDurableRecordAuthority } from "./durable-record-withdrawals";
import { servePublicRequest } from "./public-worker";
import { createNoBuildPageWorker, isPageScheduleExportPath } from "./no-build-page-worker";
import { readDurablePageWithdrawal } from "./durable-page-withdrawals";
import { publicationTarget } from "../../functions/lib/publication-target";
import { createTransitionalPostReadWorker } from "./transitional-post-read-worker";
import {
  renderPublishedPost,
  renderPublishedPostIndex,
  renderPublishedPage,
  renderPublicPageContext,
  renderPublishedRecordFamily,
  rendererSha,
} from "../../site/.public-post-renderer/server/entry.mjs";
import type { PublicContentEntrypoint } from "../../cms-api/src/index";
import { readDurablePostWithdrawal, readDurableWithdrawnSlugs } from "./durable-post-withdrawals";
import { createNoBuildCodePostWorker } from "./no-build-code-post-worker";
import { createPublicContentLastGood } from "./public-content-last-good";
import { createContentBaselineAssetReader } from "./public-content-baseline";
import { archiveAuthorResponse } from "./public-archive-author";
import { archiveListResponse, withArchiveSitemap } from "./public-archive-lists";
import { archiveSearchPageRequest, archiveSearchResponse } from "./public-archive-search";
import { oldLinkResponse } from "./public-archive-old-links";
import { archiveStoryResponse } from "./public-archive-story";
import { spotlightMainAddress, withMainStory } from "./public-archive-double";
import { archivePodcastResponse } from "./public-archive-podcast";
import { archiveTopicResponse } from "./public-archive-topic";
import { pendingAuthorResponse } from "./public-author-pending";
import { holdLargeFiles } from "./held-large-files";
import { rollbackCacheControl, rollbackProbe, rollbackRead, versionedProof } from "./rollback-proof";
import { createDonationHealthReader, serveDonationDocument } from "./public-donation-fallback";
import { createDatasetDownloadReader } from "./public-dataset-download";
import { createFeedImageReader } from "./public-feed-image";
import { captionsResponse } from "./public-captions";
import { createPluginEmbedReader } from "./public-plugin-embed";
import { admitReleaseAuthority, admitReleaseIngress } from "./public-release-rate-control";
import { storyUnavailableResponse } from "./public-story-unavailable";
import { attributeUnavailable, withUnavailableReason } from "./public-unavailable-reason";

type PublicEnv = Omit<Env, "CMS_API"> & {
  CMS_API: Service<typeof PublicContentEntrypoint>;
  NO_BUILD_POST_RENDERER_SHA?: string;
  NO_BUILD_PAGE_RENDERER_SHA?: string;
  NO_BUILD_CODE_POST_RENDERER_SHA?: string;
  NO_BUILD_RECORD_RENDERER_SHA?: string;
  /** Set only by the development upload; production leaves it unset. */
  PUBLICATION_ENVIRONMENT?: string;
  CF_VERSION_METADATA?: WorkerVersionMetadata;
};
type Target = ReturnType<typeof publicationTarget>;
const donationHealthFor = ({ projectId, origin }: Target) => createDonationHealthReader(projectId, origin);
const donationHealth = {
  production: donationHealthFor(publicationTarget("production")),
  development: donationHealthFor(publicationTarget("development")),
};

export default {
  async fetch(request: Request, env: PublicEnv, ctx: ExecutionContext): Promise<Response> {
    const target = publicationTarget(env.PUBLICATION_ENVIRONMENT === "development" ? "development" : "production");
    const url = new URL(request.url);
    if (url.origin !== target.origin)
      return new Response(null, { status: 404, headers: { "cache-control": "no-store" } });
    // Only development answers the version-selected rollback proof reads.
    const read = target.environment === "development" ? rollbackRead(url, request.method) : null;
    const probe = request.headers.get(rollbackProbe);
    if (!read || !probe || request.headers.get("cache-control") !== rollbackCacheControl) {
      return attributeUnavailable(
        withoutEndedSections(
          await serveDonationDocument(
            request,
            (document) => serve(document, env, ctx, target, false),
            donationHealth[target.environment],
            ctx,
          ),
        ),
      );
    }
    const version = env.CF_VERSION_METADATA?.id;
    if (!version || probe !== (read === "edge" ? "current" : version)) {
      return versionedProof(
        withUnavailableReason(new Response(null, { status: 503 }), "proof-version-mismatch"),
        version,
      );
    }
    try {
      return attributeUnavailable(versionedProof(await serve(request, env, ctx, target, read === "schedule"), version));
    } catch {
      return versionedProof(withUnavailableReason(new Response(null, { status: 503 }), "proof-serve-failed"), version);
    }
  },
} satisfies ExportedHandler<PublicEnv>;

/** The sitemap line and the main address of a story, for the section before and after the move. */
async function withSpotlightAddresses(
  request: Request,
  page: Response,
  moved: boolean,
  env: PublicEnv,
): Promise<Response> {
  const mapped = moved ? await withArchiveSitemap(request, page) : page;
  // The header of a Post proves its exact bytes, so only a story from the archive can change here.
  if (mapped.headers.has("x-njpbs-html-sha256")) return mapped;
  return withMainStory(request, mapped, (slug) => spotlightMainAddress(slug, moved, env.CMS_API));
}

/** The question whether this site has a page at a path, from the reader who sent the request. */
function pageCheck(request: Request, path: string): Request {
  // Some pages count their reads for each visitor. Without the address, all visitors share one count.
  const address = request.headers.get("cf-connecting-ip");
  const headers = new Headers(address ? { "cf-connecting-ip": address } : undefined);
  return new Request(new URL(path, request.url), { method: "HEAD", headers });
}

/** The pages of the topics and the podcasts of NJ Spotlight. */
async function archivePages(
  request: Request,
  api: PublicEnv["CMS_API"],
  fetchAsset: (request: Request) => Promise<Response>,
): Promise<Response | null> {
  return (
    (await archiveTopicResponse(
      request,
      {
        news: (page, address) => api.getSpotlightNews(page, address),
        topic: (slug, page, address) => api.getSpotlightTopic(slug, page, address),
        sections: (address) => api.getSpotlightTopicSections(address),
      },
      fetchAsset,
    )) ??
    archivePodcastResponse(
      request,
      {
        totals: (address) => api.getSpotlightPodcastTotals(address),
        show: (slug, page, address) => api.getSpotlightPodcast(slug, page, address),
        feed: (slug, address) => api.getSpotlightPodcastFeed(slug, address),
      },
      fetchAsset,
    )
  );
}

/** Reads a public file from the media host. */
const readMedia = (address: string, method: "GET" | "HEAD") =>
  fetch(address, { method, redirect: "manual", signal: AbortSignal.timeout(method === "HEAD" ? 3_000 : 10_000) });

async function serve(
  request: Request,
  env: PublicEnv,
  ctx: ExecutionContext,
  target: Target,
  scheduleProof: boolean,
): Promise<Response> {
  const admit = async (viewerRequest: Request) => {
    const deadline = performance.now() + 3_000;
    await admitReleaseIngress(viewerRequest, env.CMS_API, deadline);
    await admitReleaseAuthority(env.CMS_API, deadline);
  };
  const shared = {
    origin: target.origin,
    cache: caches.default,
    waitUntil: (task: Promise<unknown>) => ctx.waitUntil(task),
  };
  const embed = await createPluginEmbedReader({
    ...shared,
    admit,
    read: (wanted) => env.CMS_API.getPluginEmbed(wanted, target.environment),
  })(request);
  if (embed) return embed;
  const download = await createDatasetDownloadReader({
    ...shared,
    admit,
    read: (wanted) => env.CMS_API.getDatasetDownload(wanted, target.environment),
    list: () => env.CMS_API.getDatasetList(target.environment),
  })(request);
  if (download) return download;
  const feedImage = await createFeedImageReader({
    ...shared,
    admit: (viewerRequest) => admitReleaseIngress(viewerRequest, env.CMS_API, performance.now() + 3_000),
    readMedia,
    images: env.IMAGES,
  })(request);
  if (feedImage) return feedImage;
  const captions = await captionsResponse(request, target.environment, readMedia);
  if (captions) return captions;
  const spotlight = spotlightPages(target.environment);
  if (spotlight) {
    const list = await archiveListResponse(
      request,
      {
        feed: (address) => env.CMS_API.getSpotlightFeed(address),
        topicFeed: (slug, address) => env.CMS_API.getSpotlightTopicFeed(slug, address),
        years: (address) => env.CMS_API.getSpotlightSitemapYears(address),
        stories: (year, address) => env.CMS_API.getSpotlightSitemapStories(year, address),
        authors: () => env.CMS_API.getArchiveAuthorPaths(),
        topics: (address) => env.CMS_API.getSpotlightTopicSlugs(address),
      },
      caches.default,
    );
    if (list) return list;
  }
  const assets = (assetRequest: Request) => env.ASSETS.fetch(assetRequest);
  const fetchAsset = env.DURABLE_POST_WITHDRAWALS
    ? createContentBaselineAssetReader({
        target,
        rendererSha,
        store: env.DURABLE_POST_WITHDRAWALS,
        fetchAsset: assets,
      })
    : assets;
  if (spotlight) {
    const list = await archivePages(request, env.CMS_API, fetchAsset);
    if (list) return list;
  }
  const hubRequest = () => new Request(new URL("/data-hub/", request.url));
  let hubPage: (() => Promise<Response | null>) | undefined;
  if (
    env.NO_BUILD_PAGE_RENDERER_SHA ||
    env.DURABLE_POST_WITHDRAWALS ||
    isPageScheduleExportPath(new URL(request.url).pathname)
  ) {
    const pages = createNoBuildPageWorker({
      target,
      rendererSha,
      cache: caches.default,
      rendererReady: env.NO_BUILD_PAGE_RENDERER_SHA === rendererSha,
      withdrawalsOnly: !env.NO_BUILD_PAGE_RENDERER_SHA,
      render: renderPublishedPage,
      renderContext: renderPublicPageContext,
      fetchAsset,
      lastGood: env.DURABLE_POST_WITHDRAWALS
        ? createPublicContentLastGood({
            store: env.DURABLE_POST_WITHDRAWALS,
            target,
            rendererSha,
          })
        : undefined,
      waitUntil: (task) => ctx.waitUntil(task),
      readWithdrawal: (path) => readDurablePageWithdrawal(env.DURABLE_POST_WITHDRAWALS, target.workerName, path),
      readAbsence: (path) => env.CMS_API.getPublicAbsence(path),
      scheduleProof,
      getDecision: (path, method, pageStatus, background) =>
        env.CMS_API.getNoBuildPage(path, rendererSha, method, true, scheduleProof, pageStatus, true, background),
      isDecisionCurrent: (digest, removal) => env.CMS_API.isPublicDecisionCurrent(digest, removal),
    });
    hubPage = async () => (await pages.fetch(hubRequest())) ?? fetchAsset(hubRequest());
    const response = await pages.fetch(request);
    if (response) return response;
  }
  const codePosts = createNoBuildCodePostWorker({
    target,
    rendererSha,
    render: renderPublishedPost,
    rendererReady: !env.NO_BUILD_POST_RENDERER_SHA || env.NO_BUILD_POST_RENDERER_SHA === rendererSha,
    readWithdrawal: (slug) => readDurablePostWithdrawal(env.DURABLE_POST_WITHDRAWALS, target.workerName, slug),
    getDecision: (path, method) => env.CMS_API.getNoBuildCodePost(path, rendererSha, method),
  });
  const noBuildPosts = createTransitionalPostReadWorker({
    target,
    rendererSha,
    render: renderPublishedPost,
    renderPostIndex: renderPublishedPostIndex,
    renderRecord: renderPublishedRecordFamily,
    cache: caches.default,
    rendererReady: !env.NO_BUILD_POST_RENDERER_SHA || env.NO_BUILD_POST_RENDERER_SHA === rendererSha,
    recordRendererReady: env.NO_BUILD_RECORD_RENDERER_SHA === rendererSha,
    readRecordAuthority: (path) => readDurableRecordAuthority(env.DURABLE_POST_WITHDRAWALS, target.workerName, path),
    waitUntil: (task) => ctx.waitUntil(task),
    lastGood: env.DURABLE_POST_WITHDRAWALS
      ? createPublicContentLastGood({
          store: env.DURABLE_POST_WITHDRAWALS,
          target,
          rendererSha,
        })
      : undefined,
    fetchAsset,
    readWithdrawal: (slug) => readDurablePostWithdrawal(env.DURABLE_POST_WITHDRAWALS, target.workerName, slug),
    readWithdrawnSlugs: () => readDurableWithdrawnSlugs(env.DURABLE_POST_WITHDRAWALS, target.workerName),
    readAbsence: (path) => env.CMS_API.getPublicAbsence(path),
    readCodePost:
      env.NO_BUILD_CODE_POST_RENDERER_SHA === rendererSha ? (codeRequest) => codePosts.fetch(codeRequest) : undefined,
    getDecision: holdLargeFiles(
      target.origin,
      caches.default,
      (task) => ctx.waitUntil(task),
      (path, method, probe) => {
        const capability = publicRecordFamily(path) ? env.NO_BUILD_RECORD_RENDERER_SHA : env.NO_BUILD_POST_RENDERER_SHA;
        if (capability && capability !== rendererSha) {
          throw new Error("Public renderer release is invalid");
        }
        return env.CMS_API.getNoBuildPost(path, rendererSha, method, probe);
      },
    ),
  });
  const pageRequest = spotlight ? archiveSearchPageRequest(request) : request;
  const publicResponse = servePublicRequest(pageRequest, {
    fetchAsset,
    getPublishedPage: (pageId) => env.CMS_API.getPublishedPage(pageId),
    hubPage,
    noBuildPosts,
    publicationOrigin: target.workerName,
    projectionCache: caches.default,
    waitUntil: (task) => ctx.waitUntil(task),
  });
  const served = await archiveAuthorResponse(request, publicResponse, {
    readAuthor: spotlight ? (path) => env.CMS_API.getArchiveAuthor(path) : undefined,
    store: env.DURABLE_POST_WITHDRAWALS,
    fetchAsset,
    waitUntil: (task) => ctx.waitUntil(task),
  });
  const story = archiveStoryResponse(request, served, {
    rendererSha,
    readStory: spotlight ? (path) => env.CMS_API.getArchiveStory(path) : undefined,
    render: renderPublishedPost,
  });
  const response = await archiveSearchResponse(
    request,
    story,
    spotlight ? (search, address) => env.CMS_API.searchSpotlight(search, address) : undefined,
  );
  const author = await pendingAuthorResponse(request, response, {
    rendererSha,
    fetchAsset,
    readStaff: (path) => env.CMS_API.getNoBuildPage(path, rendererSha, "HEAD"),
  });
  const page = await storyUnavailableResponse(request, author, fetchAsset);
  if (!spotlight) return page;
  const oldLink = await oldLinkResponse(request, page, {
    storyAt: (path) => env.CMS_API.getSpotlightStoryAtOldPath(path),
    fileAt: (path) => env.CMS_API.getSpotlightFileAtOldPath(path),
    topicOfTag: (tag) => env.CMS_API.getSpotlightTopicOfOldTag(tag),
    readAuthor: (path) => env.CMS_API.getArchiveAuthor(path),
    readPage: (path) => serve(pageCheck(request, path), env, ctx, target, false),
    boardwalk: target.environment === "development" ? "https://dev-admin.example.org" : "https://admin.njpbs.org",
  });
  if (oldLink) return oldLink;
  return withSpotlightAddresses(request, page, spotlightMoved(target.environment), env);
}
