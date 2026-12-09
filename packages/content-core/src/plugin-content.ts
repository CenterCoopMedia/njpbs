/**
 * The `content.list` message call for sealed plugin screens (docs/cms/plugins.md, "Message calls").
 * It reads only the public content API, the same files any reader can fetch from the public site,
 * and returns a fixed set of public fields. It never reads Firestore, drafts or staff data.
 */
import type { PluginManifest } from "./plugins.ts";

/** The public content API index and pages (site/src/lib/external-content-feed.ts writes them). */
export const PUBLIC_CONTENT_INDEX_PATH = "/api/v1/content.json";
export const PUBLIC_CONTENT_PAGE_PATH = (page: number) => `/api/v1/content/${page}.json`;
export const CONTENT_LIST_MAX = 20;
/** One call reads at most this many API pages, so a rare category cannot walk the whole archive. */
export const CONTENT_LIST_MAX_PAGES = 5;
export const CONTENT_READ_CALLS_PER_MINUTE = 30;

export interface PluginContentItem {
  id: string;
  type: "post" | "program";
  url: string;
  title: string;
  summary: string;
  publishedAt: string;
  modifiedAt: string;
  categories: string[];
  tags: string[];
}
export interface ContentListResult {
  items: PluginContentItem[];
}
export type PluginErrorCode = "forbidden" | "invalid" | "rate-limited" | "unavailable";
export type PluginReply<T> = { ok: true; result: T } | { ok: false; error: { code: PluginErrorCode; message: string } };
/**
 * Reads one public content API path as JSON. The bridge supplies it (sealed screens, build order step 7).
 * No reader or route exists yet, and this slice has no caller: the public site sends no CORS header to
 * Boardwalk's origin, and the coordinator ruled that the same-origin route through the CMS API Worker
 * ships with the bridge (#1180), not here.
 */
export type PublicContentReader = (path: string) => Promise<unknown>;

const refuse = (code: PluginErrorCode, message: string): PluginReply<never> => ({
  ok: false,
  error: { code, message },
});

/** Calls per plugin per minute, kept in the Boardwalk tab that hosts the screen. */
export function createContentReadBudget(now: () => number = Date.now) {
  const windows = new Map<string, { start: number; count: number }>();
  return {
    take(pluginId: string): boolean {
      const time = now();
      const current = windows.get(pluginId);
      if (!current || time - current.start >= 60_000) {
        windows.set(pluginId, { start: time, count: 1 });
        return true;
      }
      if (current.count >= CONTENT_READ_CALLS_PER_MINUTE) return false;
      current.count += 1;
      return true;
    },
  };
}
export type ContentReadBudget = ReturnType<typeof createContentReadBudget>;

interface ContentListParams {
  type?: "post" | "program";
  category?: string;
  limit: number;
}

function readParams(value: unknown): ContentListParams | string {
  const params = value ?? {};
  if (typeof params !== "object" || Array.isArray(params)) return "Send params as an object.";
  const { type, category, limit = 10, ...extra } = params as Record<string, unknown>;
  if (Object.keys(extra).length) return `Unknown param ${Object.keys(extra)[0]}.`;
  if (type !== undefined && type !== "post" && type !== "program") return "type must be post or program.";
  if (category !== undefined && (typeof category !== "string" || !category.trim() || category.length > 100)) {
    return "category must be a category name of 1 to 100 characters.";
  }
  if (!Number.isInteger(limit) || (limit as number) < 1 || (limit as number) > CONTENT_LIST_MAX) {
    return `limit must be a whole number from 1 to ${CONTENT_LIST_MAX}.`;
  }
  return { type, category: category as string | undefined, limit: limit as number };
}

const strings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

/** Copies only the public fields; anything else in the page, known or not, never reaches the plugin. */
function publicItem(value: unknown, now: number): PluginContentItem | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Record<string, unknown>;
  const text = ["id", "url", "title", "summary", "publishedAt", "modifiedAt"] as const;
  if (!text.every((key) => typeof item[key] === "string")) return null;
  if (item.type !== "post" && item.type !== "program") return null;
  if (!strings(item.categories) || !strings(item.tags)) return null;
  if (item.memberOnly === true) return null;
  const published = Date.parse(item.publishedAt as string);
  if (!Number.isFinite(published) || published > now) return null;
  return {
    id: item.id as string,
    type: item.type,
    url: item.url as string,
    title: item.title as string,
    summary: item.summary as string,
    publishedAt: item.publishedAt as string,
    modifiedAt: item.modifiedAt as string,
    categories: [...item.categories],
    tags: [...item.tags],
  };
}

/**
 * Answers `content.list` with `{ type?, category?, limit? }`: the newest published public items, newest first.
 * Without `content:read` in the active manifest the plugin gets `forbidden` and no data is read.
 */
export async function pluginContentList(input: {
  manifest: Pick<PluginManifest, "id" | "permissions">;
  params: unknown;
  read: PublicContentReader;
  budget: ContentReadBudget;
  now?: () => number;
}): Promise<PluginReply<ContentListResult>> {
  if (!input.manifest.permissions.includes("content:read"))
    return refuse("forbidden", "This plugin does not ask to read public content.");
  const params = readParams(input.params);
  if (typeof params === "string") return refuse("invalid", params);
  if (!input.budget.take(input.manifest.id))
    return refuse(
      "rate-limited",
      `Wait a minute: a plugin can read public content ${CONTENT_READ_CALLS_PER_MINUTE} times a minute.`,
    );
  const now = (input.now ?? Date.now)();
  const unavailable = refuse("unavailable", "Public content could not be read. Try again later.");
  const readItems = async (path: string, key: "pages" | "items") => {
    try {
      const list = ((await input.read(path)) as Record<string, unknown> | null)?.[key];
      return Array.isArray(list) ? list : null;
    } catch {
      return null;
    }
  };
  // The index lists the pages that exist; a site with nothing public has none.
  const pages = await readItems(PUBLIC_CONTENT_INDEX_PATH, "pages");
  if (!pages) return unavailable;
  const items: PluginContentItem[] = [];
  const seenIds = new Set<string>();
  for (let page = 1; page <= Math.min(pages.length, CONTENT_LIST_MAX_PAGES) && items.length < params.limit; page += 1) {
    const pageItems = await readItems(PUBLIC_CONTENT_PAGE_PATH(page), "items");
    if (!pageItems) return unavailable;
    for (const raw of pageItems) {
      const item = publicItem(raw, now);
      if (
        !item ||
        (params.type && item.type !== params.type) ||
        (params.category && !item.categories.includes(params.category))
      )
        continue;
      // A publish between page reads can move an item to the next page.
      if (seenIds.has(item.id)) continue;
      seenIds.add(item.id);
      items.push(item);
      if (items.length === params.limit) break;
    }
  }
  return { ok: true, result: { items } };
}
