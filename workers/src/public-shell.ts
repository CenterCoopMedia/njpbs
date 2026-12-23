export interface ShellPage {
  title: string;
  description: string;
  /** Trusted markup for the main element. */
  body: string;
  index: boolean;
  /** Path and origin of the page. */
  address: string;
}

/**
 * Put a page into the header, footer and assets of the deployed site. The shell is the site's
 * own 404 page. Null when the shell has no main element.
 */
export async function renderInShell(shell: Response, page: ShellPage): Promise<string | null> {
  let main = false;
  const content = (value: string) => ({
    element(element: Element) {
      element.setAttribute("content", value);
    },
  });
  const html = await new HTMLRewriter()
    .on("main#main", {
      element(element) {
        main = true;
        element.removeAttribute("data-pagefind-body");
        element.setInnerContent(page.body, { html: true });
      },
    })
    .on("title", {
      element(element) {
        element.setInnerContent(`${page.title} — NJ PBS`);
      },
    })
    .on(
      'meta[name="description"], meta[property="og:description"], meta[name="twitter:description"]',
      content(page.description),
    )
    .on('meta[property="og:title"], meta[name="twitter:title"]', content(page.title))
    .on('meta[name="robots"]', content(page.index ? "index, follow" : "noindex, nofollow"))
    .on('link[rel="canonical"]', {
      element(element) {
        element.setAttribute("href", page.address);
      },
    })
    .on('meta[property="og:url"]', content(page.address))
    .on('script[type="application/ld+json"]', {
      element(element) {
        element.remove();
      },
    })
    .transform(shell)
    .text();
  return main && new TextEncoder().encode(html).length <= 4 * 1024 * 1024 ? html : null;
}

/** The 404 page of the deployed site, from the response when it has it. */
export async function siteShell(
  response: Response,
  origin: string,
  fetchAsset: (request: Request) => Promise<Response>,
): Promise<Response | null> {
  const isHtml = (candidate: Response) => candidate.headers.get("content-type")?.startsWith("text/html");
  // A background miss has no HTML, so use the same public 404 shell that Assets would have served.
  const shell =
    response.status === 404 && isHtml(response) && response.body
      ? response.clone()
      : await fetchAsset(new Request(`${origin}/404/`));
  if ([200, 404].includes(shell.status) && isHtml(shell)) return shell;
  await shell.body?.cancel();
  return null;
}
