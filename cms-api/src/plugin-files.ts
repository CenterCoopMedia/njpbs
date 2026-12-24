/**
 * Serves the files of a plugin's active build to Boardwalk's sealed screen frame (docs/cms/plugins.md,
 * "Sealed staff screens"). Staff sign in to this origin with bearer tokens, never a cookie, and every
 * response carries the `sandbox` policy, so a plugin file has an opaque origin even when someone opens
 * it outside the frame. A separate registered domain must hold these files before outside partners
 * build plugins.
 */
import { pluginResponseHeaders } from "../../packages/content-core/src/plugin-headers";

export const PLUGIN_FILE_PREFIX = "/plugin-files/";
export const PLUGIN_FILE_FUNCTION = "cmsPluginFile";

const CONTENT_TYPES: ReadonlyMap<string, string> = new Map([
  ["html", "text/html; charset=utf-8"],
  ["css", "text/css; charset=utf-8"],
  ["js", "text/javascript; charset=utf-8"],
  ["mjs", "text/javascript; charset=utf-8"],
  ["json", "application/json; charset=utf-8"],
  ["svg", "image/svg+xml"],
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["gif", "image/gif"],
  ["webp", "image/webp"],
  ["avif", "image/avif"],
  ["woff", "font/woff"],
  ["woff2", "font/woff2"],
]);

/** The plugin, archive digest and file that one address names, or null. */
export function parsePluginFilePath(pathname: string): { plugin: string; digest: string; path: string } | null {
  const match = /^\/plugin-files\/([a-z0-9][a-z0-9-]{0,63})\/([a-f0-9]{64})\/(.{1,1000})$/.exec(pathname);
  if (!match) return null;
  try {
    return { plugin: match[1], digest: match[2], path: decodeURIComponent(match[3]) };
  } catch {
    return null;
  }
}

/**
 * Puts Boardwalk's doctype and nonce ahead of the page, so the first `boardwalk-nonce` element is always
 * Boardwalk's. The page itself is not read: the parser ignores a second doctype, opens the head for the
 * nonce and keeps the attributes of a later `<html>` tag.
 */
export function withNonce(html: string, nonce: string): string {
  return `<!doctype html><meta name="boardwalk-nonce" content="${nonce}">${html}`;
}

/** Seals every response under the prefix, refusals included. The Worker calls it at its one exit. */
export function sealPluginResponse(response: Response, adminOrigin: string): Response {
  const headers = new Headers(response.headers);
  headers.delete("set-cookie");
  for (const [name, value] of Object.entries(pluginResponseHeaders("screen", adminOrigin))) headers.set(name, value);
  return new Response(response.body, { status: response.status, headers });
}

/** The file or a refusal. The caller seals it. */
export async function servePluginFile(
  request: Request,
  options: { functionsOrigin: string; edgeSecret: string; fetchOrigin: typeof fetch },
): Promise<Response> {
  const refuse = (status: number, text: string, extra: Record<string, string> = {}) =>
    new Response(text, {
      status,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...extra },
    });
  if (request.method !== "GET") return refuse(405, "Method not allowed", { allow: "GET" });
  const url = new URL(request.url);
  const file = parsePluginFilePath(url.pathname);
  if (!file) return refuse(404, "This plugin file is not available.");
  const type =
    CONTENT_TYPES.get(/\.([a-z0-9]+)$/i.exec(file.path)?.[1].toLowerCase() ?? "") ?? "application/octet-stream";
  const html = type.startsWith("text/html");
  const nonce = url.searchParams.get("nonce") ?? "";
  // A screen without a nonce can never connect, so it is not served as a page.
  if (html && !/^[A-Za-z0-9_-]{22,64}$/.test(nonce)) return refuse(404, "This plugin file is not available.");
  // Workers' fetch refuses to run as a method of another object ("Illegal invocation").
  const { fetchOrigin } = options;
  let upstream: Response;
  let page: string | null = null;
  try {
    upstream = await fetchOrigin(`${options.functionsOrigin}/${PLUGIN_FILE_FUNCTION}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-njpbs-cms-edge": options.edgeSecret },
      body: JSON.stringify(file),
      redirect: "manual",
      signal: AbortSignal.timeout(20_000),
    });
    if (html && upstream.status === 200) page = withNonce(await upstream.text(), nonce);
  } catch {
    return refuse(503, "This plugin file could not be loaded. Try again.");
  }
  if (upstream.status !== 200) {
    await upstream.body?.cancel();
    return upstream.status === 404
      ? refuse(404, "This plugin file is not available.")
      : refuse(503, "This plugin file could not be loaded. Try again.");
  }
  return new Response(page ?? upstream.body, {
    headers: {
      "content-type": type,
      // The digest in the address names these exact bytes. A page also carries its one-time nonce.
      "cache-control": html ? "no-store" : "private, max-age=31536000, immutable",
      // A sealed frame has no origin, so its fonts and module scripts load only with this header.
      "access-control-allow-origin": "*",
    },
  });
}
