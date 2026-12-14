// The Post slug contract, shared by the boundary that MINTS a slug and the
// build that turns one into a route.
//
// These two had drifted, and the drift was load-bearing. The save boundary
// minted post slugs by lowercasing the title and hyphenating the rest, with no
// reserved-word list and no length bound, while the public loader judged the
// stored value against a stricter list and refused anything reserved or over 80
// characters. A post titled "New" was therefore accepted, reserved forever in
// cmsPosts, and then refused by the loader -- and because a strict publish build
// fails on the first invalid document, that one post bricked the whole build.
//
// The loader has since been loosened to accept everything the writer can mint,
// which stops the build from breaking. This module is the other half: it stops
// the bad slug being minted in the first place, and it makes the two rules one
// piece of code instead of two that happen to agree.
//
//   isMintablePostSlug          -- what the writer may CREATE. The strict one:
//                                  shaped, bounded, never a reserved word.
//   isServerMintableSlugShape   -- what the build may ROUTE. Shape only, exactly
//                                  as permissive as the loader already is.
//
// The invariant, pinned by `post-slug-parity.test.ts`: every mintable slug is
// routable. The build may still refuse a genuinely unroutable string (a path
// separator, an uppercase, an empty slug), but it can never refuse a slug the
// writer was allowed to mint. That is what keeps the posture migration-safe:
// slugs already stored under the old, looser mint rule -- a reserved word, or
// 80-plus characters -- keep building and keep their URLs, while nothing new can
// be minted in that shape again.

/** The shape both sides require: lowercase segments joined by single hyphens. */
export const POST_SLUG_SHAPE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * What the public build will route.
 *
 * Shape only, and deliberately so: this is the permissive half. It must accept
 * every slug the writer can legally mint, including anything already stored
 * under the older rule, or a legal save can fail the public build.
 */
export function isServerMintableSlugShape(value: unknown): value is string {
  return typeof value === "string" && POST_SLUG_SHAPE.test(value);
}

// The locale prefix is part of the stored route key. The existing canonical
// and retired-slug indexes can reserve the same bare slug in each language.
export function isSpanishPostSlug(value: unknown): value is string {
  return typeof value === "string" && value.startsWith("es/") && isServerMintableSlugShape(value.slice(3));
}

export function isPostRouteSlug(value: unknown): value is string {
  return isServerMintableSlugShape(value) || isSpanishPostSlug(value);
}

// The NJ Spotlight News section (#1409, #1403). The editor's Spotlight News
// label (`spotlightNews`) puts an English Post in the Spotlight collection, and
// its one canonical address is `/njspotlight/<slug>/`. Every other Post stays at
// `/posts/<slug>/`, and Spanish editions stay at `/es/posts/<slug>/`.
//
// The section is not part of the slug. Both English addresses resolve to the
// same slug, so slugs stay unique across sections and the one owner of a slug
// decides which address is canonical; it answers the other with a single 301.
// A label change therefore moves a Post on its next publish without a build or a
// slug change. Any code that turns a Post into an address passes the section,
// so no caller can fall back to `/posts/` for a labeled Post by omission.
// Archive imports (`spotlightArchive`) keep `/posts/` until the archive import
// lands its own route slice.
export const SPOTLIGHT_POST_ROUTE_BASE = "/njspotlight/";

/** True when a Post's published metadata places it in the Spotlight section. */
export function isSpotlightPostRoute(
  metadata: { slug?: unknown; spotlightNews?: unknown; spotlightArchive?: unknown } | null | undefined,
): boolean {
  return (
    metadata?.spotlightNews === true && metadata.spotlightArchive !== true && isServerMintableSlugShape(metadata.slug)
  );
}

export function postRoutePath(slug: string, spotlight: boolean): string {
  if (!isPostRouteSlug(slug)) throw new Error("Invalid Post route slug");
  if (typeof spotlight !== "boolean") throw new Error("A Post route needs its section");
  if (isSpanishPostSlug(slug)) return `/es/posts/${slug.slice(3)}/`;
  return spotlight ? `${SPOTLIGHT_POST_ROUTE_BASE}${slug}/` : `/posts/${slug}/`;
}

/** The route capability this renderer declares in its release seal. */
export const RENDERED_POST_ROUTES = { spotlightRouteVersion: 1 } as const;

/** A labeled Post is in the Spotlight section only for a renderer whose
 * contract declares spotlightRouteVersion 1; an older renderer keeps every
 * Post at /posts/ and never receives an address it cannot serve. */
export function spotlightRouteFor(
  contract: { spotlightRouteVersion?: unknown } | null | undefined,
  metadata: { slug?: unknown; spotlightNews?: unknown; spotlightArchive?: unknown } | null | undefined,
): boolean {
  return contract?.spotlightRouteVersion === 1 && isSpotlightPostRoute(metadata);
}

/** The canonical address of a Post for the renderer that serves it. */
export function postPathFor(
  metadata: { slug?: unknown; spotlightNews?: unknown; spotlightArchive?: unknown },
  contract: { spotlightRouteVersion?: unknown } | null,
): string {
  if (contract === undefined) throw new Error("A Post address needs the active renderer contract");
  // postRoutePath refuses anything that is not a Post route slug.
  return postRoutePath(metadata.slug as string, spotlightRouteFor(contract, metadata));
}

