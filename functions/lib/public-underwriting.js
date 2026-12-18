"use strict";
const { safeHref } = require("./safe-href");

// Mirror of packages/content-core/src/public-underwriting.ts. Firebase deploys
// functions/ alone; the settings parity suite runs both validators.
const MAX_UNDERWRITING_ITEMS = 50;
// Saving refuses a settings document that uses more than 100 media assets
// (media-usage.js), so the bookings say so first.
const MAX_UNDERWRITING_CREATIVE_ASSETS = 100;
const MAX_UNDERWRITING_EXCLUDED_TAGS = 20;
const MAX_UNDERWRITING_IN_ARTICLE_PARAGRAPH = 20;
const MAX_UNDERWRITING_LABEL_BYTES = 40;
const MAX_UNDERWRITING_CREDIT_BYTES = 160;
const UNDERWRITING_SPOTS = ["banner", "rail", "in-article"];
const UNDERWRITING_SITES = ["njpbs", "spotlight"];
const UNDERWRITING_CREATIVE_SIZES = Object.freeze({
  billboard: Object.freeze({ width: 970, height: 250 }),
  mobile: Object.freeze({ width: 320, height: 100 }),
  rectangle: Object.freeze({ width: 300, height: 250 }),
});
const UNDERWRITING_SPOT_CREATIVES = Object.freeze({
  banner: ["billboard"],
  rail: ["rectangle"],
  "in-article": ["rectangle"],
});

const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const only = (value, keys) => Object.keys(value).every((key) => keys.includes(key));
const bytes = (value) => Buffer.byteLength(value, "utf8");
// eslint-disable-next-line no-control-regex -- Staff text must reject ASCII control characters.
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;
const plainText = (value, max) =>
  typeof value === "string" &&
  value.length > 0 &&
  value === value.trim() &&
  bytes(value) <= max &&
  !CONTROL_CHARACTERS.test(value);
const instant = (value) =>
  typeof value === "string" &&
  value.length <= 64 &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;
const subset = (value, allowed) =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.every((item) => allowed.includes(item)) &&
  new Set(value).size === value.length;
const assetId = (value) =>
  typeof value === "string" && value.length > 0 && bytes(value) <= 128 && /^[A-Za-z0-9_-]+$/.test(value);
const tagKey = (tag) => tag.trim().toLowerCase();

