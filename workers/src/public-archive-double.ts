/**
 * Some NJ Spotlight stories are in the archive two times. Both addresses stay, and the page of the
 * second one names the first as the main address, so that search engines show one story.
 */
export async function withMainStory(
  request: Request,
  response: Response,
  mainStory: (slug: string) => Promise<string | null>,
): Promise<Response> {
  const [, slug] = /^\/njspotlight\/([a-z0-9-]+)\/$/.exec(new URL(request.url).pathname) ?? [];
  const isHtml = response.headers.get("content-type")?.startsWith("text/html");
  if (!slug || response.status !== 200 || !response.body || !isHtml) return response;
  // The story does not wait for a good answer: without one, it keeps its own address as the main one.
  const main = await mainStory(slug).catch(() => null);
  if (!main) return response;
  return new HTMLRewriter()
    .on('link[rel="canonical"]', {
      element(link) {
        link.setAttribute("href", new URL(`/njspotlight/${main}/`, link.getAttribute("href")!).href);
      },
    })
    .transform(response);
}
