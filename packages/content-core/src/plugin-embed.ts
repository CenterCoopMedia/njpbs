/**
 * The public address of a plugin embed (docs/cms/plugins.md, "Framed embeds"):
 * /plugin-embeds/<plugin id>/<embed id>/<dataset id>/ and, below it, the files next to the embed's page.
 * The dataset is in the address, so Boardwalk can draw its approved data when the plugin cannot.
 */
import type { DatasetPublicProjection } from "./data-figure.ts";
import { validDatasetId } from "./dataset-id.ts";

export const PLUGIN_EMBED_PREFIX = "/plugin-embeds/";

/** What an embed's page may load. Scripts are not in the list. */
export const PLUGIN_EMBED_FILE_TYPES: ReadonlyMap<string, string> = new Map([
  ["css", "text/css; charset=utf-8"],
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
export const MAX_PLUGIN_EMBED_FILE_BYTES = 1024 * 1024;
/** One reply as JSON. A file grows by a third in base64, and a page grows with the values put into it. */
export const MAX_PLUGIN_EMBED_REPLY_BYTES = 1536 * 1024;

export interface PluginEmbedRequest {
  plugin: string;
  embed: string;
  datasetId: string;
  /** A file next to the embed's page, or null for the page. */
  file: string | null;
}
export type PluginEmbedReply =
  /** The dataset has no public approved release, or the plugin has no such file. */
  | { kind: "missing" }
  | { kind: "gone" }
  /** Approved public data without a plugin page: Boardwalk draws it. */
  | { kind: "figure"; projection: DatasetPublicProjection }
  | { kind: "page"; html: string }
  | { kind: "file"; base64: string };

/** The form of a plugin id and an embed id (plugins.ts). */
export function validPluginSlug(value: unknown): value is string {
  return typeof value === "string" && value.length <= 64 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
}

/** The content type of a file an embed may load, or undefined. */
export function pluginEmbedFileType(file: string): string | undefined {
  return PLUGIN_EMBED_FILE_TYPES.get(file.slice(file.lastIndexOf(".") + 1).toLowerCase());
}
/** Plain names below the page's own folder. No segment starts with a dot, so none leaves the folder. */
const validFile = (value: unknown) =>
  typeof value === "string" &&
  value.length <= 200 &&
  /^[A-Za-z0-9_-][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/.test(value) &&
  pluginEmbedFileType(value) !== undefined;

export function isPluginEmbedRequest(value: unknown): value is PluginEmbedRequest {
  if (!value || typeof value !== "object" || Object.keys(value).length !== 4) return false;
  const { plugin, embed, datasetId, file } = value as Record<string, unknown>;
  return (
    validPluginSlug(plugin) && validPluginSlug(embed) && validDatasetId(datasetId) && (file === null || validFile(file))
  );
}

/** The embed or file one address names, or null. An address has one spelling, so it has one cache key. */
export function parsePluginEmbedUrl(url: URL): PluginEmbedRequest | null {
  if (!url.pathname.startsWith(PLUGIN_EMBED_PREFIX) || url.search) return null;
  const [plugin, embed, datasetId, ...rest] = url.pathname.slice(PLUGIN_EMBED_PREFIX.length).split("/");
  if (!rest.length) return null;
  const request = { plugin, embed, datasetId, file: rest.join("/") || null };
  return isPluginEmbedRequest(request) ? request : null;
}

/** The address of an embed's page. */
export function pluginEmbedHref(plugin: string, embed: string, datasetId: string): string {
  return `${PLUGIN_EMBED_PREFIX}${plugin}/${embed}/${datasetId}/`;
}

/** The place in the build of a file next to the embed's page. */
export function pluginEmbedFilePath(entry: string, file: string): string {
  return entry.slice(0, entry.lastIndexOf("/") + 1) + file;
}

const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/** The New Jersey day of an approval, as YYYY-MM-DD. */
function approvedOn(approvedAt: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(approvedAt));
}

/**
 * Puts the approved values into an embed's page as escaped text (author guide, section 8). Returns null when a
 * token has no text or number in this release: intake checked the sample feed, not this one, and a reader must
 * never see a token.
 */
export function fillPluginEmbed(html: string, datasetKey: string, projection: DatasetPublicProjection): string | null {
  let complete = true;
  const filled = html.replace(/\{\{([a-z0-9-]+):([^}]+)\}\}/g, (_token, key: string, path: string) => {
    let value: unknown;
    if (key === datasetKey) {
      if (path === "$approvedOn") value = approvedOn(projection.approvedAt);
      else if (path === "$revision") value = projection.revision;
      else {
        value = projection.release;
        for (const part of path.split("."))
          value =
            value && typeof value === "object" && Object.hasOwn(value, part)
              ? (value as Record<string, unknown>)[part]
              : undefined;
      }
    }
    if (typeof value !== "string" && typeof value !== "number") {
      complete = false;
      return "";
    }
    return String(value).replace(/[&<>"']/g, (char) => ENTITIES[char]);
  });
  return complete ? filled : null;
}
