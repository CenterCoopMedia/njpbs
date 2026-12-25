"use strict";

// The published NJ Spotlight stories, from the story database of the API Worker (spotlight-stories.js).
// The home shelf and the Data Hub read them here instead of on the old site.
//
// The site build loads this file without the packages of Functions.

const { spotlightMoved, spotlightPages } = require("./spotlight-move");

const spotlightArchiveEnabled = () => spotlightPages(process.env.CMS_DEPLOYMENT_ENVIRONMENT);
const storiesFromBoardwalk = () => spotlightMoved(process.env.CMS_DEPLOYMENT_ENVIRONMENT);
const API_ORIGIN =
  process.env.CMS_DEPLOYMENT_ENVIRONMENT === "development" ? "https://dev-api.example.org" : "https://api.example.org";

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
      ...pins.map((number) => ["pin", number]),
      ...hidden.map(({ id }) => ["hidden", id]),
    ],
    options,
  );
  return rows.flatMap(({ number, slug, title, publishedAt, labels }) => {
    const at = Date.parse(publishedAt);
    if (!(at <= clock())) return [];
    const has = (terms) => terms.filter(({ label }) => labels.includes(label)).map((term) => term.id);
    return [
      {
        source: "spotlight",
        id: String(number),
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
  return topics.map(({ number, slug, name }) => ({ id: number, slug, label: name }));
}

/** The newest stories for the home shelf. */
const readNewest = (options = {}) => read("newest", [], options);

module.exports = { API_ORIGIN, readNewest, readStories, readTerms, spotlightArchiveEnabled, storiesFromBoardwalk };
