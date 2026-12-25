import { archiveTopicSlug } from "./archive-topics.ts";
import { PODCAST_SHOWS, PODCASTS_PATH } from "./spotlight-podcasts.ts";

/** The sections of the old NJ Spotlight site whose topic page here has the same address name. */
const SECTIONS = new Set(
  `affordable-care-act after-sandy around-nj booker-beat budget budget-basics business business-report capital-perk
  education elections elections-2013 elections-2014 elections-2015 elections-2016 elections-2017 elections-2018
  elections-2019 explainer from-our-partners full-episodes governors-race-2017 gsx healthcare housing immigration
  in-your-neighborhood katz-on-christie map-of-the-week maps media more-issues nj-decides-2020 nj-decides-2021
  nj-decides-2022 nj-decides-2023 nj-decides-2024 nj-decides-2025 nj-decides-2026 number-of-the-day opinion people
  personal-finance planning podcasts politics polling primary-2019 profiles religion roundtables sandy social-issues
  sponsored-content sports the-booker-beat the-list transportation under-the-dome water webinars winter-2014
  winter-2016 winter-2017 winter-2018 winter-2019 women`.split(/\s+/),
);

/** The other sections, with the address name of their topic page. */
const RENAMED_SECTIONS = new Map([
  ["arts-entertainment", "arts-and-entertainment"],
  ["coronavirus-in-new-jersey", "coronavirus-in-nj"],
  ["energy-environment", "energy-and-environment"],
  ["espanol", "en-espanol"],
  ["hazardnj", "hazard-nj"],
  ["law-public-safety", "law-and-public-safety"],
  ["podcast", "podcasts"],
  ["science-technology", "science-and-technology"],
  ["weather-category", "weather"],
]);

/** The standing pages and other lists of the old site, with the page here that serves their readers. */
export const OLD_PAGES: ReadonlyMap<string, string> = new Map([
  ["about/about-press-releases", "/about/"],
  ["about/business-and-advertising", "/sponsorship/"],
  ["about/contact", "/contact/"],
  ["about/editorial", "/staff/"],
  ["about/editorial-submissions", "/op-eds/"],
  ["about/privacy-policy", "/privacy/"],
  ["about/team", "/staff/"],
  ["about/where-to-watch", "/schedule/"],
  ["american-cities-rebuilding-2020", "/njspotlight/american-cities-rebuilding-2020/"],
  [
    "american-cities-rebuilding-2020/american-cities-rebuilding-2020-schedule",
    "/njspotlight/american-cities-rebuilding-2020-schedule/",
  ],
  [
    "american-cities-rebuilding-2022-virtual-conversations-revitalizing-american-cities",
    "/njspotlight/american-cities-rebuilding-2022-virtual-conversations/",
  ],
  ["community-conversations-share-your-story-or-comment", "/contact/"],
  ["employment", "/about/"],
  ["frequently-asked-questions", "/faq/"],
  ["member-benefits", "/support/"],
  ["most-read", "/njspotlight/"],
  ["podcast", PODCASTS_PATH],
  ["podcasts", PODCASTS_PATH],
  ...PODCAST_SHOWS.flatMap(({ slug, oldPaths }) =>
    oldPaths.map((path): [string, string] => [path, `${PODCASTS_PATH}${slug}/`]),
  ),
  ["search-results", "/search/spotlight-archive/"],
  ["special", "/search/spotlight-archive/"],
  ["special-report", "/search/spotlight-archive/"],
  ["video", "/watch/"],
  ["weather", "/njspotlight/"],
]);

/**
 * The page that takes the readers when the page above does not exist on this site. Staff can remove
 * a page, and a new one is on development first.
 */
export const oldPageStandIn = (page: string): string =>
  page.startsWith("/njspotlight/") ? "/search/spotlight-archive/" : "/contact/";

/** The addresses of the lists for one year, for one of its months and for one day. */
const OLD_DATE = /^(20\d\d)(?:\/(?:0[1-9]|1[0-2])(?:\/(?:0[1-9]|[12]\d|3[01]))?)?$/;

/** The page here for a standing page, a list of dates, a search or a past front page of the old site. */
function pageOf(names: string): string | undefined {
  const [, year] = OLD_DATE.exec(names) ?? [];
  if (year) return `/search/spotlight-archive/?year=${year}`;
  // The words keep the encoding that they have in the path.
  const [, words] = /^search\/([^/]+)$/.exec(names) ?? [];
  if (words) return `/search/spotlight-archive/?q=${words.replaceAll("&", "%26")}`;
  // The old site kept its front page of each day.
  if (/^homepage\/[\w-]+$/.test(names)) return "/njspotlight/";
  // Each podcast had two addresses with the same name.
  return OLD_PAGES.get(names.replace(/^podcast_series\//, "podcasts/"));
}

/** /politics/, /politics/elections/, /category/politics/, /tag/water/ or /author/name/, also with /page/2/. */
const OLD_LIST_PATH = /^\/(?:(tag|author|category)\/)?((?:[^/]+\/)*?[^/]+)(?:\/page\/\d+)?\/?$/;

const sectionTopic = (name: string) => (SECTIONS.has(name) ? name : RENAMED_SECTIONS.get(name));

/**
 * What an address of the old site showed: the topic of a section, a tag, an author, or another
 * page. The pages of a list hold other stories here, so each page number leads to the first page.
 */
export function oldListPath(
  path: string,
): { topic: string } | { tag: string } | { author: string } | { page: string } | null {
  const [, kind, names] = OLD_LIST_PATH.exec(path) ?? [];
  if (!names || path.length > 512) return null;
  // The old site was the author of stories without the name of a person. The section page is their list here.
  if (kind === "author" && /^nj-?spotlight$/.test(names)) return { page: "/njspotlight/" };
  if (kind === "author") return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(names) ? { author: names } : null;
  if (kind === "tag") {
    try {
      const tag = names.includes("/") ? "" : archiveTopicSlug(decodeURIComponent(names));
      return tag ? { tag } : null;
    } catch {
      return null;
    }
  }
  const page = kind ? undefined : pageOf(names);
  if (page) return { page };
  // The candidate profiles of 2019, by district or by party.
  const district = /^district\/(\d{1,2})(?:-senate)?$/.exec(names);
  if (district && !kind) return { topic: `legislative-district-${district[1]}` };
  if (!kind && /^(?:political-party\/[a-z]+|nj-decides\/nj-decides-in-the-seat)$/.test(names))
    return { topic: "in-the-seat" };
  // Every part must be a section, so /about/education/ stays an unknown address.
  const topics = names.split("/").map(sectionTopic);
  const topic = topics.at(-1);
  return topic && !topics.includes(undefined) ? { topic } : null;
}
