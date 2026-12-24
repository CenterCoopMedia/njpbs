/**
 * Serves /plugin-embeds/<plugin id>/<embed id>/<dataset id>/ and the files next to that page (docs/cms/plugins.md,
 * "Framed embeds"). It works as the dataset downloads do: the edge cache answers first, a miss spends admission, and
 * only then does the CMS API read. Every response has the embed policy, whose `sandbox` keeps plugin files away from
 * the cookies and storage of this site, also when someone opens the address outside a frame.
 */
import { renderDatasetChart } from "../../packages/content-core/src/data-figure-render";
import type { DatasetPublicProjection } from "../../packages/content-core/src/data-figure";
import {
  parsePluginEmbedUrl,
  PLUGIN_EMBED_PREFIX,
  pluginEmbedFileType,
  type PluginEmbedReply,
  type PluginEmbedRequest,
} from "../../packages/content-core/src/plugin-embed";
import { pluginResponseHeaders } from "../../packages/content-core/src/plugin-headers";
import { escapeHtml } from "../../packages/content-core/src/safe-href";
import { base64Bytes } from "./base64";
import { edgeCopy } from "./edge-copy";
import { ingressRateRefusal } from "./public-release-rate-control";
import { withUnavailableReason } from "./public-unavailable-reason";

/** Turning the plugin off, a new approval and a rollback show within a minute at the edge and one in the browser. */
export const PLUGIN_EMBED_CACHE = "public, max-age=60";

const STYLE = `html{color-scheme:light}body{margin:0;padding:12px;background:#fff;color:#1c1c1c;font:16px/1.4 system-ui,sans-serif}
h1{margin:0;font-size:1rem}p{margin:0}summary{width:fit-content;min-height:24px;margin-top:8px;cursor:pointer;font-weight:700}
summary:focus-visible,.cms-data-figure__table-scroll:focus-visible{outline:3px solid #0b5cad;outline-offset:2px}
.cms-data-figure__table-scroll{overflow-x:auto}table{border-collapse:collapse}caption{padding:8px 0;font-weight:700;text-align:left}
th,td{padding:4px 12px 4px 0;text-align:left;vertical-align:top}.cms-data-figure__scroll-cue{display:none}
.cms-data-figure__unit,.cms-data-figure__value-axis,.cms-data-figure__axis-labels{font-size:.875rem;font-weight:700}
.cms-data-figure__plot{display:grid;grid-template-columns:fit-content(6rem) minmax(0,1fr);gap:8px;margin-top:8px}
.cms-data-figure__plot svg{display:block;width:100%;height:clamp(5rem,calc(100vh - 11.5rem),24rem);overflow:visible}
.cms-data-figure__value-axis{display:grid;grid-template-rows:7.5% 78.75% 13.75%;text-align:right}
.cms-data-figure__value-axis>span{align-self:start;grid-row:2;transform:translateY(-50%)}
.cms-data-figure__value-axis>span+span,.cms-data-figure__value-axis--baseline>span{grid-row:3}
.cms-data-figure__value-axis--single{grid-template-rows:46.875% 53.125%}
.cms-data-figure__axis-labels{display:flex;justify-content:space-between;grid-column:2;padding-inline:5.6% 2.4%}
.cms-data-figure__numbers dl{display:flex;flex-wrap:wrap;gap:8px 32px;margin:12px 0 4px}
.cms-data-figure__numbers dd{margin:0;font-size:1.5rem;font-weight:700}
.cms-data-figure__axis{fill:none;stroke:#595959;stroke-width:2;vector-effect:non-scaling-stroke}
.cms-data-figure__series{fill:none;stroke:#0b5cad;stroke-width:4;stroke-linecap:round;stroke-linejoin:round;vector-effect:non-scaling-stroke}
.cms-data-figure__point{fill:none;stroke:#1c1c1c;stroke-width:8;stroke-linecap:round;vector-effect:non-scaling-stroke}
.cms-data-figure__sr-only,.cms-data-figure__chart-text{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}`;

const page = (title: string, body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body>${body}</body></html>`;

/** The approved data as Boardwalk draws it, with no file of the plugin. */
export function pluginEmbedFigure(projection: DatasetPublicProjection): string {
  const { label } = projection.release;
  return page(label, `<h1>${escapeHtml(label)}</h1>${renderDatasetChart(projection)}`);
}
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
