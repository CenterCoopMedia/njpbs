// Pure field comparison and sampling helpers for verifying imported Boardwalk archive
// Posts against their WordPress interchange source (#1399, #1402).

import { createRequire } from "node:module";
import { isDeepStrictEqual } from "node:util";
import { termLabel } from "./wordpress-archive-taxonomy.mjs";
import { convertStory, preferredSlug, storyCredits } from "./wordpress-archive-posts.mjs";

const require = createRequire(import.meta.url);
const { parseFragment } = createRequire(new URL("../../functions/wordpress-archive-content.js", import.meta.url))(
  "parse5",
);
const { isMintablePostSlug, postSlugCandidate } = require("../../functions/lib/post-slug-contract.js");
const { visibleLayoutBlocks } = require("../../functions/lib/content-layout.js");

const SKIPPED_HTML_TAGS = new Set([
  "script",
  "style",
  "noscript",
  "template",
  "svg",
  "math",
  "form",
  "object",
  "embed",
]);

function normalizeText(value) {
  return String(value ?? "")
    .replace(/\p{Cc}/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

function isHiddenNode(node) {
  const attrs = node.attrs ?? [];
  if (attrs.some((item) => item.name === "hidden")) return true;
  const style = attrs.find((item) => item.name === "style")?.value;
  if (!style) return false;
  const stripped = style.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, "");
  return /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse))\s*(?:!\s*important\s*)?(?=;|$)/i.test(
    stripped,
  );
}

/** Extract normalized plain text from raw WordPress story HTML. */
export function sourceHtmlPlainText(html) {
  const parts = [];
  const walk = (node) => {
    if (!node) return;
    if (node.nodeName === "#text") {
      parts.push(node.value);
      return;
    }
    if (typeof node.tagName === "string") {
      if (SKIPPED_HTML_TAGS.has(node.tagName) || isHiddenNode(node)) return;
      if (node.tagName === "br") {
        parts.push(" ");
        return;
      }
    }
    for (const child of node.childNodes ?? []) walk(child);
    if (
      typeof node.tagName === "string" &&
      ["p", "div", "li", "blockquote", "h1", "h2", "h3", "h4", "h5", "h6", "tr", "td", "th", "figcaption"].includes(
        node.tagName,
      )
    ) {
      parts.push(" ");
    }
  };
  walk(parseFragment(String(html ?? "")));
  return normalizeText(parts.join(""));
}

function richTextPlain(node, parts) {
  if (!node || typeof node !== "object") return;
  if (node.type === "text" && typeof node.text === "string") {
    parts.push(node.text);
    return;
  }
  if (node.type === "hardBreak") {
    parts.push(" ");
    return;
  }
  if (Array.isArray(node.content)) {
    for (const child of node.content) richTextPlain(child, parts);
    if (["paragraph", "heading", "listItem", "blockquote"].includes(node.type)) parts.push(" ");
  }
}

/** Extract normalized plain text from visible Boardwalk Post blocks in render order. */
export function blocksPlainText(blocks) {
  if (!Array.isArray(blocks)) return "";
  const ordered = blocks
    .filter((block) => block && typeof block === "object")
    .sort((left, right) => (left.order ?? 0) - (right.order ?? 0));
  const parts = [];
  for (const block of visibleLayoutBlocks(ordered)) {
    if (!block.data) continue;
    if (block.type === "prose") {
      richTextPlain(block.data.content, parts);
    } else if (block.type === "image") {
      if (block.data.alt) parts.push(block.data.alt);
      if (block.data.caption) parts.push(block.data.caption);
    } else if (block.type === "data_table" || block.type === "table") {
      if (block.data.title) parts.push(block.data.title);
      if (block.data.csv) parts.push(block.data.csv);
    } else if (block.type === "image_gallery") {
      for (const { alt, caption } of block.data.images) parts.push(alt ?? "", " ", caption ?? "", " ");
    } else if (block.type === "embed") {
      if (block.data.url) parts.push(block.data.url);
    } else if (block.type === "link_card") {
      parts.push(block.data.title, " ", block.data.summary ?? "");
    } else if (block.type === "promotion_playlist") {
      for (const { title, summary } of block.data.cards) parts.push(title, " ", summary ?? "", " ");
    } else if (block.type === "html") {
      parts.push(block.data.html);
    }
    parts.push(" ");
  }
  return normalizeText(parts.join(""));
}

/** Mulberry32 deterministic PRNG for reproducible random sampling. */
function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Pick `count` distinct sorted indices from `0..total-1` using `seed`. */
export function sampleIndices(total, count, seed) {
  const n = Math.max(0, Math.min(total, count));
  if (n === 0) return [];
  const pool = Array.from({ length: total }, (_, index) => index);
  const rand = mulberry32(seed);
  for (let index = 0; index < n; index++) {
    const pick = index + Math.floor(rand() * (total - index));
    [pool[index], pool[pick]] = [pool[pick], pool[index]];
  }
  return pool.slice(0, n).sort((a, b) => a - b);
}

