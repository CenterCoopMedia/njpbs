import type { APIRoute } from "astro";
import { loadExternalContent } from "../../lib/load-external-content";
import { renderExternalContentRss } from "../../lib/external-content-feed";

export const prerender = true;

export const GET: APIRoute = async ({ site }) => {
  if (!site) throw new Error("The public site URL is not configured");
  const manifest = await loadExternalContent(site);
  return new Response(renderExternalContentRss(manifest), {
    headers: { "content-type": "application/rss+xml; charset=utf-8" },
  });
};
