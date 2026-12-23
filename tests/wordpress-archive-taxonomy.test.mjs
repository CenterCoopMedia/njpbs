import { test } from "node:test";
import assert from "node:assert/strict";
import { mapArchiveTaxonomy, storyTermMapper, termLabel } from "../scripts/lib/wordpress-archive-taxonomy.mjs";

// Term shapes come from the December 9, 2026 NJ Spotlight News export (#1398).
const story = (...taxonomy) => ({ kind: "story", taxonomy: taxonomy.map(([kind, slug, label]) => ({ taxonomy: kind, slug, label })) });
const stories = [
  story(["category", "energy-environment", "Energy &amp; Environment"], ["post_tag", "nj-governors-race", "NJ governor&#039;s race"],
    ["post_tag", "las-vegas", "Las Vegas"], ["author", "cap-jmooney", "jmooney"], ["post_format", "post-format-aside", "Full Width"]),
  story(["category", "uncategorized", "Uncategorized"], ["post_tag", "nj-governors-race", "NJ governor&#039;s race"],
    ["post_tag", "las-vegas%c2%85", "Las Vegas\u0085"], ["post_tag", "newark", "Newark"]),
  story(["category", "energy-environment", "Energy &amp; Environment"], ["post_tag", "nj-governors-race-2", "NJ Governor’s Race"],
    ["post_tag", "newark", "Newark"], ["post_tag", "newark", "Newark"]),
  { kind: "attachment", taxonomy: [{ taxonomy: "post_tag", slug: "ignored", label: "Ignored" }] },
];

test("labels decode entities and drop control characters", () => {
  assert.equal(termLabel("Law &amp; Public Safety"), "Law & Public Safety");
  assert.equal(termLabel("Colleen O&#8217;Dea"), "Colleen O’Dea");
  assert.equal(termLabel("Las Vegas\u0085 "), "Las Vegas");
  assert.equal(termLabel("Governor&rsquo;s race &ndash; 2025"), "Governor’s race – 2025");
  assert.equal(termLabel("Atlantic  City"), "Atlantic City");
});

test("maps categories and tags, merges duplicate spellings and flags NJ PBS terms", () => {
  const map = mapArchiveTaxonomy(stories, { njpbs: { categories: { "energy & environment": 3 }, tags: { newark: 2, Newark: 1 } } });
  assert.deepEqual(map.categories, [
    { slug: "energy-environment", label: "Energy &amp; Environment", posts: 2, boardwalk: "Energy & Environment", action: "keep",
      njpbs: "energy & environment" },
    { slug: "uncategorized", label: "Uncategorized", posts: 1, boardwalk: null, action: "drop" },
  ]);
  const tags = Object.fromEntries(map.tags.map(row => [row.slug, row]));
  assert.equal(tags["newark"].posts, 2);
  assert.equal(tags["newark"].boardwalk, "Newark");
  assert.equal(tags["newark"].njpbs, "newark");
  assert.deepEqual([tags["nj-governors-race-2"].action, tags["nj-governors-race-2"].mergeTarget, tags["nj-governors-race-2"].boardwalk],
    ["merge", "nj-governors-race", "NJ governor's race"]);
  assert.deepEqual([tags["las-vegas%c2%85"].action, tags["las-vegas%c2%85"].boardwalk], ["merge", "Las Vegas"]);
  assert.equal(tags["ignored"], undefined);
  assert.deepEqual(map.summary, {
    categories: { source: 2, boardwalk: 1, merged: 0, dropped: 1, sharedWithNjpbs: 1 },
    tags: { source: 5, boardwalk: 3, merged: 2, dropped: 0, sharedWithNjpbs: 1 },
    unknownTaxonomies: {},
  });
});

test("gives each story its mapped terms in source order without repeats", () => {
  const terms = storyTermMapper(mapArchiveTaxonomy(stories));
  assert.deepEqual(terms(stories[2]), { categories: ["Energy & Environment"], tags: ["NJ governor's race", "Newark"] });
  assert.deepEqual(terms(stories[1]), { categories: [], tags: ["NJ governor's race", "Las Vegas", "Newark"] });
});

test("drops every spelling of the default category, whichever one leads", () => {
  const map = mapArchiveTaxonomy([
    story(["category", "uncategorized-2", "uncategorized"]),
    story(["category", "uncategorized-2", "uncategorized"], ["category", "uncategorized", "Uncategorized"]),
  ]);
  assert.deepEqual(map.categories.map(row => [row.slug, row.boardwalk, row.action]),
    [["uncategorized-2", null, "drop"], ["uncategorized", null, "drop"]]);
  assert.deepEqual(storyTermMapper(map)(story(["category", "uncategorized", "Uncategorized"])), { categories: [], tags: [] });
});

test("reports taxonomies the mapping does not know", () => {
  const map = mapArchiveTaxonomy([story(["district", "d-1", "District 1"], ["district", "d-2", "District 2"],
    ["constructor", "c-1", "Inherited name"])]);
  assert.deepEqual(map.summary.unknownTaxonomies, { district: 2, constructor: 1 });
});

test("drops the tag that kept a story off the WordPress home page", () => {
  const item = story(["post_tag", "no-homepage", "No Homepage"], ["post_tag", "newark", "Newark"]);
  assert.deepEqual(storyTermMapper(mapArchiveTaxonomy([item]))(item), { categories: [], tags: ["Newark"] });
});
