import { OLD_SPOTLIGHT_SITE } from "../../packages/content-core/src/spotlight-move";

/**
 * Stories that another newsroom published first. The text names the page there as the original, or
 * editors set that page as the main address in WordPress.
 */
const ORIGINAL_PAGES = new Map([
  [
    "14-06-12-medicare-taken-for-a-ride-by-ambulance-companies-in-new-jersey",
    "https://www.propublica.org/article/medicare-taken-for-a-ride-by-ambulance-companies-in-new-jersey",
  ],
  ["19-05-01-norcross", "https://www.propublica.org/article/george-norcross-democratic-donor-tax-breaks"],
  [
    "hoboken-other-cities-now-use-laws-that-took-down-mobster-against-big-oil",
    "https://grist.org/accountability/hoboken-rico-lawsuit-oil-companies/",
  ],
  [
    "segregated-why-these-nj-schools-are-so-diverse-while-many-are-segregated-afforda",
    "https://gothamist.com/news/why-these-nj-schools-are-so-diverse-while-many-are-segregated-affordable-housing-has-been-key",
  ],
  [
    "scholar-seeks-to-correct-record-16-years-after-tyler-clementi-death",
    "https://newjerseymonitor.com/2026/09/22/tyler-clementi-death-rutgers/",
  ],
  [
    "gun-owners-challenge-nj-law-on-knives-slingshots-and-more",
    "https://newjerseymonitor.com/2026/09/22/gun-owners-lawsuit-nj-weapons-ban/",
  ],
]);

/**
 * Some NJ Spotlight stories are in the archive two times. Both addresses stay, and the page of the
 * second one names the first as the main address, so that search engines show one story. A story
 * from another newsroom names the original page there. `mainAddress` gives the address when it is not
 * the address of the page itself.
 */
export async function withMainStory(
  request: Request,
  response: Response,
  mainAddress: (slug: string) => Promise<string | null>,
): Promise<Response> {
  const [, slug] = /^\/njspotlight\/([a-z0-9-]+)\/$/.exec(new URL(request.url).pathname) ?? [];
  const isHtml = response.headers.get("content-type")?.startsWith("text/html");
  if (!slug || response.status !== 200 || !response.body || !isHtml) return response;
  // The story does not wait for a good answer: without one, it keeps its own address as the main one.
  const main = ORIGINAL_PAGES.get(slug) ?? (await mainAddress(slug).catch(() => null));
  if (!main) return response;
  return new HTMLRewriter()
    .on('link[rel="canonical"]', {
      element(link) {
        link.setAttribute("href", new URL(main, link.getAttribute("href")!).href);
      },
    })
    .transform(response);
}

/** The main address of a story: its first copy, or its page on the old site until the section moves. */
export async function spotlightMainAddress(
  slug: string,
  moved: boolean,
  stories: {
    getSpotlightMainStory(slug: string): Promise<string | null>;
    getSpotlightOldPath(slug: string): Promise<string | null>;
  },
): Promise<string | null> {
  const old = moved ? null : await stories.getSpotlightOldPath(slug);
  if (old) return `${OLD_SPOTLIGHT_SITE}${old}`;
  const story = await stories.getSpotlightMainStory(slug);
  return story && `/njspotlight/${story}/`;
}
