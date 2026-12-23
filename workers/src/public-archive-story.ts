import { SECURITY_HEADER_BASELINE } from "../../packages/content-core/src/public-security-headers";
import { isPostRouteSlug, postSlugForPath } from "../../functions/lib/post-slug-contract";
import { projectPublishedPostRead } from "../../site/src/lib/published-post-shadow";
import type { PublishedPostContent } from "../../site/src/lib/published-post-shadow";
import { UNAVAILABLE_REASON_HEADER } from "./public-unavailable-reason";

/** The address of the Post that replaced this story, or null. */
function movedSlug(story: unknown): string | null {
  const { kind, slug } = (story ?? {}) as { kind?: unknown; slug?: unknown };
  if (kind !== "moved-story") return null;
  if (typeof slug !== "string" || !isPostRouteSlug(slug)) throw new Error("Invalid moved story");
  return slug;
}

/**
 * True when no Post answered for this address. The Post reader stops waiting after three seconds,
 * and a cold start of the content service takes longer. The archive read has more time, and it
 * gives no story for an address that a published Post holds.
 */
const noPostAnswer = (response: Response) =>
  response.status === 404 || response.headers.get(UNAVAILABLE_REASON_HEADER) === "post-decision-pending";

/**
 * A Spotlight address that no published Post holds can belong to an archive story, which is
 * served from its own collection without a build. The caller supplies `readStory` only on
 * development until management approves the move (#1395).
 */
export async function archiveStoryResponse(
  request: Request,
  response: Response,
  deps: {
    rendererSha: string;
    readStory?: (path: string) => Promise<unknown>;
    render(content: PublishedPostContent): Promise<string>;
  },
): Promise<Response> {
  const { pathname } = new URL(request.url);
  const slug = pathname.startsWith("/njspotlight/") ? postSlugForPath(pathname) : null;
  if (!deps.readStory || !noPostAnswer(response) || !["GET", "HEAD"].includes(request.method) || !slug) return response;
  let html: string;
  try {
    const story = await deps.readStory(pathname);
    const moved = movedSlug(story);
    if (moved)
      return new Response(null, {
        status: 301,
        headers: {
          ...SECURITY_HEADER_BASELINE,
          location: `/njspotlight/${moved}/`,
          "cache-control": "public, max-age=0, must-revalidate",
        },
      });
    const content = projectPublishedPostRead(story, slug, deps.rendererSha, new Date());
    if (!content) return response;
    html = await deps.render(content);
  } catch {
    // The story exists or may exist, so a "not found" answer would be wrong.
    return new Response(null, { status: 503, headers: { "cache-control": "no-store", "retry-after": "30" } });
  }
  return new Response(request.method === "HEAD" ? null : html, {
    headers: {
      ...SECURITY_HEADER_BASELINE,
      "content-type": "text/html; charset=utf-8",
      "cache-control": "public, max-age=0, must-revalidate",
    },
  });
}
