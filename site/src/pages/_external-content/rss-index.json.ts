import type { APIRoute } from "astro";
import { createRssIndex } from "../../../../packages/content-core/src/rss-feed-packet";
import { createExternalRssCatalog } from "../../lib/external-rss-catalog";
import { loadExternalContent } from "../../lib/load-external-content";

export const prerender = true;

export const GET: APIRoute = async ({ site }) => {
  if (!site) throw new Error("The public site URL is not configured");
  const index = createRssIndex(createExternalRssCatalog(await loadExternalContent(site)));
  return new Response(JSON.stringify(index) + "\n", {
    headers: { "content-type": "application/json; charset=utf-8" },
  });
};
