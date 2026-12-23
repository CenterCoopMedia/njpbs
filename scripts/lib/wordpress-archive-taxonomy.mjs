// Map WordPress archive categories and tags onto Boardwalk category and tag labels.
// The result depends only on the story rows and the NJ PBS term counts, so the importer
// and the review file always agree.
//
// Public post filters compare categories and tags without case (posts-index-script.ts),
// so an archive term that differs from an NJ PBS term only in case lists with it. The
// key here also folds curly apostrophes, which the public filters do not. Each mapped
// label keeps the archive's own spelling. Rows that share a key with an NJ PBS term
// record that term in `njpbs`; whether such posts list together is a listing rule.

import { createRequire } from "node:module";

// Decode labels with the HTML parser the archive body converter uses, so every
// named and numeric entity reads the same in a label as in a story body.
const { parseFragment } = createRequire(new URL("../../functions/wordpress-archive-content.js", import.meta.url))(
  "parse5",
);
const textOf = (node) => (node.nodeName === "#text" ? node.value : (node.childNodes ?? []).map(textOf).join(""));
// Bylines (author) are mapped by the post importer. Post formats are WordPress layout
// flags (for example "Full Width"), not topics.
const DROPPED_TAXONOMIES = new Set(["author", "post_format"]);
// Keys, not slugs, so every spelling of the WordPress default category drops together.
const DROPPED_CATEGORY_KEYS = new Set(["uncategorized"]);
// Editors used this tag to keep a story off the WordPress home page. It says nothing to readers.
const DROPPED_TAG_KEYS = new Set(["no homepage"]);

/** The reader-facing label: decoded entities, no control characters, single spaces. */
export function termLabel(label) {
  return textOf(parseFragment(label))
    .replace(/\p{Cc}/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

/** Labels with the same key are one term. */
export function termKey(label) {
  return termLabel(label).replace(/[‘’]/gu, "'").toLocaleLowerCase("en-US");
}

// The most used spelling wins; equal counts choose the smaller text so reruns agree.
const byUse = ([labelA, countA], [labelB, countB]) =>
  countB - countA || (labelA < labelB ? -1 : labelA > labelB ? 1 : 0);

function njpbsSpellings(counts = {}) {
  const spellings = new Map();
  for (const [label] of Object.entries(counts).sort(byUse)) {
    const key = termKey(label);
    if (key && !spellings.has(key)) spellings.set(key, termLabel(label));
  }
  return spellings;
}

function mapKind(terms, njpbs, dropKeys = new Set()) {
  const groups = new Map();
  for (const term of terms.values()) {
    const key = termKey(term.label);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(term);
  }
  const rows = [];
  for (const [key, group] of groups) {
    const ranked = group.map((term) => [term.slug, term.posts]).sort(byUse);
    const lead = group.find((term) => term.slug === ranked[0][0]);
    const shared = njpbs.get(key);
    const boardwalk = termLabel(lead.label);
    for (const term of group) {
      const row = { slug: term.slug, label: term.label, posts: term.posts, boardwalk, action: "keep" };
      if (!key || dropKeys.has(key)) Object.assign(row, { boardwalk: null, action: "drop" });
      else if (term !== lead) Object.assign(row, { action: "merge", mergeTarget: lead.slug });
      if (shared) row.njpbs = shared;
      rows.push(row);
    }
  }
  return rows.sort((a, b) => b.posts - a.posts || (a.slug < b.slug ? -1 : 1));
}

/**
 * @param {Iterable<{kind: string, taxonomy: {taxonomy: string, slug: string, label: string}[]}>} rows
 * @param {{ njpbs?: { categories?: Record<string, number>, tags?: Record<string, number> } }} options
 */
export function mapArchiveTaxonomy(rows, { njpbs = {} } = {}) {
  // Maps, not objects: a taxonomy can be named like an inherited property ("constructor").
  const found = new Map([
    ["category", new Map()],
    ["post_tag", new Map()],
  ]);
  const dropped = new Map();
  for (const row of rows) {
    if (row.kind !== "story") continue;
    const seen = new Set();
    for (const { taxonomy, slug, label } of row.taxonomy) {
      const terms = found.get(taxonomy);
      if (!terms) {
        if (!DROPPED_TAXONOMIES.has(taxonomy)) dropped.set(taxonomy, (dropped.get(taxonomy) ?? 0) + 1);
        continue;
      }
      if (seen.has(`${taxonomy}\n${slug}`)) continue;
      seen.add(`${taxonomy}\n${slug}`);
      const term = terms.get(slug) ?? { slug, label, posts: 0 };
      term.posts++;
      terms.set(slug, term);
    }
  }
  const categories = mapKind(found.get("category"), njpbsSpellings(njpbs.categories), DROPPED_CATEGORY_KEYS);
  const tags = mapKind(found.get("post_tag"), njpbsSpellings(njpbs.tags), DROPPED_TAG_KEYS);
  const count = (list, test) => list.filter(test).length;
  const summary = Object.fromEntries(
    Object.entries({ categories, tags }).map(([kind, list]) => [
      kind,
      {
        source: list.length,
        boardwalk: new Set(list.filter((row) => row.boardwalk).map((row) => row.boardwalk)).size,
        merged: count(list, (row) => row.action === "merge"),
        dropped: count(list, (row) => row.action === "drop"),
        sharedWithNjpbs: count(list, (row) => row.njpbs),
      },
    ]),
  );
  return { categories, tags, summary: { ...summary, unknownTaxonomies: Object.fromEntries(dropped) } };
}

/** Returns a function that gives one story's Boardwalk categories and tags, in source order without repeats. */
export function storyTermMapper(map) {
  const lookup = {
    category: new Map(map.categories.map((row) => [row.slug, row.boardwalk])),
    post_tag: new Map(map.tags.map((row) => [row.slug, row.boardwalk])),
  };
  return (story) => {
    const result = { categories: [], tags: [] };
    for (const { taxonomy, slug } of story.taxonomy) {
      const target = taxonomy === "category" ? result.categories : taxonomy === "post_tag" ? result.tags : null;
      const label = target && lookup[taxonomy].get(slug);
      if (label && !target.includes(label)) target.push(label);
    }
    return result;
  };
}
