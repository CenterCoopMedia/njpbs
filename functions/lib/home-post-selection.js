"use strict";

// The Posts that the Home page can show. The number of public Posts only grows, so this read has
// a fixed size: it takes the Posts that were published last, plus each Post that Home names. An
// older Post is left out; it never refuses the page (#2067).

const { editorialSortInstant } = require("./editorial-dates");
const { HOME_HERO_LIMIT, parseHomeHero } = require("./home-hero");
const { homeSelectedPostIds } = require("./home-source-catalog");
const { isSpanishPostSlug, postSlugForPath } = require("./post-slug-contract");
const { readForPublicRevision } = require("./public-revision-cache");
const { publiclyVisible } = require("./public-video-references");

// The renderer accepts at most 200 Post cards in one Home read.
const HOME_POST_LIMIT = 200;
// Withdrawn Posts and other record types share the window. It moves on, at most four times, only
// while it does not hold enough public Posts for Home.
const HOME_CANDIDATE_LIMIT = 1000;
const HOME_CANDIDATE_PAGES = 5;
// An automatic shelf shows at most 24 station Posts. The hero drops a card without a usable link,
// so its rule keeps more Posts than it shows.
const STATION_SHELF_RESERVE = 24;
const HERO_RULE_RESERVE = 3 * HOME_HERO_LIMIT;
const FIELDS = [
  "deleted",
  "publiclyVisible",
  "status",
  "publishAt",
  "published.publishedAt",
  ...[
    "type",
    "slug",
    "previousSlugs",
    "date",
    "editorialDateSource",
    "firstPublishedAt",
    "categories",
    "tags",
    "showInHomeHero",
    "spotlightNews",
    "spotlightArchive",
    "seo.noindex",
  ].map((field) => `published.metadata.${field}`),
];

const postRow = (row) => {
  const document = row.data();
  const metadata = document.published?.metadata;
  return metadata?.type === "post" ? [{ id: row.id, document, sort: editorialSortInstant(metadata) ?? 0 }] : [];
};
const newestFirst = (a, b) => b.sort - a.sort || a.id.localeCompare(b.id);

/** An archive story has no place on Home (home-source-catalog.ts, home-hero-items.ts). */
const usable = ({ document }) => publiclyVisible(document) && document.published.metadata.spotlightArchive !== true;
/** A Post that the automatic station shelf can show. */
function onStationShelf({ document }) {
  const { seo, slug, spotlightNews } = document.published.metadata;
  return spotlightNews !== true && seo?.noindex !== true && !isSpanishPostSlug(slug);
}

/** The order uses the automatic index on one field, so no composite index has to be ready before a
 * release. */
async function readHomePostCandidates({ firestore, transaction, page }) {
  const posts = firestore.collection("cmsPosts");
  const newest = await readForPublicRevision(transaction, "home-post-candidates", async () => {
    const query = posts
      .orderBy("published.publishedAt", "desc")
      .limit(HOME_CANDIDATE_LIMIT)
      .select(...FIELDS);
    const rows = [];
    let after = null;
    for (let count = 0; count < HOME_CANDIDATE_PAGES; count += 1) {
      const { docs } = await transaction.get(after ? query.startAfter(after) : query);
      rows.push(...docs.flatMap(postRow));
      const shown = rows.filter(usable);
      if (
        docs.length < HOME_CANDIDATE_LIMIT ||
        (shown.length >= HOME_POST_LIMIT && shown.filter(onStationShelf).length >= STATION_SHELF_RESERVE)
      )
        break;
      after = docs.at(-1);
    }
    return rows;
  });
  const known = new Set(newest.map((row) => row.id));
  const named = homeSelectedPostIds(page ?? {}).filter((id) => !known.has(id));
  const older = named.length
    ? await transaction.getAll(...named.map((id) => posts.doc(id)), { fieldMask: FIELDS })
    : [];
  return [...newest, ...older.filter((row) => row.exists).flatMap(postRow)].sort(newestFirst);
}

/** Which candidates get one of the cards: the Posts that Home names, the Posts that its hero rule
 * can show, enough station Posts for the automatic shelf, then the newest Posts. */
function selectHomePosts({ page, rows, limit = HOME_POST_LIMIT }) {
  const hero = parseHomeHero(page?.homeHero);
  const ids = new Set(homeSelectedPostIds(page ?? {}));
  const slugs = new Set(
    (hero?.mode === "manual" ? (hero.items ?? []) : []).flatMap(({ href }) => {
      try {
        return postSlugForPath(new URL(href, "https://njpbs.org").pathname) ?? [];
      } catch {
        return [];
      }
    }),
  );
  const labels = hero?.values ?? [hero?.value];
  const matchesHero = ({ document: { published } }) => {
    if (!["category", "tag"].includes(hero?.mode) || hero.source !== "cms_posts") return false;
    const { categories, tags, showInHomeHero } = published.metadata;
    const values = hero.mode === "category" ? categories : tags;
    return (
      (hero.mode === "tag" && showInHomeHero === true) ||
      (Array.isArray(values) && labels.some((label) => values.includes(label)))
    );
  };
  const metadata = (row) => row.document.published.metadata;
  const shown = rows.filter(usable);
  const chosen = new Map();
  const add = (list) => {
    for (const row of list) if (chosen.size < limit) chosen.set(row.id, row);
  };
  add(shown.filter((row) => ids.has(row.id)));
  add(
    shown.filter((row) => [metadata(row).slug, ...(metadata(row).previousSlugs ?? [])].some((slug) => slugs.has(slug))),
  );
  add(shown.filter(matchesHero).slice(0, HERO_RULE_RESERVE));
  add(shown.filter(onStationShelf).slice(0, STATION_SHELF_RESERVE));
  add(shown);
  return [...chosen.values()];
}

module.exports = { HOME_CANDIDATE_LIMIT, HOME_POST_LIMIT, readHomePostCandidates, selectHomePosts };