/** Confirm a Post slug matches the preferred WordPress slug or a valid collision suffix. */
export function checkImportedSlug(story, postSlug, recordSlug) {
  if (typeof postSlug !== "string" || postSlug !== recordSlug || !isMintablePostSlug(postSlug)) {
    return { ok: false, slugChanged: postSlug !== story.slug };
  }
  const root = preferredSlug(story);
  if (postSlug === root) {
    return { ok: true, slugChanged: postSlug !== story.slug };
  }
  const suffix = /-([1-9]\d*)$/.exec(postSlug);
  const attempt = suffix ? Number(suffix[1]) : 0;
  const validCollision = Number.isSafeInteger(attempt) && attempt >= 2 && postSlugCandidate(root, attempt) === postSlug;
  return { ok: validCollision, slugChanged: true };
}

/**
 * Check corpus-wide invariants required on every imported Post (#1399, #1402):
 * revision alignment, stored original permalink, Spotlight label, and mapped taxonomy.
 */
export function checkCorpusPost(story, post, record, terms) {
  const reasons = [];
  if (!post) reasons.push("missing-post");
  if (!record) reasons.push("missing-import-record");
  if (!post || !record) return { ok: false, reasons, taxonomyOk: false, permalinkOk: false };

  if (record.sourceRevision?.sha256 !== story.revision.sha256) {
    reasons.push("source-revision-mismatch");
  }
  const permalinkOk = typeof record.permalink === "string" && record.permalink === story.permalink;
  if (!permalinkOk) reasons.push("permalink-mismatch");

  const expectedTerms = terms(story);
  const categoriesOk = isDeepStrictEqual(post.categories ?? [], expectedTerms.categories);
  const tagsOk = isDeepStrictEqual(post.tags ?? [], expectedTerms.tags);
  if (!categoriesOk) reasons.push("categories-mismatch");
  if (!tagsOk) reasons.push("tags-mismatch");

  if (post.spotlightNews !== true) reasons.push("missing-spotlight-label");

  return {
    ok: reasons.length === 0,
    reasons,
    taxonomyOk: categoriesOk && tagsOk,
    permalinkOk,
  };
}

/**
 * Compare all required fields of a sampled imported Post against its interchange source:
 * title, slug, publication date, bylines, categories, tags, permalink, and body text.
 */
export function compareSampledPost(story, post, record, context) {
  const mismatches = [];
  if (!post || !record) {
    return {
      ok: false,
      mismatches: [!post ? "missing-post" : null, !record ? "missing-import-record" : null].filter(Boolean),
      slugChanged: false,
      sourceTextComparison: "unavailable",
      conversionStatus: record?.conversion?.status ?? null,
      conversionIssues: [],
    };
  }

  const { terms, names } = context;
  if (post.title !== termLabel(story.title)) mismatches.push("title");

  const slugCheck = checkImportedSlug(story, post.slug, record.slug);
  if (!slugCheck.ok) mismatches.push("slug");

  const recordDateOk = record.postDateUtc === story.postDateUtc && record.postDate === story.postDate;
  const shownDate = post.published?.metadata?.date ?? post.date;
  const instant = post.archivePublishedAt ?? post.published?.metadata?.archivePublishedAt;
  const instantOk = instant === undefined ? post.spotlightArchive !== true : instant === story.postDateUtc;
  if (!recordDateOk || !instantOk || shownDate !== (story.postDate ?? "").slice(0, 10))
    mismatches.push("publication-date");

  const expectedCredits = storyCredits(story, names);
  if (!expectedCredits || !expectedCredits.ok) {
    mismatches.push("byline-source-unresolved");
  } else if (!isDeepStrictEqual(post.credits ?? [], expectedCredits.credits)) {
    mismatches.push("bylines");
  }

  const expectedTerms = terms(story);
  if (!isDeepStrictEqual(post.categories ?? [], expectedTerms.categories)) mismatches.push("categories");
  if (!isDeepStrictEqual(post.tags ?? [], expectedTerms.tags)) mismatches.push("tags");

  if (record.permalink !== story.permalink) mismatches.push("permalink");

  const expectedConversion = convertStory(story, context);
  const storedBodyText = blocksPlainText(post.blocks);
  const expectedBodyText = blocksPlainText(expectedConversion.blocks);
  if (storedBodyText !== expectedBodyText) mismatches.push("body");

  const sourceBodyText = sourceHtmlPlainText(story.html);
  const conversionIssues = Object.keys(record.conversion?.issues ?? {}).sort();
  let sourceTextComparison;
  if (storedBodyText === sourceBodyText) {
    sourceTextComparison = "exact";
  } else if (record.conversion?.status !== "complete" || conversionIssues.length > 0) {
    sourceTextComparison = "known-conversion-gap";
  } else {
    sourceTextComparison = "normalized-diff";
  }

  return {
    ok: mismatches.length === 0,
    mismatches,
    slugChanged: slugCheck.slugChanged,
    sourceTextComparison,
    conversionStatus: record.conversion?.status ?? null,
    conversionIssues,
  };
}
