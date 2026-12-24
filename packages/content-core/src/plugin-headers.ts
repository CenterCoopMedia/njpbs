/**
 * Response headers for every file the plugin Worker serves (docs/cms/plugins.md). The content policy
 * is the guard against remote code: plugin scripts load and connect only to the plugin's own build.
 * The archive checks do not scan JavaScript for imports; this policy refuses them at run time.
 */

export type PluginFrameKind = "screen" | "embed" | "scripted-embed";

const SHARED = [
  "default-src 'none'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-src 'none'",
  "object-src 'none'",
];

/** The content policy for one kind of plugin frame. `adminOrigin` is the Boardwalk origin that frames screens. */
export function pluginContentPolicy(kind: PluginFrameKind, adminOrigin: string): string {
  const scripts = kind === "embed" ? [] : ["script-src 'self'", "worker-src 'self'"];
  // Boardwalk's frame sets the same sandbox; this one holds when the address is opened outside the frame. It gives
  // the document its own empty origin, so an embed on njpbs.org cannot reach that site's cookies or storage.
  const sandbox = kind === "embed" ? "sandbox" : "sandbox allow-scripts";
  const ancestors = kind === "screen" ? `frame-ancestors ${new URL(adminOrigin).origin}` : "frame-ancestors *";
  return [...SHARED, ...scripts, sandbox, ancestors].join("; ");
}

export function pluginResponseHeaders(kind: PluginFrameKind, adminOrigin: string): Record<string, string> {
  return {
    "content-security-policy": pluginContentPolicy(kind, adminOrigin),
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
  };
}
