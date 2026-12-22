import { SECURITY_HEADER_BASELINE } from "../../packages/content-core/src/public-security-headers";
import { postSlugForPath } from "../../functions/lib/post-slug-contract";
import { projectPublishedPostRead } from "../../site/src/lib/published-post-shadow";
import type { PublishedPostContent } from "../../site/src/lib/published-post-shadow";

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
  if (!deps.readStory || response.status !== 404 || !["GET", "HEAD"].includes(request.method) || !slug) return response;
  let html: string;
  try {
    const content = projectPublishedPostRead(await deps.readStory(pathname), slug, deps.rendererSha, new Date());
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