/** The section of a stored Post address. A labeled Post is at /njspotlight/ for a
 * renderer that declares the section and at /posts/ in contexts and receipts that
 * an older renderer retained; an unlabeled Post is only at /posts/. */
export function storedPostSection(
  metadata: { slug?: unknown; spotlightNews?: unknown; spotlightArchive?: unknown } | null | undefined,
  storedPath: unknown,
): boolean {
  return (
    isSpotlightPostRoute(metadata) && typeof storedPath === "string" && storedPath.startsWith(SPOTLIGHT_POST_ROUTE_BASE)
  );
}

/** Every address that resolves to a slug: its canonical one and the one that redirects. */
export function postRoutePaths(slug: string): string[] {
  return isSpanishPostSlug(slug)
    ? [postRoutePath(slug, false)]
    : [postRoutePath(slug, false), postRoutePath(slug, true)];
}

export function postSlugForPath(path: string): string | undefined {
  const match = /^(?:(\/es)?\/posts|\/njspotlight)\/([^/]+)\/$/.exec(path);
  if (match && isServerMintableSlugShape(match[2])) return match[1] ? `es/${match[2]}` : match[2];
}

/**
 * One key for a Post in either section. Content saves /posts/ or /njspotlight/
 * addresses, so matching a saved address to a page compares these keys.
 */
export function postPathKey(path: string): string {
  const slug = postSlugForPath(path);
  return slug ? postRoutePath(slug, false) : path;
}

/** True for the canonical address of an English Post in either section. */
export function isEnglishPostPath(path: unknown): path is string {
  const slug = typeof path === "string" ? postSlugForPath(path) : undefined;
  return slug !== undefined && !isSpanishPostSlug(slug);
}

/** Longest slug the writer may MINT, matching the author-slug bound. */
export const POST_SLUG_MAX = 80;

/**
 * Slugs no post may be minted with, because each reads as a listing or an
 * action rather than as one story -- `/posts/index/`, `/posts/all/` and
 * `/posts/new/` look like site furniture.
 *
 * Enforced at mint time only. A stored slug that is one of these still routes:
 * refusing it at build time is what bricked the build, and the word is a matter
 * of editorial taste, not of route safety.
 */
export const RESERVED_POST_SLUGS: readonly string[] = [
  "index",
  "all",
  "new",
  "edit",
  "page",
  "feed",
  "rss",
  "search",
  "tag",
  "tags",
];

/**
 * Disambiguating tail for a title that slugifies to a reserved word.
 *
 * "New" becomes "new-post" rather than a numbered "new-2" or an anonymous
 * fallback, so the URL still reads as the story it names.
 */
export const RESERVED_POST_SLUG_TAIL = "-post";

/**
 * Last-resort root for a title with no sluggable characters at all -- a
 * headline written entirely in emoji, or in a script that folds to nothing.
 */
export const POST_SLUG_FALLBACK_ROOT = "njpbs-post";

/**
 * Fold a title into the slug shape: diacritics removed, apostrophes dropped so
 * "state's" reads as "states" rather than "state-s", every other punctuation run
 * collapsed to one hyphen, and the result bounded.
 */
export function slugifyPostTitle(value: unknown): string {
  return String(value ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, POST_SLUG_MAX)
    .replace(/-+$/g, "");
}

/** What the writer may mint: shaped, bounded, and not a reserved word. */
export function isMintablePostSlug(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= POST_SLUG_MAX &&
    POST_SLUG_SHAPE.test(value) &&
    !RESERVED_POST_SLUGS.includes(value)
  );
}

/**
 * The mint root for a display name: always mintable, never empty, never
 * reserved. Every candidate below is derived from it.
 */
export function mintablePostSlugRoot(displayName: unknown): string {
  const slug = slugifyPostTitle(displayName);
  if (slug === "") return POST_SLUG_FALLBACK_ROOT;
  if (RESERVED_POST_SLUGS.includes(slug)) return `${slug}${RESERVED_POST_SLUG_TAIL}`;
  return slug;
}

/**
 * The `attempt`-th candidate for a root: the root itself, then `-2`, `-3`, and
 * so on. The root is truncated to make room for the tail so a long title cannot
 * push a suffixed candidate past POST_SLUG_MAX, which is the other half of the
 * old drift -- an over-length slug was mintable and then unroutable.
 *
 * `attempt` counts from 1. The result is always mintable.
 */
export function postSlugCandidate(root: string, attempt: number): string {
  if (!Number.isSafeInteger(attempt) || attempt < 1) {
    throw new Error("A post slug attempt counts from 1");
  }
  const base = isMintablePostSlug(root) ? root : POST_SLUG_FALLBACK_ROOT;
  if (attempt === 1) return base;
  const tail = `-${attempt}`;
  const trimmed = base.slice(0, POST_SLUG_MAX - tail.length).replace(/-+$/g, "");
  // A root that trims away entirely (impossible for a shaped root, but the
  // arithmetic should not depend on that) falls back rather than mint "-2".
  return `${trimmed === "" ? POST_SLUG_FALLBACK_ROOT : trimmed}${tail}`;
}
