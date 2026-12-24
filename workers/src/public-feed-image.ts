import { FEED_IMAGE_WIDTH, feedImageSource, isFeedImagePath } from "../../packages/content-core/src/feed-image";
import { SECURITY_HEADER_BASELINE } from "../../packages/content-core/src/public-security-headers";
import { edgeCopy } from "./edge-copy";
import { ingressRateRefusal } from "./public-release-rate-control";

export const FEED_IMAGE_CACHE = "public, max-age=86400";
const SHORT_CACHE = "public, max-age=60";
/** The largest file that the Images binding accepts. */
const INPUT_LIMIT_BYTES = 20_000_000;

/**
 * Serves /feeds/images/<category>/<asset>/<hash>.<type>.jpg: the public image as a JPEG of one fixed width (#1184).
 *
 * Each request first asks for the stored file, also when the edge holds the JPEG. So the JPEG goes when the image goes,
 * and an address without a stored file never starts a conversion. Cloudflare bills a conversion once a month for each
 * image and width. A reader never gets an empty picture: when the conversion fails, the answer leads to the stored file.
 */
export function createFeedImageReader({
  origin,
  cache,
  admit,
  readMedia,
  images,
  waitUntil,
}: {
  origin: string;
  cache: Pick<Cache, "match" | "put">;
  admit(request: Request): Promise<void>;
  readMedia(url: string, method: "GET" | "HEAD"): Promise<Response>;
  /** Absent when the Worker has no Images binding. */
  images: Pick<ImagesBinding, "input"> | undefined;
  waitUntil(task: Promise<unknown>): void;
}) {
  return async (request: Request): Promise<Response | null> => {
    const url = new URL(request.url);
    if (url.origin !== origin || !isFeedImagePath(url.pathname)) return null;
    const answer = (status: number, headers: Record<string, string>) =>
      new Response(null, { status, headers: { ...SECURITY_HEADER_BASELINE, ...headers } });
    if (!["GET", "HEAD"].includes(request.method))
      return answer(405, { Allow: "GET, HEAD", "Cache-Control": "no-store" });
    const source = url.search ? null : feedImageSource(url.pathname);
    const missing = () => answer(404, { "Cache-Control": SHORT_CACHE });
    if (!source) return missing();
    const head = (response: Response) => (request.method === "HEAD" ? new Response(null, response) : response);
    const stored = () => answer(302, { Location: source, "Cache-Control": SHORT_CACHE });
    try {
      const current = await readMedia(source, "HEAD");
      if ([404, 410].includes(current.status)) return missing();
      if (current.status !== 200) return stored();
    } catch {
      return stored();
    }
    const key = new Request(`${origin}${url.pathname}`);
    const cached = await cache.match(key).catch(() => undefined);
    if (cached) return head(edgeCopy(cached, FEED_IMAGE_CACHE));
    if (!images) return stored();
    try {
      await admit(request);
    } catch (error) {
      return ingressRateRefusal(error);
    }
    try {
      const file = await readMedia(source, "GET");
      if (file.status !== 200 || !file.body || Number(file.headers.get("content-length")) > INPUT_LIMIT_BYTES) {
        await file.body?.cancel();
        return stored();
      }
      const converted = await images
        .input(file.body)
        .transform({ width: FEED_IMAGE_WIDTH, fit: "scale-down", background: "#ffffff" })
        .output({ format: "image/jpeg", quality: 82 });
      // Read the whole picture first, so a conversion that stops in the middle also leads to the stored file.
      const bytes = await converted.response().arrayBuffer();
      if (converted.contentType() !== "image/jpeg" || !bytes.byteLength) return stored();
      const response = new Response(bytes, {
        headers: {
          ...SECURITY_HEADER_BASELINE,
          "Cache-Control": FEED_IMAGE_CACHE,
          "Content-Length": String(bytes.byteLength),
          "Content-Type": "image/jpeg",
        },
      });
      waitUntil(cache.put(key, response.clone()).catch(() => undefined));
      return head(response);
    } catch (error) {
      console.warn("Feed image conversion failed", { path: url.pathname, code: (error as { code?: number })?.code });
      return stored();
    }
  };
}
