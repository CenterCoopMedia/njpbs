import { isSpanishPostSlug } from "../../packages/content-core/src/post-slugs";
import { postSlugForPath } from "../../site/src/lib/public-content-routes";
import { renderInShell, siteShell } from "./public-shell";

const COPY = {
  en: {
    kicker: "News",
    title: "This story cannot be shown right now.",
    lead: "You can read our newest stories, or try this address again later.",
    link: "See the newest stories",
  },
  es: {
    kicker: "Noticias",
    title: "Esta noticia no se puede mostrar en este momento.",
    lead: "Puede leer nuestras noticias más recientes o volver a probar esta dirección más tarde.",
    link: "Ver las noticias más recientes (en inglés)",
  },
} as const;

/** Gives the 503 of one Post address the site's own page, in the language of that address. The status and
 * every header of the 503 stay, so no cache stores it and the release checks still read its reason. */
export async function storyUnavailableResponse(
  request: Request,
  response: Response,
  fetchAsset: (request: Request) => Promise<Response>,
): Promise<Response> {
  if (response.status !== 503 || !["GET", "HEAD"].includes(request.method)) return response;
  const url = new URL(request.url);
  const slug = postSlugForPath(url.pathname.replace(/\/?$/, "/"));
  if (!slug) return response;
  const language = isSpanishPostSlug(slug) ? "es" : "en";
  const { kicker, title, lead, link } = COPY[language];
  try {
    const shell = await siteShell(response, url.origin, fetchAsset);
    const html =
      shell &&
      (await renderInShell(shell, {
        title,
        description: lead,
        body: `<section class="page-hero" lang="${language}" aria-labelledby="story-unavailable-title"><div class="wrap page-hero__inner"><p class="page-hero__kicker">${kicker}</p><h1 id="story-unavailable-title">${title}</h1><p class="page-hero__lead">${lead}</p><div class="page-hero__cta"><a class="btn btn--primary" href="/posts/">${link}</a></div></div></section>`,
        index: false,
        address: `${url.origin}${url.pathname}`,
      }));
    if (!html) return response;
    const headers = new Headers(response.headers);
    headers.delete("content-length");
    headers.set("content-type", "text/html; charset=utf-8");
    headers.set("cache-control", "no-store");
    headers.set("x-robots-tag", "noindex, nofollow");
    await response.body?.cancel();
    return new Response(request.method === "HEAD" ? null : html, { status: 503, headers });
  } catch {
    return response;
  }
}
