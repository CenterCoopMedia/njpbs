import { withUnavailableReason } from "./public-unavailable-reason";
import { SECURITY_HEADER_BASELINE } from "../../packages/content-core/src/public-security-headers";
import { oldStoryPath } from "../../packages/content-core/src/spotlight-archive-paths";

/**
 * An address of the old NJ Spotlight site that finds no page here leads to the same story under
 * /njspotlight/. Development only until management approves the move (#1395).
 */
export async function oldStoryResponse(
  request: Request,
  response: Response,
  storyAt: (path: string) => Promise<string | null>,
): Promise<Response | null> {
  const { pathname, search } = new URL(request.url);
  const path = oldStoryPath(pathname);
  if (!path || response.status !== 404 || !["GET", "HEAD"].includes(request.method)) return null;
  const headers = new Headers({ ...SECURITY_HEADER_BASELINE, "cache-control": "public, max-age=0, must-revalidate" });
  try {
    const slug = await storyAt(path);
    if (!slug) return null;
    headers.set("location", `/njspotlight/${slug}/${search}`);
    return new Response(null, { status: 301, headers });
  } catch {
    // The story may exist, so a "not found" answer would be wrong.
    headers.set("cache-control", "no-store");
    headers.set("retry-after", "30");
    headers.set("content-type", "text/plain; charset=utf-8");
    const text = request.method === "HEAD" ? null : "This story cannot be shown right now. Please try again later.";
    return withUnavailableReason(new Response(text, { status: 503, headers }), "spotlight-archive-unavailable");
  }
}
