/**
 * Serves /plugin-embeds/<plugin id>/<embed id>/<dataset id>/ and the files next to that page (docs/cms/plugins.md,
 * "Framed embeds"). It works as the dataset downloads do: the edge cache answers first, a miss spends admission, and
 * only then does the CMS API read. Every response has the embed policy, whose `sandbox` keeps plugin files away from
 * the cookies and storage of this site, also when someone opens the address outside a frame.
 */
import {
  parsePluginEmbedUrl,
  PLUGIN_EMBED_PREFIX,
  pluginEmbedFileType,
  type PluginEmbedReply,
  type PluginEmbedRequest,
} from "../../packages/content-core/src/plugin-embed";
import { pluginResponseHeaders } from "../../packages/content-core/src/plugin-headers";
import { base64Bytes } from "./base64";
import { edgeCopy } from "./edge-copy";
import { page, pluginEmbedFigure } from "./plugin-embed-figure";
import { ingressRateRefusal } from "./public-release-rate-control";
import { withUnavailableReason } from "./public-unavailable-reason";

/** Turning the plugin off, a new approval and a rollback show within a minute at the edge and one in the browser. */
export const PLUGIN_EMBED_CACHE = "public, max-age=60";

const UNAVAILABLE = page("Figure unavailable", "<p>This figure is unavailable.</p>");

export function createPluginEmbedReader({
  origin,
  cache,
  admit,
  read,
  waitUntil,
}: {
  origin: string;
  cache: Pick<Cache, "match" | "put">;
  admit(request: Request): Promise<void>;
  read(request: PluginEmbedRequest): Promise<PluginEmbedReply>;
  waitUntil(task: Promise<unknown>): void;
}) {
  return async (request: Request): Promise<Response | null> => {
    const url = new URL(request.url);
    if (url.origin !== origin || !url.pathname.startsWith(PLUGIN_EMBED_PREFIX)) return null;
    const base = {
      ...pluginResponseHeaders("embed", origin),
      "strict-transport-security": "max-age=31536000",
      // A sandboxed page has no origin, so its fonts load only with this header.
      "access-control-allow-origin": "*",
      "x-robots-tag": "noindex",
    };
    const send = (body: BodyInit | null, status: number, type: string, cacheControl: string) =>
      new Response(body, { status, headers: { ...base, "content-type": type, "cache-control": cacheControl } });
    const html = (body: string, status: number, cacheControl: string) =>
      send(body, status, "text/html; charset=utf-8", cacheControl);
    const head = (response: Response) => (request.method === "HEAD" ? new Response(null, response) : response);
    if (!["GET", "HEAD"].includes(request.method)) {
      const refused = html(UNAVAILABLE, 405, "no-store");
      refused.headers.set("allow", "GET, HEAD");
      return refused;
    }
    const wanted = parsePluginEmbedUrl(url);
    if (!wanted) return head(html(UNAVAILABLE, 404, PLUGIN_EMBED_CACHE));
    const key = new Request(`${origin}/__plugin-embed/v1${url.pathname}`);
    const cached = await cache.match(key).catch(() => undefined);
    if (cached) return head(edgeCopy(cached, PLUGIN_EMBED_CACHE));
    try {
      await admit(request);
    } catch (error) {
      const refusal = ingressRateRefusal(error);
      const response = html(UNAVAILABLE, refusal.status, "no-store");
      const retry = refusal.headers.get("retry-after");
      if (retry) response.headers.set("retry-after", retry);
      return head(response);
    }
    let response: Response;
    try {
      const reply = await read(wanted);
      if (reply.kind === "page") response = html(reply.html, 200, PLUGIN_EMBED_CACHE);
      else if (reply.kind === "figure") response = html(pluginEmbedFigure(reply.projection), 200, PLUGIN_EMBED_CACHE);
      else if (reply.kind === "file")
        response = send(base64Bytes(reply.base64), 200, pluginEmbedFileType(wanted.file!)!, PLUGIN_EMBED_CACHE);
      else response = html(UNAVAILABLE, reply.kind === "gone" ? 410 : 404, PLUGIN_EMBED_CACHE);
    } catch {
      return head(withUnavailableReason(html(UNAVAILABLE, 503, "no-store"), "plugin-embed-failed"));
    }
    waitUntil(cache.put(key, response.clone()).catch(() => undefined));
    return head(response);
  };
}
