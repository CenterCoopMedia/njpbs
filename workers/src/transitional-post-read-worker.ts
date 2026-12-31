import {
  isRecordPath,
  publicRecordFamily,
  type RecordRouteAuthority,
  type RecordWithdrawal,
} from "./durable-record-withdrawals";
import { createLiveBlogFeedReader } from "./live-blog-feed";
import type { NoBuildPostReadOptions, NoBuildPostReply } from "../../cms-api/src/index";
import { createNoBuildPostWorker, isIndependentPostBackgroundPath } from "./no-build-post-worker";
import {
  assertPublicationTarget,
  publicationTarget,
  publicationPostCacheTag,
  type PublicationTarget,
} from "../../functions/lib/publication-target.js";
import { SECURITY_HEADER_BASELINE } from "../../packages/content-core/src/public-security-headers";
import { isVideoCatalogPath } from "../../packages/content-core/src/video-catalog-path";
import { PUBLIC_GONE_BRANCH_HEADER } from "./public-gone";
import { useAssetsForUnavailablePost } from "../../functions/lib/transitional-post-fallback.js";
import {
  isPostRouteSlug,
  isSpanishPostSlug,
  postPublicPath,
  postSlugForPath,
} from "../../site/src/lib/public-content-routes";
import type { PublishedPostContent } from "../../site/src/lib/published-post-shadow";
import type { PublishedPostIndexContent } from "../../site/src/lib/published-post-index";
import type { PublishedRecordContent } from "../../site/src/lib/published-record-render";
import {
  AUTHORITY_TIMEOUT_MS,
  WITHDRAWAL_UNKNOWN_HEADER,
  type Withdrawal,
  type WithdrawnSlugs,
} from "./durable-post-withdrawals";
import { UNAVAILABLE_REASON_HEADER, withUnavailableReason, type UnavailableReason } from "./public-unavailable-reason";
import { readsPublicCopy } from "./public-copy-request";
import { unlessWithdrawn, type ReadAbsence } from "./public-absence";
import { siteShell } from "./public-shell";
import { withoutWithdrawnPosts } from "./withdrawn-post-lists";
import {
  isVerifiedLastGoodResponse,
  readAssetCodeGeneration,
  REPUBLISHED_AFTER_HEADER,
  copyAfterWithdrawal,
  reportLastGoodRetentionFailure,
  type PublicContentLastGood,
} from "./public-content-last-good";

const TTL_MS = 10_000;
const STALE_MS = 30_000;
const FAILURE_TTL_MS = 1_000;
/** Ends one CMS or edge cache call that never returns, and nothing else (#2624). The answer of the call is the signal
 * that a reader waits for. A call that stalls sends no signal, so only time can end it. cms-api and the Page Worker use
 * the same 10 s for the same calls. No stall has been measured. */
const STALL_GUARD_MS = 10_000;
/** A Post's own decision needs no catalog. A catalog that has not answered after this time does not lose its turn: the
 * Post's own read starts beside it, and the first usable answer decides. The answer of the catalog is the only signal
 * that it is slow. An own read for each request would double the CMS reads of addresses that no Post owns. The number is
 * the time after which this read started before (#1091); no catalog time has been measured. */
const OWN_READ_AFTER_MS = 3_000;
/** An answer that only a publication changes stays until the purge of that publication. This limit
 * only bounds its storage: an address that it does not list, or a reader that names a newer change,
 * still needs an answer that is younger than TTL_MS. */
const LASTING_MS = 24 * 60 * 60_000;
const SEARCH_ENTRY_PATH = "/pagefind/pagefind-entry.json";
const MEANING_INDEX_PATH = "/search/meaning-index.json";
/** Search files whose name is the hash of their bytes. They hold words and page numbers, no page text or address. */
const isHashedSearchFile = (path: string) =>
  /^\/pagefind\/(?:index\/[\w-]+\.pf_index|filter\/[\w-]+\.pf_filter|pagefind\.[\w-]+\.pf_meta)$/.test(path);
/** Files that hold text of other pages. This Worker filters them by the source of the text. */
const isSearchTextPath = (path: string) => path === MEANING_INDEX_PATH || path.startsWith("/pagefind/");
const DTO_BYTES_MAX = 2 * 1024 * 1024;
// One background file may contain 16 MiB of raw bytes. Its base64 response and
// bounded receipt envelope have a separate limit from Post/catalog decisions.
const BACKGROUND_DTO_BYTES_MAX = Math.ceil((16 * 1024 * 1024) / 3) * 4 + 64 * 1024;
type Refresh = { task: Promise<Entry>; purgeFence?: string; readOrder?: number };
const WITHDRAWAL_AUTHORITY_TTL_MS = 60_000;
type WithdrawalAuthority = {
  schemaVersion: 1;
  expiresAt: number;
  purgeFence?: string;
  reply?: NoBuildPostReply;
  /** The CMS did not confirm the Post public, but another publication ended this read before it could count. */
  absenceSeen?: true;
};
type WithdrawalRefresh = { task: Promise<WithdrawalAuthority>; readOrder?: number };
type DeclaredWithdrawal = { catalog: WithdrawnSlugs; pages: string[]; links: string[] };
const authorityScope = () => ({
  refreshes: new Map<string, Refresh>(),
  withdrawalRefreshes: new Map<string, WithdrawalRefresh>(),
  order: 0,
  livePosts: { until: 0 },
});
const sharedAuthority = authorityScope();
const scopedAuthority = new WeakMap<object, typeof sharedAuthority>();

/** What an answer that did not end said: a list has withdrawn items, or this record itself is not public. */
type ObservedWithdrawal = "list" | "record";
type Entry = (
  | {
      schemaVersion: 1;
      expiresAt: number;
      staleUntil: number;
      retryAt?: number;
      /** Only a publication changes this answer, and its purge ends the entry. */
      lasting?: true;
      /** When the CMS read began. It can miss a change that came later. */
      readAt?: number;
      catalogId: string;
      state: "ready";
      reply: NoBuildPostReply;
    }
  | {
      schemaVersion: 1;
      expiresAt: number;
      catalogId: string;
      state: "unavailable";
      withdrawalBlocked?: ObservedWithdrawal;
    }
) & { purgeFence?: string };
type Dependencies = {
  target?: PublicationTarget;
  rendererSha: string;
  rendererReady?: boolean;
  recordRendererReady?: boolean;
  readRecordAuthority?(path: string): Promise<RecordRouteAuthority | null>;
  cache: Pick<Cache, "match" | "put" | "delete">;
  /** A proof request's cache namespace must also isolate its in-flight reads. */
  authorityScope?: object;
  getDecision(path: string, method: string, options?: NoBuildPostReadOptions): Promise<NoBuildPostReply>;
  fetchAsset(request: Request): Promise<Response>;
  render(content: PublishedPostContent): Promise<string>;
  renderRecord?(content: PublishedRecordContent): Promise<string>;
  renderPostIndex?(content: PublishedPostIndexContent): Promise<string>;
  waitUntil(task: Promise<unknown>): void;
  now?: () => number;
  readWithdrawal?: (slug: string) => Promise<Withdrawal | null>;
  readAbsence?: ReadAbsence;
  readWithdrawnSlugs?: () => Promise<WithdrawnSlugs>;
  readCodePost?: (request: Request) => Promise<Response | null>;
  lastGood?: PublicContentLastGood;
};

