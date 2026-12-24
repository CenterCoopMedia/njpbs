"use strict";
const { spotlightRouteFor, isSpanishPostSlug } = require("./post-slug-contract");
const { SECTION_BLOCK_CATALOG } = require("./editor-section-contract");
const { collectPublishedMediaUsage } = require("./media-usage");
const { readNoBuildPostCapability } = require("./no-build-post-ownership");

// A release reads the Posts changed since the last release and one example of
// each kind of Post. The examples come from this many of the newest Posts.
const EXAMPLE_POSTS = 500;
const READS_TOGETHER = 300;

const milliseconds = (value) => (typeof value?.toMillis === "function" ? value.toMillis() : 0);

/** Every block type that a Post shows. A hidden block, or one in a hidden row, is not rendered. */
function blockTypes(value, found = new Set()) {
  if (Array.isArray(value)) {
    const hidden = new Set(value.filter((item) => item?.type === "row" && item.visible === false).map(({ id }) => id));
    for (const item of value) if (item?.visible !== false && !hidden.has(item?.layout?.rowId)) blockTypes(item, found);
  } else if (value && typeof value === "object") {
    if (SECTION_BLOCK_CATALOG.post.includes(value.type)) found.add(value.type);
    Object.values(value).forEach((item) => blockTypes(item, found));
  }
  return found;
}

const POST_KINDS = {
  Spanish: ({ slug }) => isSpanishPostSlug(slug),
  "live blog": ({ liveBlog }) => liveBlog !== undefined,
  "NJ Spotlight News": (metadata, contract) => spotlightRouteFor(contract, metadata),
  "custom link": ({ contentLinkMode }) => contentLinkMode === "custom",
};

// The active release froze its Posts when it was reserved. A Post whose owner
// was written after that was never part of a release check.
async function activeReleaseTime(firestore) {
  const generation = (await firestore.doc("system/publicDeployment").get()).data()?.activeGeneration;
  if (!generation) return 0;
  const batches = await firestore
    .collection("system/publicDeployment/buildBatches")
    .where("generation", "==", generation)
    .limit(1)
    .get();
  return milliseconds(batches.docs[0]?.data().reservedAt);
}

async function photoHosts(firestore, assetIds) {
  const hosts = new Map();
  for (let start = 0; start < assetIds.length; start += READS_TOGETHER) {
    const refs = assetIds.slice(start, start + READS_TOGETHER).map((id) => firestore.doc(`media_assets/${id}`));
    for (const row of await firestore.getAll(...refs, { fieldMask: ["url"] })) {
      const url = row.data()?.url;
      if (URL.canParse(url)) hosts.set(row.id, new URL(url).host);
    }
  }
  return hosts;
}

/** The Posts that a release reads. `reasons` holds why each one was chosen. */
async function selectReleasePosts({ firestore, owners }) {
  const reasons = new Map();
  const choose = (postId, reason) => reasons.set(postId, [...(reasons.get(postId) ?? []), reason]);
  const since = await activeReleaseTime(firestore);
  for (const { state, updateTime } of owners)
    if (milliseconds(updateTime) >= since) choose(state.postId, "changed since the last release");
  const changed = reasons.size;

  const visible = new Set(owners.filter(({ state }) => state.visible).map(({ state }) => state.postId));
  const contract = await readNoBuildPostCapability({ firestore, transaction: undefined });
  const newest = (
    await firestore
      .collection("cmsPosts")
      .orderBy("published.publishedAt", "desc")
      .limit(EXAMPLE_POSTS)
      .select("published")
      .get()
  ).docs
    .filter((row) => visible.has(row.id))
    .map((row) => ({ postId: row.id, published: row.data().published }));
  const media = new Map(
    newest.map(({ postId, published }) => {
      try {
        return [postId, collectPublishedMediaUsage({ collection: "cmsPosts", snapshot: published }).assetIds];
      } catch {
        choose(postId, "unreadable photo list");
        return [postId, []];
      }
    }),
  );
  const hosts = await photoHosts(firestore, [...new Set([...media.values()].flat())]);

  const found = new Set();
  for (const { postId, published } of newest) {
    const { metadata = {}, blocks } = published;
    const kinds = [
      ...[...blockTypes(blocks)].map((type) => `block ${type}`),
      ...Object.keys(POST_KINDS).filter((kind) => POST_KINDS[kind](metadata, contract)),
      ...new Set(
        media
          .get(postId)
          .filter((id) => hosts.has(id))
          .map((id) => `photo host ${hosts.get(id)}`),
      ),
    ];
    for (const kind of kinds) {
      if (found.has(kind)) continue;
      found.add(kind);
      choose(postId, `newest with ${kind}`);
    }
  }
  const known = [...SECTION_BLOCK_CATALOG.post.map((type) => `block ${type}`), ...Object.keys(POST_KINDS)];
  return {
    reasons,
    summary: {
      changed,
      examples: reasons.size - changed,
      examplesFrom: `the newest ${EXAMPLE_POSTS} Posts`,
      notChecked: known.filter((kind) => !found.has(kind)),
    },
  };
}

module.exports = { selectReleasePosts };