function httpsHref(value) {
  if (typeof value !== "string" || bytes(value) > 2_048 || safeHref(value) !== value) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

function underwritingOverlap(items) {
  for (let a = 0; a < items.length; a += 1) {
    for (let b = a + 1; b < items.length; b += 1) {
      const first = items[a];
      const second = items[b];
      if (first.paused || second.paused) continue;
      if (
        Date.parse(first.startsAt) >= Date.parse(second.endsAt) ||
        Date.parse(second.startsAt) >= Date.parse(first.endsAt)
      )
        continue;
      const spot = first.spots.find((value) => second.spots.includes(value));
      const site = first.sites.find((value) => second.sites.includes(value));
      if (spot && site)
        return `${first.advertiser} and ${second.advertiser} overlap in the ${spot} spot on ${site === "njpbs" ? "NJ PBS" : "NJ Spotlight News"}.`;
    }
  }
  return null;
}

function validateUnderwritingItems(value) {
  if (!Array.isArray(value) || value.length > MAX_UNDERWRITING_ITEMS)
    return `Use at most ${MAX_UNDERWRITING_ITEMS} underwriting bookings.`;
  const ids = new Set();
  for (const item of value) {
    if (
      !object(item) ||
      !only(item, [
        "id",
        "advertiser",
        "href",
        "spots",
        "sites",
        "startsAt",
        "endsAt",
        "paused",
        "excludedTags",
        "creatives",
        "label",
        "credit",
        "inArticleSize",
        "inArticleAfterParagraph",
      ]) ||
      typeof item.id !== "string" ||
      !/^[a-z0-9][a-z0-9-]{0,39}$/.test(item.id) ||
      ids.has(item.id)
    )
      return "Each booking needs a unique valid id.";
    ids.add(item.id);
    if (!plainText(item.advertiser, 120)) return "Give each booking an advertiser name of at most 120 bytes.";
    if (!httpsHref(item.href)) return `${item.advertiser}: the link must be an https web address.`;
    if (!subset(item.spots, UNDERWRITING_SPOTS)) return `${item.advertiser}: choose at least one spot.`;
    if (!subset(item.sites, UNDERWRITING_SITES))
      return `${item.advertiser}: choose NJ PBS, NJ Spotlight News, or both.`;
    if (!instant(item.startsAt) || !instant(item.endsAt) || Date.parse(item.startsAt) >= Date.parse(item.endsAt))
      return `${item.advertiser}: the end must come after the start.`;
    if (typeof item.paused !== "boolean") return "Booking paused must be a boolean.";
    if (
      !Array.isArray(item.excludedTags) ||
      item.excludedTags.length > MAX_UNDERWRITING_EXCLUDED_TAGS ||
      !item.excludedTags.every((tag) => plainText(tag, 80)) ||
      new Set(item.excludedTags.map(tagKey)).size !== item.excludedTags.length
    )
      return `${item.advertiser}: use at most ${MAX_UNDERWRITING_EXCLUDED_TAGS} different story tags.`;
    if (!object(item.creatives) || !only(item.creatives, Object.keys(UNDERWRITING_CREATIVE_SIZES)))
      return `${item.advertiser}: the creatives are invalid.`;
    for (const creative of Object.values(item.creatives)) {
      if (
        !object(creative) ||
        !only(creative, ["assetId", "alt"]) ||
        !assetId(creative.assetId) ||
        !plainText(creative.alt, 250)
      ) {
        return `${item.advertiser}: every image needs alt text of at most 250 bytes.`;
      }
    }
    if (item.label !== undefined && !plainText(item.label, MAX_UNDERWRITING_LABEL_BYTES))
      return `${item.advertiser}: use a label of at most ${MAX_UNDERWRITING_LABEL_BYTES} bytes, or leave it empty.`;
    if (item.credit !== undefined && !plainText(item.credit, MAX_UNDERWRITING_CREDIT_BYTES))
      return `${item.advertiser}: use a credit line of at most ${MAX_UNDERWRITING_CREDIT_BYTES} bytes, or leave it empty.`;
    if (item.inArticleSize !== undefined && !Object.keys(UNDERWRITING_CREATIVE_SIZES).includes(item.inArticleSize))
      return `${item.advertiser}: choose an in-article image size.`;
    if (
      item.inArticleAfterParagraph !== undefined &&
      !(
        Number.isSafeInteger(item.inArticleAfterParagraph) &&
        item.inArticleAfterParagraph >= 1 &&
        item.inArticleAfterParagraph <= MAX_UNDERWRITING_IN_ARTICLE_PARAGRAPH
      )
    )
      return `${item.advertiser}: place the in-article spot after paragraph 1 to ${MAX_UNDERWRITING_IN_ARTICLE_PARAGRAPH}.`;
    for (const spot of item.spots) {
      const required = spot === "in-article" ? [item.inArticleSize ?? "rectangle"] : UNDERWRITING_SPOT_CREATIVES[spot];
      const missing = required.find((size) => !object(item.creatives[size]));
      if (missing) {
        const { width, height } = UNDERWRITING_CREATIVE_SIZES[missing];
        const spotName = spot === "in-article" ? "in-article spot" : spot;
        return `${item.advertiser}: add the ${width}x${height} image for the ${spotName}.`;
      }
    }
  }
  if (underwritingCreativeAssetIds(value).length > MAX_UNDERWRITING_CREATIVE_ASSETS) {
    return `Use at most ${MAX_UNDERWRITING_CREATIVE_ASSETS} different underwriting images.`;
  }
  return underwritingOverlap(value);
}

function underwritingCreativeAssetIds(items) {
  return [...new Set(items.flatMap((item) => Object.values(item.creatives).map((creative) => creative.assetId)))];
}

/** Creative assets: size key per asset id, so publication can check pixel sizes. */
function underwritingCreativeSizes(items) {
  const sizes = new Map();
  for (const item of items) {
    for (const [size, creative] of Object.entries(item.creatives)) {
      if (!sizes.has(creative.assetId)) sizes.set(creative.assetId, new Set());
      sizes.get(creative.assetId).add(size);
    }
  }
  return sizes;
}

module.exports = {
  MAX_UNDERWRITING_ITEMS,
  UNDERWRITING_CREATIVE_SIZES,
  UNDERWRITING_SITES,
  UNDERWRITING_SPOTS,
  underwritingCreativeAssetIds,
  underwritingCreativeSizes,
  validateUnderwritingItems,
};
