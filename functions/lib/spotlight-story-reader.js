"use strict";

// The published NJ Spotlight stories, from the story database of the API Worker (spotlight-stories.js).
// The home shelf and the Data Hub read them here instead of on the old site.
//
// Development only until the move is approved (#1395). The site build loads this file without the packages of Functions.

const { createHash } = require("node:crypto");

const API_ORIGIN = "https://dev-api.example.org";

/** The Data Hub names a story with the number that WordPress gave it. A newer story gets a number from its ID. */
const numberFor = (text) => Number.parseInt(createHash("sha256").update(text).digest("hex").slice(0, 12), 16) + 1;
const ARCHIVE_ID = "wp-njspotlight-news-";
const storyNumber = (id) => (id.startsWith(ARCHIVE_ID) ? Number(id.slice(ARCHIVE_ID.length)) : numberFor(id));

async function read(path, params, { fetchImpl = fetch, signal = undefined }) {
  const url = new URL(`/spotlight/${path}`, API_ORIGIN);
  for (const [name, value] of params) url.searchParams.append(name, value);
  const timeout = AbortSignal.timeout(15_000);
  const response = await fetchImpl(url, {
    redirect: "error",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: { Accept: "application/json" },
  });
  if (!response.ok) throw new Error(`The NJ Spotlight story database answered ${response.status}`);
  return response.json();
}

/** The stories of a Data Hub mapping, or the pinned stories, in the shape of a reporting story. */
async function readStories({ mapping = undefined, pins = [], clock }, options) {
  const { tags = [], categories = [] } = mapping?.spotlight ?? {};
  const hidden = (mapping?.hidden ?? []).filter(({ source }) => source === "spotlight");
  const rows = await read(
    "stories",
    [
      ...[...new Set([...tags, ...categories].map(({ label }) => label))].map((label) => ["topic", label]),
      ...pins.map(({ id }) => ["id", ARCHIVE_ID + id]),
      // The number of a newer story does not give its ID, but the pin also has the address.
      ...pins.flatMap(({ canonicalHref }) => {
        const slug = /^https:\/\/njpbs\.org\/njspotlight\/([^/]+)\/$/.exec(canonicalHref ?? "")?.[1];
        return slug ? [["slug", slug]] : [];
      }),
      ...hidden.map(({ id }) => ["hidden", ARCHIVE_ID + id]),
    ],
    options,
  );
  return rows.flatMap(({ id, slug, title, publishedAt, labels }) => {
    const at = Date.parse(publishedAt);
    if (!(at <= clock())) return [];
    const has = (terms) => terms.filter(({ label }) => labels.includes(label)).map((term) => term.id);
    return [
      {
        source: "spotlight",
        id: String(storyNumber(id)),
        href: `https://njpbs.org/njspotlight/${slug}/`,
        title: title.trim(),
        publishedAt: new Date(at).toISOString(),
        tags: has(tags),
        categories: has(categories),
      },
    ];
  });
}

/** A section and a tag with the same name are one topic, so both searches find the same topics. */
async function readTerms(search, options) {
  const topics = await read("topics", [["search", search]], options);
  return topics.map(({ slug, name }) => ({ id: numberFor(slug), slug, label: name }));
}

/** The newest stories for the home shelf. */
const readNewest = (options = {}) => read("newest", [], options);

module.exports = { API_ORIGIN, readNewest, readStories, readTerms };