function publicPath(path: string): string | null {
  for (let index = 0; index < 32 && /%[a-f0-9]{2}/i.test(path); index++) path = decodeURIComponent(path);
  if (/%|\\|\/\//.test(path) || path.length > 512) throw new Error("Invalid public path");
  if (path.startsWith("/posts/_no-build-assets/")) return null;
  path = path.replace(/\/index\.html\/?$/, "/");
  if (
    postSlugForPath(`${path}/`) ||
    /^\/(programs|shows|events)(?:\/[^/]+)?$/.test(path) ||
    (isVideoCatalogPath(path) && !path.endsWith("/"))
  )
    path += "/";
  if (
    !isIndependentPostBackgroundPath(path) &&
    !["/", "/_home-sources.json", "/_publication.json", "/_content-status.json"].includes(path) &&
    !postSlugForPath(path)
  )
    return null;
  return path;
}

async function timed<T>(task: Promise<T>, timeoutMs = AUTHORITY_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Public authority unavailable")), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function digest(value: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function boundedJson(response: Response, limit: number): Promise<unknown> {
  if (!response.body) throw new Error("Missing cached public authority");
  const reader = response.body.getReader();
  let length = 0;
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      length += chunk.value.byteLength;
      if (length > limit) throw new Error("Cached public authority exceeds its bound");
      chunks.push(chunk.value);
    }
  } finally {
    await reader.cancel();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function validReply(value: unknown): value is NoBuildPostReply {
  return (
    object(value) &&
    ["pass", "post", "alias", "gone", "receipts", "partial-receipts", "background", "record", "static"].includes(
      String(value.kind),
    )
  );
}
/** The CMS's list of withdrawals since a background output, as a catalog of
 * exactly those Posts, or null when it is malformed or names another revision. */
function declaredWithdrawals(value: unknown, revision: number | null): DeclaredWithdrawal | null {
  if (
    !object(value) ||
    value.revision !== revision ||
    !Array.isArray(value.posts) ||
    !Array.isArray(value.pages) ||
    value.pages.some((path) => typeof path !== "string" || !path.startsWith("/")) ||
    (value.links !== undefined &&
      (!Array.isArray(value.links) ||
        value.links.some((link) => typeof link !== "string" || !link.startsWith("https://")))) ||
    value.posts.some(
      (post) =>
        !object(post) ||
        typeof post.postId !== "string" ||
        !Array.isArray(post.slugs) ||
        !post.slugs.length ||
        post.slugs.some((slug) => !isPostRouteSlug(slug)),
    )
  )
    return null;
  const posts = value.posts as { postId: string; slugs: string[] }[];
  return {
    pages: value.pages as string[],
    links: (value.links ?? []) as string[],
    catalog: {
      withdrawalRevision: revision!,
      slugs: new Set(posts.flatMap((post) => post.slugs)),
      postSlugsById: new Map(posts.map((post) => [post.postId, post.slugs[0]])),
    },
  };
}
function blocksWithdrawalFallback(reply: NoBuildPostReply): boolean {
  return (
    reply.kind === "background" &&
    reply.status === 503 &&
    reply.headers?.[UNAVAILABLE_REASON_HEADER] === "background-withdrawal-unverified"
  );
}
/** The CMS said that this Program or Event is not public. */
function recordAbsent(reply: NoBuildPostReply): boolean {
  return reply.kind === "background" && reply.headers?.["x-njpbs-record-visible"] === "false";
}
function observedWithdrawal(entry: Entry): ObservedWithdrawal | undefined {
  if (entry.state === "unavailable") return entry.withdrawalBlocked;
  if (recordAbsent(entry.reply)) return "record";
  return entry.reply.kind === "background" &&
    (blocksWithdrawalFallback(entry.reply) ||
      entry.reply.headers?.["x-njpbs-background-withdrawal-revision"] !== undefined)
    ? "list"
    : undefined;
}
function lastsUntilPurge(path: string, reply: NoBuildPostReply): boolean {
  if (path === "/_publication.json") return reply.kind === "receipts" && reply.catalogLasts === true;
  return (
    isHashedSearchFile(path) &&
    reply.kind === "background" &&
    reply.status === 200 &&
    reply.withdrawn === undefined &&
    reply.headers?.["x-njpbs-background-withdrawal-revision"] === undefined &&
    reply.headers?.["x-njpbs-background-state"] === "current"
  );
}
/** The time of the newest public change that Boardwalk knows, or 0. */
function namedChange(url: URL): number {
  const value = url.searchParams.get("cms-status") ?? "";
  return /^[0-9a-z]{1,9}$/.test(value) ? parseInt(value, 36) : 0;
}
function catalogPosts(reply: NoBuildPostReply) {
  if (reply.kind === "pass") return [];
  if (!["receipts", "partial-receipts", "static"].includes(reply.kind)) throw new Error("Invalid public catalog");
  const posts = reply.catalog?.posts ?? (reply.receipt ? [reply.receipt] : null);
  const refused = reply.catalog?.refusedPosts;
  if (
    !Array.isArray(posts) ||
    posts.some(
      (post) =>
        !post ||
        !isPostRouteSlug(post.slug) ||
        !Array.isArray(post.ownedSlugs) ||
        post.ownedSlugs.some((slug) => !isPostRouteSlug(slug)),
    ) ||
    (reply.kind === "partial-receipts"
      ? !Array.isArray(refused) ||
        !refused.length ||
        refused.some(
          (owner) =>
            typeof owner?.postId !== "string" ||
            !/^[A-Za-z0-9_-]{1,128}$/.test(owner.postId) ||
            !Array.isArray(owner.ownedSlugs) ||
            !owner.ownedSlugs.length ||
            owner.ownedSlugs.some((slug) => !isPostRouteSlug(slug)),
        )
      : !posts.length || refused !== undefined)
  ) {
    throw new Error("Invalid public catalog");
  }
  return [...posts, ...(refused ?? [])];
}

/** The single full-build transition seam. Remove with #2793.
 * Cache API shares authority within a colo. It has no CAS: separate cold isolates
 * can make bounded duplicate refreshes. The map joins refreshes in one isolate.
 */
export function createTransitionalPostReadWorker(dependencies: Dependencies) {
  let authority = sharedAuthority;
  if (dependencies.authorityScope) {
    const scope = dependencies.authorityScope;
    authority = scopedAuthority.get(scope) ?? authorityScope();
    scopedAuthority.set(scope, authority);
  }
  const { refreshes, withdrawalRefreshes } = authority;
  const target = assertPublicationTarget(dependencies.target ?? publicationTarget("production"));
  const purgeTag = publicationPostCacheTag(target, "background");
  const now = dependencies.now ?? Date.now;
  if (!/^[a-f0-9]{40}$/.test(dependencies.rendererSha)) throw new Error("Invalid public renderer release");
  const keyFor = (path: string, method: string, catalog = false) =>
    new Request(
      `${target.origin}/__post-authority/v2?${new URLSearchParams({
        target: target.workerName,
        renderer: dependencies.rendererSha,
        path,
        method,
        kind: catalog ? "catalog" : "route",
      })}`,
    );
  const catalogKey = keyFor("/_publication.json", "GET", true);
  const withdrawalKeyFor = (path: string) =>
    new Request(
      `${target.origin}/__post-withdrawal-authority/v1?${new URLSearchParams({
        target: target.workerName,
        renderer: dependencies.rendererSha,
        path,
      })}`,
    );
  const lastGoodPath = (request: Request) => {
    const url = new URL(request.url);
    return ["GET", "HEAD"].includes(request.method) &&
      readsPublicCopy(request) &&
      !request.headers.has("range") &&
      (postSlugForPath(url.pathname) || /^\/(programs|shows|events)\/[a-z0-9]+(?:-[a-z0-9]+)*\/$/.test(url.pathname))
      ? url.pathname
      : null;
  };
  /** Pagefind's own scripts and indexes, and the sitemap index, hold no Post address. */
  const catalogOnlyDependency = (path: string) =>
    /^\/(?:_astro\/|pagefind\/(?!fragment\/)|sitemap-index\.xml$)/.test(path);
  const filterableList = (path: string) =>
    isIndependentPostBackgroundPath(path) &&
    !catalogOnlyDependency(path) &&
    !path.startsWith("/watch/") &&
    !publicRecordFamily(path);
  const usesWithdrawalCatalog = (path: string) => filterableList(path) || catalogOnlyDependency(path);
  const listPath = (request: Request) => {
    const path = publicPath(new URL(request.url).pathname);
    return path && ["GET", "HEAD"].includes(request.method) && filterableList(path) ? path : null;
  };
  /** A 410, a 503 for unknown withdrawal state, the copy of a republished record, or null
   * when no withdrawal applies. Rejects when the route has no last-good authority. */
  async function lastGoodWithdrawal(request: Request, path: string): Promise<Response | null> {
    const slug = postSlugForPath(path);
    if (slug) {
      if (!dependencies.readWithdrawal) throw new Error("Post withdrawal authority unavailable");
      let marker: Withdrawal | null;
      try {
        marker = await dependencies.readWithdrawal(slug);
      } catch {
        return unavailable(request, "last-good-withdrawal-unknown");
      }
      return marker ? resolvePostTombstone(request, path, slug, marker) : null;
    }
    if (!dependencies.readRecordAuthority) throw new Error("Record withdrawal authority unavailable");
    let authority: RecordRouteAuthority | null;
    try {
      authority = await dependencies.readRecordAuthority(path);
    } catch {
      return unknownRecord(request, path, "last-good-record-withdrawal-unknown");
    }
    if (!authority) throw new Error("Record withdrawal authority unavailable");
    if (authority.withdrawal) return republishedRecord(request, path);
    if (!authority.owned) throw new Error("Record namespace unavailable");
    return null;
  }
  /** The CMS gave no usable answer about a record that was withdrawn once. */
  async function republishedRecord(request: Request, path: string): Promise<Response> {
    try {
      const copy = await copyAfterWithdrawal(
        await storedCopy(request),
        async () => (await recordAuthority(path))?.withdrawal,
      );
      if (copy) return copy;
    } catch {
      /* Unknown withdrawal state or storage never authorizes a copy. */
    }
    return unavailable(request, "last-good-record-withdrawal-unknown");
  }
  async function storedCopy(request: Request): Promise<Response | null> {
    if (!lastGoodPath(request) || !dependencies.lastGood) return null;
    const generation = await timed(
      readAssetCodeGeneration(dependencies.fetchAsset, target, dependencies.rendererSha),
      500,
    );
    return timed(dependencies.lastGood.read(request, generation), 500);
  }
  async function lastGoodFallback(request: Request): Promise<Response | null> {
    const path = lastGoodPath(request);
    if (!path || !dependencies.lastGood) return null;
    try {
      const withdrawn = await lastGoodWithdrawal(request, path);
      if (withdrawn) return withdrawn;
      const retained = await storedCopy(request);
      return retained ? ((await lastGoodWithdrawal(request, path)) ?? retained) : null;
    } catch {
      return null;
    }
  }
  async function retain(request: Request, response: Response | null): Promise<Response | null> {
    const path = lastGoodPath(request);
    if (
      request.method !== "GET" ||
      !path ||
      response?.status !== 200 ||
      !response.body ||
      response.headers.get("content-type") !== "text/html; charset=utf-8" ||
      !isVerifiedLastGoodResponse(path, response, dependencies.rendererSha)
    )
      return response;
    let generation: number;
    try {
      // Post publication generations are not code artifact generations. Read
      // the immutable Assets binding instead of relabeling an owner revision.
      generation = await timed(
        readAssetCodeGeneration(
          dependencies.fetchAsset,
          target,
          dependencies.rendererSha,
          response.headers.get("x-njpbs-code-generation"),
        ),
        500,
      );
    } catch (error) {
      reportLastGoodRetentionFailure("artifact-identity", error);
      // A code-context response already has an authoritative receipt seal.
      // An optional retention lookup cannot remove it or relabel its bytes.
      // Ordinary Posts without that seal remain without one on failure.
      return response;
    }
    const headers = new Headers(response.headers);
    headers.set("x-njpbs-code-generation", String(generation));
    const certified = new Response(response.body, { status: response.status, headers });
    if (dependencies.lastGood)
      dependencies.waitUntil(
        dependencies.lastGood.store(request, certified).catch((error) => {
          reportLastGoodRetentionFailure("post-store", error);
        }),
      );
    return certified;
  }
  const dtoLimit = (key: Request) =>
    isIndependentPostBackgroundPath(new URL(key.url).searchParams.get("path") ?? "")
      ? BACKGROUND_DTO_BYTES_MAX
      : DTO_BYTES_MAX;

  const fenceKey = (key: Request, fence: string) => {
    const url = new URL(key.url);
    url.searchParams.set("purge-fence", fence);
    return new Request(url);
  };
  async function fencePresent(key: Request, fence: string): Promise<boolean | undefined> {
    try {
      return !!(await timed(dependencies.cache.match(fenceKey(key, fence)), STALL_GUARD_MS));
    } catch {
      return undefined;
    }
  }
  const current = (key: Request, entry: Entry) =>
    entry.purgeFence ? fencePresent(key, entry.purgeFence) : Promise.resolve(true);
  const unavailableAuthority = (catalogId: string, withdrawal?: ObservedWithdrawal): Entry => ({
    schemaVersion: 1,
    expiresAt: now() + FAILURE_TTL_MS,
    catalogId,
    state: "unavailable",
    ...(withdrawal ? { withdrawalBlocked: withdrawal } : {}),
  });

  async function read(key: Request): Promise<Entry | undefined> {
    try {
      const response = await timed(dependencies.cache.match(key), STALL_GUARD_MS);
      if (!response) return undefined;
      const deadline = Number(response.headers.get("x-njpbs-authority-expires-at"));
      if (!Number.isSafeInteger(deadline)) return undefined;
      const value = await timed(boundedJson(response, dtoLimit(key)), STALL_GUARD_MS);
      if (
        !object(value) ||
        value.schemaVersion !== 1 ||
        value.expiresAt !== deadline ||
        deadline > now() + TTL_MS ||
        typeof value.catalogId !== "string" ||
        !["ready", "unavailable"].includes(String(value.state)) ||
        typeof value.purgeFence !== "string" ||
        !/^[a-f0-9-]{36}$/.test(value.purgeFence)
      )
        return undefined;
      if (value.state === "unavailable" && deadline <= now()) return undefined;
      if (
        value.state === "ready" &&
        (!validReply(value.reply) ||
          !Number.isSafeInteger(value.staleUntil) ||
          Number(value.staleUntil) < deadline ||
          Number(value.staleUntil) <= now() ||
          Number(value.staleUntil) > now() + (value.lasting === true ? LASTING_MS : TTL_MS + STALE_MS) ||
          (value.lasting === true && !Number.isSafeInteger(value.readAt)) ||
          (value.retryAt !== undefined &&
            (!Number.isSafeInteger(value.retryAt) ||
              Number(value.retryAt) > now() + FAILURE_TTL_MS ||
              Number(value.retryAt) > Number(value.staleUntil))))
      )
        return undefined;
      if (key.url === catalogKey.url && value.state === "ready") catalogPosts(value.reply as NoBuildPostReply);
      if ((await fencePresent(key, value.purgeFence)) !== true) return undefined;
      return value as Entry;
    } catch {
      return undefined;
    }
  }

  async function store(key: Request, entry: Entry) {
    const text = JSON.stringify(entry);
    if (new TextEncoder().encode(text).byteLength > dtoLimit(key))
      throw new Error("Public authority exceeds its bound");
    const retainUntil = entry.state === "ready" ? entry.staleUntil : entry.expiresAt;
    const maxAge = Math.max(1, Math.ceil((retainUntil - now()) / 1000));
    await timed(
      dependencies.cache.put(
        key,
        new Response(text, {
          headers: {
            "content-type": "application/json",
            "cache-control": `public, max-age=${maxAge}`,
            "Cache-Tag": purgeTag,
            "x-njpbs-authority-expires-at": String(entry.expiresAt),
          },
        }),
      ),
      STALL_GUARD_MS,
    );
  }

  function refresh(
    key: Request,
    path: string,
    method: string,
    catalogId = "",
    requestedAt = ++authority.order,
    join = true,
    background = false,
  ): Promise<Entry> {
    const existing = join ? refreshes.get(key.url) : undefined;
    if (existing)
      return (async () => {
        // A cold post-purge request must not join a pre-purge RPC. Only its own
        // record may be removed; an older task must not erase its replacement.
        if (existing.purgeFence) {
          const present = await fencePresent(key, existing.purgeFence);
          if (present !== true) {
            if (present === false && refreshes.get(key.url) === existing) refreshes.delete(key.url);
            return refresh(key, path, method, catalogId, requestedAt, present === false, background);
          }
        }
        const entry = await existing.task;
        if (!entry.purgeFence) return refresh(key, path, method, catalogId, requestedAt, false, background);
        // A withdrawal read started before this request could predate a republish.
        if (
          entry.state === "ready" &&
          entry.reply.kind === "gone" &&
          entry.retryAt === undefined &&
          (existing.readOrder ?? 0) < requestedAt
        ) {
          return refresh(key, path, method, catalogId, requestedAt, true, background);
        }
        return catalogId && entry.catalogId !== catalogId
          ? refresh(key, path, method, catalogId, requestedAt, true, background)
          : entry;
      })();
    const running = {} as Refresh;
    const task = (async () => {
      let cached = await read(key);
      if (
        cached &&
        ((cached.state === "ready" && (cached.retryAt ?? 0) > now()) ||
          ((cached.state !== "ready" || cached.reply.kind !== "gone") && cached.expiresAt > now())) &&
        (!catalogId || cached.catalogId === catalogId)
      )
        return cached;
      try {
        // Store a unique tagged witness BEFORE reading authority. A purge
        // deletes it even if the RPC or entry put finishes after the purge.
        const fence = crypto.randomUUID();
        await timed(
          dependencies.cache.put(
            fenceKey(key, fence),
            new Response("1", {
              headers: {
                "Cache-Tag": purgeTag,
                // The witness is written before the answer is known, so it must outlive a lasting one.
                "cache-control": `public, max-age=${(STALL_GUARD_MS + (path === "/_publication.json" || isHashedSearchFile(path) ? LASTING_MS : TTL_MS + STALE_MS)) / 1000}`,
              },
            }),
          ),
          STALL_GUARD_MS,
        );
        running.purgeFence = fence;
      } catch {
        /* Fresh authority can still answer when Cache API is unavailable. */
      }
      // A purge between the first read and witness put also removes last-good
      // fallback. Never adopt that earlier snapshot under a newer witness.
      cached = running.purgeFence ? await read(key) : undefined;
      let entry: Entry;
      let fresh = false;
      try {
        running.readOrder = ++authority.order;
        const readAt = now();
        const options: NoBuildPostReadOptions | undefined = isIndependentPostBackgroundPath(path)
          ? {
              ...(usesWithdrawalCatalog(path) && dependencies.readWithdrawnSlugs ? { withdrawalCatalog: true } : {}),
              ...(isSearchTextPath(path) ? { meaningWithdrawalSources: true } : {}),
              withdrawnAddresses: true,
              withdrawnRecords: true,
              withdrawnLinks: true,
              ...(path === "/programs/" && dependencies.renderRecord ? { liveRecords: true } : {}),
            }
          : undefined;
        const reply = await timed(
          Promise.resolve().then(() =>
            dependencies.getDecision(path, method, background ? { ...options, background } : options),
          ),
          STALL_GUARD_MS,
        );
        if (
          !validReply(reply) ||
          (useAssetsForUnavailablePost(reply.status ?? 200) && !blocksWithdrawalFallback(reply))
        ) {
          throw new Error("Public authority unavailable");
        }
        if (key.url === catalogKey.url) catalogPosts(reply);
        const serialized = JSON.stringify(reply);
        if (new TextEncoder().encode(serialized).byteLength + 256 > dtoLimit(key))
          throw new Error("Public authority exceeds its bound");
        entry = {
          schemaVersion: 1,
          expiresAt: now() + TTL_MS,
          ...(lastsUntilPurge(path, reply)
            ? { staleUntil: now() + LASTING_MS, lasting: true }
            : { staleUntil: now() + TTL_MS + STALE_MS }),
          readAt,
          state: "ready",
          catalogId: catalogId || (await digest(serialized)),
          reply: JSON.parse(serialized),
        };
        fresh = true;
      } catch {
        // Throttle failed refreshes without turning old ownership into fresh
        // authority. Last-good bytes retain only their original horizon.
        entry =
          cached?.state === "ready" &&
          cached.reply.kind !== "pass" &&
          (!catalogId || cached.catalogId === catalogId) &&
          cached.staleUntil > now()
            ? { ...cached, retryAt: Math.min(now() + FAILURE_TTL_MS, cached.staleUntil) }
            : { schemaVersion: 1, expiresAt: now() + FAILURE_TTL_MS, catalogId, state: "unavailable" };
      }
      entry = { ...entry, purgeFence: running.purgeFence };
      const present = entry.purgeFence ? await current(key, entry) : undefined;
      // A failed lookup is unknown, not a purge acknowledgment. Only fresh RPC
      // bytes can answer uncached in that case; last-good input cannot be used.
      if (present === undefined)
        entry = fresh
          ? { ...entry, purgeFence: undefined }
          : unavailableAuthority(catalogId, observedWithdrawal(entry));
      try {
        if (entry.purgeFence && present === true) await store(key, entry);
      } catch {
        /* Current authority can answer even when cache storage fails. */
      }
      return entry;
    })().finally(() => {
      if (refreshes.get(key.url) === running) refreshes.delete(key.url);
    });
    running.task = task;
    if (join) refreshes.set(key.url, running);
    dependencies.waitUntil(task);
    return task;
  }

  async function decision(key: Request, path: string, method: string, catalogId = ""): Promise<Entry> {
    const cached = await read(key);
    if (cached && (!catalogId || cached.catalogId === catalogId)) {
      // Cached withdrawals still fence static copies during an outage.
      // They cannot decide a 410 after the origin accepts a republish.
      if (cached.state === "ready" && cached.reply.kind === "gone") {
        return refresh(key, path, method, catalogId);
      }
      // An old unowned answer cannot authorize Assets after a later removal.
      if (cached.state === "ready" && cached.reply.kind === "pass" && cached.expiresAt <= now()) {
        return refresh(key, path, method, catalogId);
      }
      if (
        cached.expiresAt <= now() &&
        (cached.state !== "ready" || (!cached.lasting && (cached.retryAt ?? 0) <= now()))
      ) {
        refresh(key, path, method, catalogId, undefined, true, true);
      }
      return cached;
    }
    return coldDecision(key, path, method, catalogId);
  }

  /** A cold colo and a purged route must read current ownership before Assets
   * can answer. New Posts have no full-build detail to fall back to. The reader
   * waits for the answer; only the guard of each call ends a stalled one. */
  async function coldDecision(key: Request, path: string, method: string, catalogId: string): Promise<Entry> {
    let withdrawal: ObservedWithdrawal | undefined;
    try {
      let entry = await refresh(key, path, method, catalogId);
      withdrawal = observedWithdrawal(entry);
      if ((await current(key, entry)) !== true) entry = await refresh(key, path, method, catalogId);
      return (await current(key, entry)) === true && (entry.state === "ready" || !withdrawal)
        ? entry
        : unavailableAuthority(catalogId, observedWithdrawal(entry) ?? withdrawal);
    } catch {
      return unavailableAuthority(catalogId, withdrawal);
    }
  }

  function unavailable(request: Request, reason: UnavailableReason): Response {
    return withUnavailableReason(
      new Response(request.method === "HEAD" ? null : "Content is being updated.", {
        status: 503,
        headers: {
          ...SECURITY_HEADER_BASELINE,
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Robots-Tag": "noindex, nofollow",
          "Retry-After": "1",
        },
      }),
      reason,
    );
  }

  /** Unknown withdrawal state refuses every copy. A missing address has no
   * copy to refuse, so it stays 404. CMS authority decides before and after the
   * Assets read, so a publication during that read wins. */
  async function missingOrUnavailable(
    request: Request,
    reason: UnavailableReason,
    absent: () => Promise<boolean>,
  ): Promise<Response> {
    try {
      if (await absent()) {
        const asset = await dependencies.fetchAsset(request);
        if (asset.status === 404 && (await absent())) {
          const headers = new Headers(asset.headers);
          headers.set("cache-control", "no-store");
          return new Response(request.method === "HEAD" ? null : asset.body, { status: 404, headers });
        }
        void asset.body?.cancel().catch(() => {});
      }
    } catch {
      /* An unread authority or Asset cannot prove a missing address. */
    }
    return unavailable(request, reason);
  }

  /** Current authority only. The stale window cannot prove absence. The shared
   * 10 s cache (TTL_MS, purged on publication) can: a normal read of an unlisted
   * Post answers its 404 from the same entry, and this 404 is no-store. A forced
   * CMS read per missing address would put bot traffic on cmsGetPublicPage
   * during a storage outage. */
  async function freshReply(key: Request, path: string): Promise<NoBuildPostReply | null> {
    let entry = await decision(key, path, "GET");
    if (entry.state === "ready" && entry.expiresAt <= now()) entry = await refresh(key, path, "GET");
    return entry.state === "ready" && entry.expiresAt > now() ? entry.reply : null;
  }

  async function unknownRecord(request: Request, path: string, reason: UnavailableReason): Promise<Response> {
    if (!isRecordPath(path) || !["GET", "HEAD"].includes(request.method)) return unavailable(request, reason);
    return missingOrUnavailable(request, reason, async () => {
      // Without the record renderer, Assets hold every record.
      if (dependencies.recordRendererReady !== true) return true;
      const reply = await freshReply(keyFor(path, "GET"), path);
      return reply?.kind === "pass" || (reply?.kind === "background" && reply.status === 404);
    });
  }

  function unknownPost(request: Request, slug: string): Promise<Response> {
    return missingOrUnavailable(request, "post-withdrawal-unknown", async () => {
      const reply = await freshReply(catalogKey, "/_publication.json");
      return !!reply && !catalogPosts(reply).some((post) => post.ownedSlugs.includes(slug));
    });
  }

  function unavailableWithoutCopy(request: Request, reason: UnavailableReason): Response {
    const response = unavailable(request, reason);
    response.headers.set(WITHDRAWAL_UNKNOWN_HEADER, "unknown");
    return response;
  }

  /** The CMS gave no usable answer about a Post that was withdrawn once. Its copy may answer only when the CMS
   * confirmed it public again after the newest withdrawal; the copy names that withdrawal (#114). The entry of a new
   * withdrawal comes later than the withdrawal itself, so the content record decides first. */
  function republishedCopy(request: Request, path: string, slug: string, reason: UnavailableReason): Promise<Response> {
    return unlessWithdrawn(path, dependencies.readAbsence, async () => {
      try {
        const copy = await copyAfterWithdrawal(await storedCopy(request), () => dependencies.readWithdrawal!(slug));
        if (copy) return copy;
      } catch {
        /* Unknown withdrawal state or storage never authorizes a copy. */
      }
      return unavailableWithoutCopy(request, reason);
    });
  }

  function durableGone(withdrawal: Withdrawal, branch: string): Response {
    return new Response(null, {
      status: 410,
      headers: {
        ...SECURITY_HEADER_BASELINE,
        "cache-control": "no-store",
        "x-njpbs-content-source": "durable-post-withdrawal",
        [PUBLIC_GONE_BRANCH_HEADER]: branch,
        "x-njpbs-publication-operation": withdrawal.operationId,
        "x-njpbs-source-version": String(withdrawal.sourceVersion),
        "x-njpbs-withdrawal-revision": String(withdrawal.revision),
        "x-njpbs-durable-withdrawal-operation": withdrawal.operationId,
        "x-robots-tag": "noindex, nofollow",
      },
    });
  }

  function visibleAfterWithdrawal(reply: NoBuildPostReply | undefined, withdrawal: Withdrawal, slug: string): boolean {
    if (!reply?.receipt) return false;
    const { receipt } = reply;
    return (
      ["post", "alias", "static"].includes(reply.kind) &&
      receipt.visible === true &&
      receipt.rendererSha === dependencies.rendererSha &&
      receipt.postId === withdrawal.postId &&
      Array.isArray(receipt.ownedSlugs) &&
      receipt.ownedSlugs.includes(slug) &&
      Number.isSafeInteger(receipt.generation) &&
      receipt.generation > withdrawal.revision
    );
  }

  async function withdrawalAuthority(
    path: string,
    withdrawal: Withdrawal,
    slug: string,
    lastTry: boolean,
    requestedAt = ++authority.order,
  ): Promise<WithdrawalAuthority> {
    const key = withdrawalKeyFor(path);
    try {
      const cached = await timed(dependencies.cache.match(key), STALL_GUARD_MS);
      if (cached) {
        const entry = (await timed(boundedJson(cached, DTO_BYTES_MAX), STALL_GUARD_MS)) as WithdrawalAuthority;
        if (
          entry.schemaVersion === 1 &&
          Number.isSafeInteger(entry.expiresAt) &&
          entry.expiresAt > now() &&
          entry.expiresAt <= now() + (entry.reply ? WITHDRAWAL_AUTHORITY_TTL_MS : FAILURE_TTL_MS) &&
          entry.expiresAt === Number(cached.headers.get("x-njpbs-authority-expires-at")) &&
          (entry.reply === undefined ||
            (validReply(entry.reply) && visibleAfterWithdrawal(entry.reply, withdrawal, slug))) &&
          typeof entry.purgeFence === "string" &&
          /^[a-f0-9-]{36}$/.test(entry.purgeFence) &&
          (await fencePresent(key, entry.purgeFence)) === true
        )
          return entry;
      }
    } catch {
      /* Live authority can still answer when Cache API is unavailable. */
    }
    const running = withdrawalRefreshes.get(key.url);
    if (running) {
      const entry = await running.task;
      if ((running.readOrder ?? 0) >= requestedAt || visibleAfterWithdrawal(entry.reply, withdrawal, slug))
        return entry;
      return withdrawalAuthority(path, withdrawal, slug, lastTry, requestedAt);
    }
    const pending = {} as WithdrawalRefresh;
    pending.task = (async (): Promise<WithdrawalAuthority> => {
      const started = now(),
        purgeFence = crypto.randomUUID();
      let witnessed = false;
      try {
        await timed(
          dependencies.cache.put(
            fenceKey(key, purgeFence),
            new Response("1", {
              headers: {
                "Cache-Tag": purgeTag,
                "cache-control": `public, max-age=${(WITHDRAWAL_AUTHORITY_TTL_MS + STALL_GUARD_MS) / 1000}`,
              },
            }),
          ),
          STALL_GUARD_MS,
        );
        witnessed = true;
      } catch {
        /* A fresh read is usable without caching it. */
      }
      let entry: WithdrawalAuthority;
      try {
        pending.readOrder = ++authority.order;
        const reply = await timed(
          Promise.resolve().then(() => dependencies.getDecision(path, "GET")),
          STALL_GUARD_MS,
        );
        if (
          !validReply(reply) ||
          (reply.kind !== "pass" &&
            (!["post", "alias", "static", "gone"].includes(reply.kind) ||
              !reply.receipt ||
              !Number.isSafeInteger(reply.receipt.generation) ||
              reply.receipt.generation < 1 ||
              reply.receipt.rendererSha !== dependencies.rendererSha))
        )
          throw new Error("Withdrawal authority unavailable");
        const text = JSON.stringify(reply);
        if (new TextEncoder().encode(text).byteLength + 256 > DTO_BYTES_MAX)
          throw new Error("Withdrawal authority exceeds its bound");
        entry = { schemaVersion: 1, expiresAt: started + WITHDRAWAL_AUTHORITY_TTL_MS, reply: JSON.parse(text) };
      } catch {
        // Only the last try stores its failure for the next readers; an earlier one is read again.
        if (!lastTry) return { schemaVersion: 1, expiresAt: now() };
        entry = { schemaVersion: 1, expiresAt: now() + FAILURE_TTL_MS };
      }
      if (witnessed) {
        if ((await fencePresent(key, purgeFence)) !== true)
          return {
            schemaVersion: 1,
            expiresAt: now(),
            ...(entry.reply && !visibleAfterWithdrawal(entry.reply, withdrawal, slug) ? { absenceSeen: true } : {}),
          };
        entry.purgeFence = purgeFence;
        if (!entry.reply || visibleAfterWithdrawal(entry.reply, withdrawal, slug))
          try {
            await timed(
              dependencies.cache.put(
                key,
                new Response(JSON.stringify(entry), {
                  headers: {
                    "Cache-Tag": purgeTag,
                    "cache-control": `public, max-age=${Math.max(1, Math.ceil((entry.expiresAt - now()) / 1000))}`,
                    "x-njpbs-authority-expires-at": String(entry.expiresAt),
                  },
                }),
              ),
              STALL_GUARD_MS,
            );
          } catch {
            /* Cache writes do not extend this request's authority horizon. */
          }
      }
      return entry;
    })().finally(() => {
      if (withdrawalRefreshes.get(key.url) === pending) withdrawalRefreshes.delete(key.url);
    });
    withdrawalRefreshes.set(key.url, pending);
    return pending.task;
  }

  async function resolvePostTombstone(
    request: Request,
    path: string,
    slug: string,
    withdrawal: Withdrawal,
    verifiedVisible = false,
  ): Promise<Response> {
    // A marker stays after a republish, so it cannot say alone that the Post is gone (#114).
    // Without a CMS answer for this renderer the state is unknown: only a copy from after the republish, or 503.
    if (dependencies.rendererReady === false) return republishedCopy(request, path, slug, "tombstone-authority-retry");
    // After a verified republish, only a fresh absence or a newer marker can answer 410.
    const olderMarker = (gone: string) =>
      verifiedVisible ? unavailableWithoutCopy(request, "tombstone-recheck-failed") : durableGone(withdrawal, gone);
    let currentAbsence = false;
    let republished = false;
    let failure = "render";
    try {
      let authority = await withdrawalAuthority(path, withdrawal, slug, verifiedVisible);
      let absenceSeen = authority.absenceSeen;
      // Any Post's publication ends this read's fence, and a CMS call can fail or stall. One more read decides
      // before the reader gets a 503 (#114). A stored failure has not expired, so it still answers at once.
      if (!verifiedVisible && authority.expiresAt <= now()) {
        authority = await withdrawalAuthority(path, withdrawal, slug, true);
        console.warn("republished-post-second-read", {
          path,
          answered: Boolean(authority.reply) && authority.expiresAt > now(),
        });
      }
      const { reply } = authority;
      absenceSeen ||= authority.absenceSeen;
      if (!reply || authority.expiresAt <= now())
        return absenceSeen
          ? unavailableWithoutCopy(request, "tombstone-authority-retry")
          : republishedCopy(request, path, slug, "tombstone-authority-retry");
      const { receipt } = reply;
      // The CMS answered that no Post owns this address.
      if (!receipt) return olderMarker("post-tombstone-unowned");
      currentAbsence =
        reply.kind === "gone" &&
        receipt.visible === false &&
        Number.isSafeInteger(receipt.generation) &&
        receipt.generation >= withdrawal.revision &&
        receipt.postId === withdrawal.postId &&
        Array.isArray(receipt.ownedSlugs) &&
        receipt.ownedSlugs.includes(slug);
      const visible = visibleAfterWithdrawal(reply, withdrawal, slug);
      if (!visible && !currentAbsence) return olderMarker("post-tombstone-conflict");
      republished = visible;
      const worker = createNoBuildPostWorker({
        ...dependencies,
        target,
        now: () => new Date(now()),
        getDecision: async () => {
          if (authority.expiresAt <= now()) throw new Error("Withdrawal authority expired");
          return structuredClone(reply);
        },
      });
      let response = await worker.fetch(request);
      const latest = await dependencies.readWithdrawal!(slug);
      if (
        latest &&
        (latest.postId !== receipt.postId ||
          latest.revision > receipt.generation ||
          (latest.revision === receipt.generation && visible))
      )
        return durableGone(latest, "post-tombstone-race");
      if (
        !latest ||
        authority.expiresAt <= now() ||
        (authority.purgeFence && (await fencePresent(withdrawalKeyFor(path), authority.purgeFence)) !== true)
      ) {
        // Any Post's publication purges the shared tag and ends this read's
        // fence (#1017). One read started after that purge decides; a newer
        // withdrawal still wins there, and a second lost fence still refuses.
        if (visible && !verifiedVisible) return resolvePostTombstone(request, path, slug, latest ?? withdrawal, true);
        return visible
          ? republishedCopy(request, path, slug, "tombstone-recheck-failed")
          : olderMarker("post-tombstone-recheck");
      }
      if (response?.status === 410 && latest.operationId === receipt.operationId) {
        response = new Response(null, response);
        response.headers.set("x-njpbs-durable-withdrawal-operation", latest.operationId);
        response.headers.set("x-njpbs-withdrawal-revision", String(latest.revision));
      }
      if (visible && response?.status === 200) {
        response = new Response(response.body, response);
        response.headers.set(REPUBLISHED_AFTER_HEADER, latest.operationId);
      }
      if (response && (visible ? [200, 301, 302, 308].includes(response.status) : response.status === 410))
        return response;
    } catch {
      // An accepted visible revision never falls back to an older 410.
      failure = "withdrawal-read";
    }
    // The CMS says that this Post is public, so one failed render or marker read is no answer yet (#1018).
    if (republished) {
      console.warn("republished-post-failed", { path, failure, again: !verifiedVisible });
      if (!verifiedVisible) return resolvePostTombstone(request, path, slug, withdrawal, true);
    }
    return currentAbsence
      ? olderMarker("post-tombstone-confirmed")
      : republishedCopy(request, path, slug, "tombstone-render-failed");
  }

  async function codeContext(request: Request): Promise<Response | null> {
    // Candidate/static-return readbacks must verify their original sealed bytes.
    if (!dependencies.readCodePost || new URL(request.url).searchParams.has("cms-code")) return null;
    let codeWithdrawal = false;
    try {
      const response = await timed(
        (async () => {
          // Released Assets are only a bounded route hint. Private CODE authority
          // still qualifies the body and current joins before any replacement.
          const inventory = await dependencies.fetchAsset(new Request(`${target.origin}/_content-status.json`));
          if (inventory.status !== 200) return null;
          let value: unknown;
          try {
            value = await boundedJson(inventory, DTO_BYTES_MAX);
          } catch {
            return null;
          }
          if (
            !object(value) ||
            value.schemaVersion !== 1 ||
            value.commitSha !== dependencies.rendererSha ||
            !Number.isSafeInteger(value.generation) ||
            Number(value.generation) < 1 ||
            typeof value.buildBatchId !== "string" ||
            !/^cms-[A-Za-z0-9]{20}$/.test(value.buildBatchId) ||
            !Array.isArray(value.routes) ||
            value.routes.length > 10_000 ||
            value.routes.some((route) => !object(route) || typeof route.path !== "string" || route.path.length > 512)
          )
            return null;
          if (
            !value.routes.some(
              (route) =>
                object(route) &&
                route.path === new URL(request.url).pathname &&
                route.source === "cms" &&
                route.recordContext === true &&
                typeof route.contentKey === "string" &&
                /^[a-f0-9]{64}$/.test(route.contentKey) &&
                Number.isSafeInteger(route.sourceVersion) &&
                Number(route.sourceVersion) > 0,
            )
          )
            return null;
          return dependencies.readCodePost!(request);
        })(),
        AUTHORITY_TIMEOUT_MS,
      );
      if (response?.status !== 410 || !dependencies.readWithdrawal) return response;
      codeWithdrawal = true;
    } catch {
      /* A failed context may have seen a newer withdrawal. */
    }
    // The current no-build reader can confirm a publication that the code
    // context could not qualify. Check before allowing a static copy.
    const path = new URL(request.url).pathname,
      slug = postSlugForPath(path);
    if (!slug || !dependencies.readWithdrawal) return unavailable(request, "code-context-unverifiable");
    try {
      const marker = await dependencies.readWithdrawal(slug);
      if (marker) return resolvePostTombstone(request, path, slug, marker);
      return codeWithdrawal
        ? unavailableWithoutCopy(request, "code-context-withdrawal-unconfirmed")
        : unavailable(request, "code-context-unqualified");
    } catch {
      return unavailableWithoutCopy(request, "code-context-withdrawal-unknown");
    }
  }

  async function assets(
    request: Request,
    pending: boolean,
    codeRequest?: Request,
    staticMiss?: Response,
  ): Promise<Response> {
    // Only a fresh catalog that leaves the slug unowned (it sets codeRequest)
    // proves a build-only Post. An owned Post's render or authority fallback
    // never redirects here.
    if (codeRequest && !pending) {
      const moved = await movedPost(request);
      if (moved) return moved;
    }
    if (
      codeRequest &&
      dependencies.readCodePost &&
      new URL(request.url).pathname === new URL(codeRequest.url).pathname
    ) {
      const context = await codeContext(codeRequest);
      if (context && [200, 301, 302, 308, 410].includes(context.status)) return context;
      // Unknown withdrawal state never authorizes the Assets copy.
      if (context?.status === 503 && context.headers.get(WITHDRAWAL_UNKNOWN_HEADER) === "unknown") return context;
      if (context) pending = true;
    }
    // A fresh unowned catalog needs no second owner read.
    const path = pending || !codeRequest ? publicPath(new URL(request.url).pathname) : null;
    const owned = path && (postSlugForPath(path) || /^\/(?:programs|shows|events)\/[^/]+\/$/.test(path));
    const readCopy = () => staticCopy(request, pending, codeRequest, staticMiss);
    return owned && ["GET", "HEAD"].includes(request.method)
      ? unlessWithdrawn(path, dependencies.readAbsence, readCopy)
      : readCopy();
  }

  /** The build's own list of its routes, or null when it is absent or damaged. */
  async function builtRoutes(): Promise<Record<string, unknown>[] | null> {
    try {
      const inventory = await dependencies.fetchAsset(new Request(`${target.origin}/_content-status.json`));
      if (inventory.status !== 200) return null;
      const value: unknown = await boundedJson(inventory, DTO_BYTES_MAX);
      return object(value) && Array.isArray(value.routes) && value.routes.every(object) ? value.routes : null;
    } catch {
      return null;
    }
  }

  // A build-only Post has one address. Its previous slugs and its address in the
  // other section answer one 301. Without the route list, the build's own
  // redirect page still answers for them.
  async function movedPost(request: Request): Promise<Response | null> {
    const url = new URL(request.url);
    const requested = publicPath(url.pathname) ?? "";
    const slug = postSlugForPath(requested);
    if (!slug || !["GET", "HEAD"].includes(request.method) || url.searchParams.has("cms-code")) return null;
    const names = isSpanishPostSlug(slug) ? [requested] : [postPublicPath(slug, false), postPublicPath(slug, true)];
    const routes = await builtRoutes();
    // A Post's current address wins over a former address of another Post.
    if (!routes || routes.some(({ path }) => path === requested)) return null;
    const home =
      routes.find(({ path }) => names.includes(String(path))) ??
      routes.find(({ aliases }) => Array.isArray(aliases) && aliases.some((alias) => names.includes(alias)));
    if (typeof home?.path !== "string" || !postSlugForPath(home.path)) return null;
    return new Response(null, {
      status: 301,
      headers: { location: `${home.path}${url.search}`, "cache-control": "no-store" },
    });
  }

  async function staticCopy(
    request: Request,
    pending: boolean,
    codeRequest?: Request,
    staticMiss?: Response,
  ): Promise<Response> {
    // A fresh unowned catalog still selects its code Assets. Outage copies
    // cannot override that current decision or complete a publication proof.
    if (!codeRequest) {
      const retained = await lastGoodFallback(request);
      if (retained) return retained;
    }
    const list = dependencies.readWithdrawnSlugs && listPath(request);
    let response = staticMiss ?? (await dependencies.fetchAsset(list ? new Request(request.url) : request));
    if (list) {
      // This copy predates later removals, and a removal wins over the copy.
      let current: Response | null;
      try {
        current = await withoutWithdrawnPosts(
          list,
          response,
          dependencies.readWithdrawnSlugs!,
          dependencies.readAbsence,
        );
      } catch {
        return unavailable(request, "list-withdrawal-unknown");
      }
      if (!current) return unavailable(request, "list-names-withdrawn-post");
      response = current;
    }
    if (response.status === 410 && postSlugForPath(publicPath(new URL(request.url).pathname) ?? "")) {
      void response.body?.cancel().catch(() => {});
      return unavailable(request, "post-static-gone");
    }
    // An unread authority cannot prove that a Post is absent: a Post newer than
    // this code's Assets would answer 404 for the length of a version switch.
    if (pending && response.status === 404 && postSlugForPath(publicPath(new URL(request.url).pathname) ?? "")) {
      void response.body?.cancel().catch(() => {});
      const refusal = unavailable(request, "post-decision-pending");
      refusal.headers.set("x-njpbs-publication-refresh", "pending");
      return refusal;
    }
    const headers = new Headers(response.headers);
    headers.set("cache-control", "no-store");
    if (pending) {
      headers.set("x-njpbs-publication-refresh", "pending");
      headers.set("Retry-After", "1");
      headers.set("cache-control", "no-store");
    }
    if (["/_publication.json", "/_content-status.json"].includes(new URL(request.url).pathname)) {
      headers.set("x-njpbs-publication-origin", target.workerName);
      headers.set("cache-control", "no-store");
      // Boardwalk reads the mark from another origin.
      if (pending) headers.set("access-control-expose-headers", "x-njpbs-publication-refresh");
    }
    return withUnavailableReason(
      new Response(request.method === "HEAD" ? null : response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      }),
      "post-assets-unavailable",
    );
  }

  const publicReader = {
    async fetch(
      request: Request,
      declarations: DeclaredWithdrawal[],
      retryExpired = true,
      withdrawalObserved = false,
      absenceObserved = false,
    ): Promise<Response | null> {
      let withdrawalKnown = true;
      let staticMiss: Response | undefined;
      // Static copies predate later withdrawals. Unknown durable state never
      // authorizes an Assets or last-good copy; fresh authority may still decide.
      const copy = (pending: boolean, codeRequest?: Request) =>
        absenceObserved
          ? absent("post-withdrawal-retry")
          : withdrawalObserved
            ? unavailableWithoutCopy(request, "list-withdrawal-unknown")
            : withdrawalKnown
              ? assets(request, pending, codeRequest, staticMiss)
              : // A fresh catalog without this Post sets codeRequest.
                codeRequest && slug
                ? unknownPost(request, slug)
                : unavailable(request, "post-withdrawal-unknown");
      // The CMS said in this request that the content is not public, so no copy can answer.
      const absent = (reason: UnavailableReason) =>
        unlessWithdrawn(path!, dependencies.readAbsence, async () => unavailableWithoutCopy(request, reason));
      const url = new URL(request.url);
      if (url.origin !== target.origin) return null;
      let path: string | null;
      try {
        path = publicPath(url.pathname);
      } catch {
        return new Response(null, { status: 404, headers: { "cache-control": "no-store" } });
      }
      if (!path) return null;
      const probe =
        path === "/_publication.json" && (url.searchParams.has("candidate") || url.searchParams.has("version"));
      const normalized = new URL(url);
      normalized.pathname = path;
      const workerRequest = new Request(normalized, request);
      if (probe) {
        const worker = createNoBuildPostWorker({
          ...dependencies,
          target,
          now: () => new Date(now()),
          getDecision: async (probePath, method, identity) => {
            const reply = await timed(
              Promise.resolve().then(() => dependencies.getDecision(probePath, method, identity)),
            );
            if (reply.kind !== "baseline-probe") throw new Error("Unleased public artifact probe");
            return reply;
          },
        });
        return worker.fetch(workerRequest);
      }
      if (path === "/_publication.json" && url.searchParams.get("cms-context") === "code") {
        return assets(request, false);
      }
      if (!["GET", "HEAD"].includes(request.method)) return assets(request, false);
      const slug = postSlugForPath(path);
      let withdrawal: Withdrawal | null = null;
      if (slug && dependencies.readWithdrawal) {
        try {
          withdrawal = await dependencies.readWithdrawal(slug);
        } catch {
          withdrawalKnown = false;
        }
      }
      if (withdrawal) {
        // A republish retains the tombstone. Qualify the current owner
        // before allowing it to decide this response.
        return resolvePostTombstone(workerRequest, path, slug!, withdrawal);
      }
      if (path.startsWith("/_astro/")) {
        const asset = await dependencies.fetchAsset(request);
        if (asset.status !== 404) return asset;
        staticMiss = asset;
      }
      if (dependencies.rendererReady === false) return copy(false);
      // Aggregate/context ownership does not depend on an admitted Post. The
      // same authoritative route cache serves it before an empty Post catalog.
      const independent = isIndependentPostBackgroundPath(path);
      const authorityKey = independent ? keyFor(path, "GET") : catalogKey;
      const readCatalog = async () => {
        const answer = await decision(authorityKey, independent ? path : "/_publication.json", "GET");
        return slug &&
          answer.state === "ready" &&
          answer.expiresAt <= now() &&
          (!withdrawalKnown || !catalogPosts(answer.reply).some((post) => post.ownedSlugs.includes(slug)))
          ? // A healthy refresh may add this slug. Await it before either Assets
            // or refusal answers an unowned route; join the in-flight revalidation.
            refresh(catalogKey, "/_publication.json", "GET")
          : answer;
      };
      let ownRoute: Entry | undefined;
      let ownRead: ReturnType<typeof setTimeout> | undefined;
      let catalog = await (slug
        ? Promise.race([
            readCatalog(),
            new Promise<Entry>((done) => {
              ownRead = setTimeout(async () => {
                const own = await decision(keyFor(path, "GET"), path, "GET");
                if (own.state !== "ready" || own.reply.kind === "pass") return;
                ownRoute = own;
                done(unavailableAuthority(""));
              }, OWN_READ_AFTER_MS);
            }),
          ]).finally(() => clearTimeout(ownRead))
        : readCatalog());
      // Boardwalk names the newest change that it knows, and a release proof reads past a kept catalog, because its
      // release can build the same commit. Anyone can name a change, so a catalog younger than TTL_MS still answers.
      // It stays marked while it is older than the change.
      const change =
        slug || independent ? 0 : url.searchParams.has("cms-code") ? now() - TTL_MS : Math.min(namedChange(url), now());
      const older = () => catalog.state === "ready" && (catalog.readAt ?? 0) < change;
      if (older()) catalog = await refresh(catalogKey, "/_publication.json", "GET");
      // A Post's own decision does not need the whole-site catalog, which can
      // fail for minutes after a release switch (#1061). Only Assets need it.
      if (catalog.state === "unavailable" && catalog.withdrawalBlocked) {
        // A list can answer without its withdrawn items. An absent record is itself the withdrawn item.
        if (catalog.withdrawalBlocked === "record") return absent("post-withdrawal-retry");
        return unavailableWithoutCopy(request, "list-withdrawal-unknown");
      }
      if (catalog.state === "unavailable" && !slug) return copy(true);
      if (catalog.state === "ready") {
        if (slug && catalog.reply.catalog?.refusedPosts?.some((post) => post.ownedSlugs.includes(slug))) {
          return unavailable(request, "post-refused");
        }
        const posts = independent ? [] : catalogPosts(catalog.reply);
        if (!independent && !posts.length)
          return copy(refreshes.has(catalogKey.url), slug && catalog.expiresAt > now() ? workerRequest : undefined);
        if (slug && !posts.some((post) => post.ownedSlugs.includes(slug))) {
          // Only a fresh catalog can prove that a route belongs to code Assets.
          if (catalog.expiresAt <= now()) return copy(true);
          return copy(false, workerRequest);
        }
      }
      // GET supplies complete bytes for the shared GET/HEAD render entry.
      // Both status files are made from the one catalog.
      const fromCatalog =
        path === "/_publication.json" ||
        (path === "/_content-status.json" && catalog.state === "ready" && catalog.reply.catalog !== undefined);
      const routeKey = independent ? authorityKey : fromCatalog ? catalogKey : keyFor(path, "GET");
      const route =
        routeKey.url === authorityKey.url
          ? catalog
          : (catalog.state === "unavailable" && ownRoute) ||
            (await decision(routeKey, path, "GET", catalog.state === "ready" ? catalog.catalogId : ""));
      if (route.state === "unavailable" && route.withdrawalBlocked) {
        return unavailableWithoutCopy(request, "list-withdrawal-unknown");
      }
      if (route.state === "unavailable" || (slug && route.reply.kind === "pass")) return copy(true);
      if (catalog.state === "unavailable" && route.reply.kind !== "gone") {
        // The route replaces only a copy of a known version that is not newer,
        // or a failed marker read, which leaves fresh authority to decide.
        // Every other answer (a withdrawal, a verified republish) stands.
        const retained = await lastGoodFallback(request);
        const retainedVersion = Number(retained?.headers.get("x-njpbs-retained-source-version") ?? NaN);
        const markerUnread =
          retained?.status === 503 &&
          retained.headers.get(UNAVAILABLE_REASON_HEADER) === "last-good-withdrawal-unknown";
        if (
          retained &&
          !markerUnread &&
          !(
            retained.status === 200 &&
            Number.isSafeInteger(retainedVersion) &&
            retainedVersion <= Number(route.reply.receipt?.sourceVersion)
          )
        )
          return retained;
        if (markerUnread) withdrawalKnown = false;
        void retained?.body?.cancel().catch(() => {});
      }
      const withdrawn = route.reply.kind === "gone" || recordAbsent(route.reply);
      if (withdrawn && route.retryAt !== undefined) return absent("post-withdrawal-retry");
      if (blocksWithdrawalFallback(route.reply)) return unavailableWithoutCopy(request, "list-withdrawal-unknown");
      const withdrawalHeader =
        route.reply.kind === "background" ? route.reply.headers?.["x-njpbs-background-withdrawal-revision"] : undefined;
      const requiredRevision = withdrawalHeader === undefined ? null : Number(withdrawalHeader);
      // The CMS names every withdrawal since these bytes, so no catalog read can lag them.
      const declared =
        route.reply.kind === "background" && route.reply.withdrawn !== undefined
          ? declaredWithdrawals(route.reply.withdrawn, requiredRevision)
          : undefined;
      if (declared === null) return unavailableWithoutCopy(request, "declared-withdrawal-invalid");
      if (
        requiredRevision !== null &&
        (!Number.isSafeInteger(requiredRevision) ||
          requiredRevision <= 0 ||
          (!declared &&
            (path === MEANING_INDEX_PATH || !usesWithdrawalCatalog(path) || !dependencies.readWithdrawnSlugs)))
      ) {
        return unavailableWithoutCopy(request, "list-withdrawal-unknown");
      }
      if (declared) declarations.push(declared);
      const readWithdrawals = declared ? async () => declared.catalog : dependencies.readWithdrawnSlugs!;
      const canReread = retryExpired && (requiredRevision === null || !!declared || !path.startsWith("/pagefind/"));
      const reread = (response: Response | null) => {
        void response?.body?.cancel().catch(() => {});
        return publicReader.fetch(
          request,
          declarations,
          false,
          withdrawalObserved || requiredRevision !== null,
          withdrawn,
        );
      };
      // Unknown withdrawal state needs fresh authority; the stale window is not fresh.
      const bound = catalog.state === "ready" ? catalog : route;
      const expiresAt = withdrawalKnown
        ? Math.min(bound.staleUntil, route.staleUntil)
        : Math.min(bound.expiresAt, route.expiresAt);
      const renderKey = (key: Request) => {
        const url = new URL(key.url);
        url.searchParams.set("__authority_catalog", bound.catalogId);
        return new Request(url, key);
      };
      const worker = createNoBuildPostWorker({
        ...dependencies,
        target,
        now: () => new Date(now()),
        async fetchAsset(assetRequest) {
          // Reuse the miss only for this request with the original URL. A
          // normalized asset spelling can have a separate Assets response.
          if (staticMiss && assetRequest === workerRequest && workerRequest.url === request.url) return staticMiss;
          return dependencies.fetchAsset(assetRequest);
        },
        cache: {
          match: (key) => dependencies.cache.match(renderKey(key as Request)),
          put: (key, response) => dependencies.cache.put(renderKey(key as Request), response),
        },
        livePosts: {
          read: () =>
            dependencies.getDecision("/posts/", "GET", {
              withdrawnAddresses: true,
              withdrawnRecords: true,
              withdrawnLinks: true,
              liveRecords: true,
              background: true,
            }),
          cache: dependencies.cache,
          busy: authority.livePosts,
          waitUntil: (task) => dependencies.waitUntil(task),
        },
        getDecision: async (currentPath, method) => {
          if (currentPath !== path || !["GET", "HEAD"].includes(method) || expiresAt <= now()) {
            throw new Error("Public decision expired");
          }
          // One response uses one bounded authority snapshot. A concurrent
          // revalidation cannot mix new receipt fields with older render input.
          return structuredClone(route.reply);
        },
      });
      // The CMS can name every withdrawal and say that none of them is in this list.
      const nothingToRemove =
        !!declared && !declared.catalog.slugs.size && !declared.pages.length && !declared.links.length;
      // Read GET list bytes for a qualified HEAD so both methods make the same decision.
      const filterWithdrawal =
        requiredRevision !== null &&
        !nothingToRemove &&
        (filterableList(path) || (!!declared && !catalogOnlyDependency(path)));
      let response = await worker.fetch(
        filterWithdrawal && request.method === "HEAD" ? new Request(workerRequest, { method: "GET" }) : workerRequest,
      );
      if (filterWithdrawal) {
        if (response?.status !== 200 || !response.body) {
          if (canReread && expiresAt <= now()) return reread(response);
          return unavailableWithoutCopy(request, "list-withdrawal-unknown");
        }
        try {
          response = await withoutWithdrawnPosts(
            path,
            response,
            readWithdrawals,
            dependencies.readAbsence,
            requiredRevision,
            declared?.pages,
            declared?.links,
          );
        } catch {
          return unavailableWithoutCopy(request, "list-withdrawal-unknown");
        }
        if (!response) return unavailableWithoutCopy(request, "list-withdrawal-unknown");
        if (request.method === "HEAD") {
          void response.body?.cancel().catch(() => {});
          response = new Response(null, response);
        }
      } else if (requiredRevision !== null) {
        try {
          if ((await readWithdrawals()).withdrawalRevision < requiredRevision) {
            return unavailableWithoutCopy(request, "list-withdrawal-unknown");
          }
        } catch {
          return unavailableWithoutCopy(request, "list-withdrawal-unknown");
        }
      }
      if (response?.status === 200 && response.headers.get("x-njpbs-content-source") === "cms-static-return") {
        const context = await codeContext(workerRequest);
        if (context && [200, 301, 302, 308, 410].includes(context.status)) response = context;
        else if (context?.status === 503 && context.headers.get(WITHDRAWAL_UNKNOWN_HEADER) === "unknown")
          return context;
        else if (context) {
          const headers = new Headers(response.headers);
          headers.set("x-njpbs-publication-refresh", "pending");
          response = new Response(response.body, { status: response.status, headers });
        }
      }
      const proofCurrent = (await current(authorityKey, catalog)) === true && (await current(routeKey, route)) === true;
      if (!proofCurrent || expiresAt <= now()) {
        // A purge or expiry during rendering ends this proof. Requalify the
        // request once and carry any observed withdrawal across the retry.
        if (canReread) return reread(response);
        void response?.body?.cancel().catch(() => {});
        if (requiredRevision !== null || withdrawalObserved)
          return unavailableWithoutCopy(request, "list-withdrawal-unknown");
        if (proofCurrent) return unavailable(request, "post-decision-expired");
        return withdrawn ? absent("post-retry-purged") : copy(true);
      }
      if (!response || useAssetsForUnavailablePost(response.status)) {
        return withdrawn
          ? unavailableWithoutCopy(request, "post-withdrawn-unrendered")
          : // A failed render leaves an old status file, so its reader must ask again. A static release proof must refuse.
            copy(fromCatalog && response !== null && route.reply.kind !== "static");
      }
      if (older()) {
        response = new Response(response.body, response);
        response.headers.set("x-njpbs-publication-refresh", "pending");
        response.headers.set("access-control-expose-headers", "x-njpbs-publication-refresh");
      }
      return response;
    },
  };

  /** A kept or released author page can be older than the choice to unpublish the profile, so the profile decides
   * first. The answer is 404 and not 410: a 410 would tell that a person with an unpublished profile has this address. */
  async function unlessUnpublished(
    request: Request,
    path: string | null,
    copy: Response | null,
  ): Promise<Response | null> {
    if (
      copy?.status !== 200 ||
      !/^\/authors\/[^/]+\/$/.test(path ?? "") ||
      // The CMS withholds its own page from the moment that a profile is unpublished.
      (copy.headers.has("x-njpbs-background-renderer-sha") &&
        copy.headers.get("x-njpbs-publication-refresh") !== "pending")
    )
      return copy;
    const answer = await unlessWithdrawn(path!, dependencies.readAbsence, async () => copy);
    if (answer.status !== 410) return answer;
    const page = await siteShell(answer, target.origin, dependencies.fetchAsset).catch(() => null);
    const headers = new Headers(page?.headers ?? SECURITY_HEADER_BASELINE);
    headers.set("cache-control", "no-store");
    return new Response(request.method === "HEAD" ? null : (page?.body ?? null), { status: 404, headers });
  }

  async function readPublic(request: Request, path: string | null): Promise<Response | null> {
    const declarations: DeclaredWithdrawal[] = [];
    const response = await publicReader.fetch(request, declarations);
    const reason = response?.headers.get(UNAVAILABLE_REASON_HEADER);
    if (
      !path ||
      !isIndependentPostBackgroundPath(path) ||
      /^\/(?:pagefind|_astro)(?:\/|$)/.test(path) ||
      response?.status !== 503 ||
      (reason !== "list-withdrawal-unknown" &&
        reason !== "list-names-withdrawn-post" &&
        reason !== "declared-withdrawal-invalid")
    )
      return response;
    const recover = () => filteredCopy(request, path, response, reason, declarations);
    // The filter checks what the page names. The content record says whether this Program or Event is itself public.
    return isRecordPath(path) ? unlessWithdrawn(path, dependencies.readAbsence, recover) : recover();
  }

  /** The last prepared output, else the Assets copy, without withdrawn items; else the refusal itself. */
  async function filteredCopy(
    request: Request,
    path: string,
    refusal: Response,
    reason: UnavailableReason,
    declarations: DeclaredWithdrawal[],
  ): Promise<Response> {
    // The retained aggregate may lag a withdrawal. Keep it outside the
    // current-authority cache so the next request can serve a filtered copy.
    const unconditioned = new Request(new URL(path, request.url));
    const retainedAggregateReader = createNoBuildPostWorker({
      ...dependencies,
      target,
      now: () => new Date(now()),
      cache: { match: async () => undefined, put: async () => {} },
      getDecision: async (path, method) => {
        const reply = await timed(
          dependencies.getDecision(path, method, {
            retainedAggregate: true,
            withdrawnAddresses: true,
            withdrawnRecords: true,
            withdrawnLinks: true,
            ...(path === MEANING_INDEX_PATH ? { meaningWithdrawalSources: true } : {}),
          }),
        );
        if (reply.withdrawn !== undefined) {
          const declared = declaredWithdrawals(
            reply.withdrawn,
            Number(reply.headers?.["x-njpbs-background-withdrawal-revision"]),
          );
          if (!declared) throw new Error("Invalid retained withdrawal declaration");
          declarations.push(declared);
        }
        return reply;
      },
    });
    const retained = await retainedAggregateReader.fetch(unconditioned);
    const catalog = !catalogOnlyDependency(path)
      ? await Promise.resolve()
          .then(() => dependencies.readWithdrawnSlugs?.())
          .catch(() => undefined)
      : undefined;
    const known = {
      withdrawalRevision: catalog?.withdrawalRevision ?? 0,
      slugs: new Set(catalog?.slugs),
      postSlugsById: new Map(catalog?.postSlugsById),
    };
    const pages = declarations.flatMap((declared) => {
      for (const slug of declared.catalog.slugs) known.slugs.add(slug);
      for (const [id, slug] of declared.catalog.postSlugsById) known.postSlugsById.set(id, slug);
      return declared.pages;
    });
    const links = declarations.flatMap((declared) => declared.links);
    let unfilterable = false;
    const qualify = async (copy: Response | null, fromReceipt: boolean): Promise<Response | null> => {
      if (!copy) return null;
      if (!useAssetsForUnavailablePost(copy.status)) {
        if (copy.status !== 200 || catalogOnlyDependency(path)) return copy;
        if (catalog || (fromReceipt && declarations.length)) {
          try {
            const filtered = await withoutWithdrawnPosts(
              path,
              copy,
              async () => known,
              dependencies.readAbsence,
              0,
              pages,
              links,
            );
            unfilterable ||= !filtered;
            return filtered;
          } catch {
            /* Try the other copy when these bytes are invalid. */
          }
        } else if (fromReceipt && reason !== "list-names-withdrawn-post") return copy;
      }
      void copy.body?.cancel().catch(() => {});
      return null;
    };
    const copy =
      (await qualify(retained, true)) ?? (await qualify(await dependencies.fetchAsset(unconditioned), false));
    if (!copy) return unfilterable ? unavailable(request, "list-names-withdrawn-post") : refusal;
    void refusal.body?.cancel().catch(() => {});
    if (copy.status !== 200 && copy.status !== 404) return withUnavailableReason(copy, "post-assets-unavailable");
    const headers = new Headers(copy.headers);
    headers.set("cache-control", "no-store");
    headers.set("x-njpbs-publication-refresh", "pending");
    if (request.method === "HEAD") void copy.body?.cancel().catch(() => {});
    return new Response(request.method === "HEAD" ? null : copy.body, { status: copy.status, headers });
  }

  function recordGone(withdrawal: RecordWithdrawal): Response {
    return new Response(null, {
      status: 410,
      headers: {
        ...SECURITY_HEADER_BASELINE,
        "cache-control": "no-store",
        "x-njpbs-content-source": "durable-record-withdrawal",
        "x-njpbs-record-id": withdrawal.recordId,
        "x-njpbs-record-family": withdrawal.family,
        "x-njpbs-publication-operation": withdrawal.operationId,
        "x-njpbs-source-version": String(withdrawal.sourceVersion),
        "x-njpbs-withdrawal-revision": String(withdrawal.revision),
        "x-njpbs-durable-withdrawal-operation": withdrawal.operationId,
        "x-robots-tag": "noindex, nofollow",
      },
    });
  }
  function outranksRecordWithdrawal(response: Response | null, marker: RecordWithdrawal): boolean {
    if (
      !response ||
      response.headers.get("x-njpbs-record-id") !== marker.recordId ||
      response.headers.get("x-njpbs-record-family") !== marker.family
    )
      return false;
    const revision = Number(response.headers.get("x-njpbs-record-generation"));
    const sourceVersion = Number(response.headers.get("x-njpbs-source-version"));
    return (
      Number.isSafeInteger(revision) &&
      Number.isSafeInteger(sourceVersion) &&
      sourceVersion >= marker.sourceVersion &&
      ((response.status === 410 &&
        response.headers.get("x-njpbs-record-visible") === "false" &&
        revision >= marker.revision) ||
        (response.status === 200 &&
          response.headers.get("x-njpbs-record-visible") === "true" &&
          revision > marker.revision))
    );
  }
  /** True when no current CMS answer decided this response: a refusal, or a copy that waits for one. */
  function unansweredRecord(response: Response | null): boolean {
    return response?.status === 503 || response?.headers.get("x-njpbs-publication-refresh") === "pending";
  }
  /** Rejects when durable withdrawal state is unknown. */
  async function recordAuthority(path: string) {
    return await Promise.resolve().then(() => dependencies.readRecordAuthority?.(path) ?? null);
  }
  const reader = {
    async fetch(request: Request): Promise<Response | null> {
      const url = new URL(request.url);
      if (url.origin !== target.origin) return null;
      let path: string | null;
      try {
        path = publicPath(url.pathname);
      } catch {
        return new Response(null, { status: 404, headers: { "cache-control": "no-store" } });
      }
      if (!path || !publicRecordFamily(path)) {
        const response = await unlessUnpublished(request, path, await readPublic(request, path));
        // The kept entry file can name an index that a newer one replaced (#2466). A search file that is gone
        // ends that answer, so the next search reads the present entry.
        if (response?.status === 404 && path?.startsWith("/pagefind/"))
          await timed(dependencies.cache.delete(keyFor(SEARCH_ENTRY_PATH, "GET")), STALL_GUARD_MS).catch(() => false);
        return retain(request, response);
      }
      // No record or index can have this address, so no withdrawal can either.
      if (!/^\/(?:programs|shows|events)\/$/.test(path) && !isRecordPath(path)) return null;
      // Unknown withdrawal state refuses every Record answer, live or static.
      let before: RecordRouteAuthority | null;
      try {
        before = await recordAuthority(path);
      } catch {
        return unknownRecord(request, path, "record-withdrawal-unknown");
      }
      const marker = before?.withdrawal;
      // A compiled capability is default-off. R2 ownership is the dispatch hint;
      // it grants no content authority and makes unregistered routes cost no RPC.
      if (marker && (dependencies.recordRendererReady !== true || dependencies.rendererReady === false))
        return unlessWithdrawn(path, dependencies.readAbsence, () => republishedRecord(request, path));
      if (dependencies.recordRendererReady !== true) return null;
      if (before?.owned === false && !marker) return null;
      const response = await readPublic(request, path);
      let after: RecordRouteAuthority | null;
      try {
        after = await recordAuthority(path);
      } catch {
        // Only a newer public answer outranks a marker observed before.
        if (
          marker &&
          !unansweredRecord(response) &&
          (response?.status === 410 || !outranksRecordWithdrawal(response, marker))
        )
          return recordGone(marker);
        void response?.body?.cancel().catch(() => {});
        return unknownRecord(request, path, "record-withdrawal-unknown");
      }
      const latest = after?.withdrawal;
      if (marker && !latest) return recordGone(marker);
      if (latest && unansweredRecord(response)) {
        // The marker stays after a republish, so it cannot say alone that the record is gone (#2429).
        if (response!.status === 503 || response!.headers.get(REPUBLISHED_AFTER_HEADER) === latest.operationId)
          return response;
        void response!.body?.cancel().catch(() => {});
        return unavailable(request, "last-good-record-withdrawal-unknown");
      }
      if (latest && !outranksRecordWithdrawal(response, latest)) return recordGone(latest);
      if (latest && response?.status === 410) {
        const headers = new Headers(response.headers);
        headers.set("x-njpbs-durable-withdrawal-operation", latest.operationId);
        headers.set("x-njpbs-withdrawal-revision", String(latest.revision));
        return new Response(response.body, { status: response.status, headers });
      }
      if (latest && response?.status === 200) {
        const headers = new Headers(response.headers);
        headers.set(REPUBLISHED_AFTER_HEADER, latest.operationId);
        return retain(request, new Response(response.body, { status: response.status, headers }));
      }
      return retain(request, response);
    },
  };
  const feed = createLiveBlogFeedReader({
    target,
    rendererSha: dependencies.rendererSha,
    cache: dependencies.cache,
    now,
    readPage: async (request) => (await reader.fetch(request)) ?? dependencies.fetchAsset(request),
  });
  return {
    async fetch(request: Request): Promise<Response | null> {
      return (await feed(request)) ?? reader.fetch(request);
    },
  };
}
