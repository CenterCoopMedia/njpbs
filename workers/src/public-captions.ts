import { SECURITY_HEADER_BASELINE } from "../../packages/content-core/src/public-security-headers";
import { captionsSource } from "../../packages/content-core/src/video-block";
import { withUnavailableReason } from "./public-unavailable-reason";

/** A withdrawn file is gone from every reader within a minute. */
export const CAPTIONS_CACHE = "public, max-age=60";

/**
 * Serves /captions/<media host>/<asset>/<hash>.vtt: the approved captions of a public library video, on the site's own address.
 * A player loads a caption file of another site only when that site allows it, and the media host does not.
 *
 * Each request asks the media host, whose edge keeps the file until its withdrawal purges it. So the file here goes
 * when the stored file goes, and this Worker keeps no copy of its own.
 */
export async function captionsResponse(
  request: Request,
  environment: string,
  readMedia: (url: string, method: "GET" | "HEAD") => Promise<Response>,
): Promise<Response | null> {
  const url = new URL(request.url);
  const source = captionsSource(url.pathname, environment);
  if (!source) return null;
  const answer = (status: number, headers: Record<string, string>, body: BodyInit | null = null) =>
    new Response(body, { status, headers: { ...SECURITY_HEADER_BASELINE, "X-Robots-Tag": "noindex", ...headers } });
  if (request.method !== "GET" && request.method !== "HEAD")
    return answer(405, { Allow: "GET, HEAD", "Cache-Control": "no-store" });
  const unavailable = () =>
    withUnavailableReason(answer(503, { "Cache-Control": "no-store", "Retry-After": "5" }), "captions-read-failed");
  try {
    const file = await readMedia(source, request.method);
    if (file.status === 200)
      return answer(200, { "Content-Type": "text/vtt; charset=utf-8", "Cache-Control": CAPTIONS_CACHE }, file.body);
    await file.body?.cancel();
    return [404, 410].includes(file.status) ? answer(404, { "Cache-Control": CAPTIONS_CACHE }) : unavailable();
  } catch {
    return unavailable();
  }
}
