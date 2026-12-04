import type { APIRoute } from "astro";
import { createExternalRssCatalog } from "../../lib/external-rss-catalog";
import { loadExternalContent } from "../../lib/load-external-content";

export const prerender = true;

export const GET: APIRoute = async ({ site }) => {
  if (!site) throw new Error("The public site URL is not configured");
  return new Response(JSON.stringify(createExternalRssCatalog(await loadExternalContent(site))) + "\n", {
    headers: { "content-type": "application/json; charset=utf-8" },
  });
};
