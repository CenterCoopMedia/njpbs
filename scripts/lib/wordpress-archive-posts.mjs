// Turn validated archive story rows into Boardwalk draft Posts. Pure functions: the
// import command supplies the clock, the actor and the free slug.

import { createRequire } from "node:module";
import { DEV_TARGETS } from "../assert-dev-cms-targets.mjs";
import { ArchiveInputError, sha256 } from "./wordpress-archive-interchange.mjs";
import { termLabel } from "./wordpress-archive-taxonomy.mjs";

const require = createRequire(import.meta.url);
const converter = require("../../functions/wordpress-archive-content.js");
const {
  validateContentFieldValues,
  unsupportedContentFields,
} = require("../../functions/lib/content-document-contract.js");
const { parseBlocks } = require("../../functions/lib/content-blocks.js");
const { validateSection } = require("../../functions/lib/editor-section-contract.js");
const { blockContentError } = require("../../functions/lib/block-content-validation.js");
const { STORY_CREDITS_MAX, normalizeStoryCredits } = require("../../functions/lib/story-credits.js");
const { isMintablePostSlug, mintablePostSlugRoot } = require("../../functions/lib/post-slug-contract.js");
const { isPostLeadMedia } = require("../../functions/lib/post-lead-media.js");
const { DOCUMENT_SIZE_BUDGET_BYTES, firestoreDocumentBytes } = require("../../functions/lib/document-size.js");
import { fitsFirestoreDepth } from "../stage-wordpress-archive.mjs";

export const IMPORT_ACTOR = "system:wordpress-archive-import";
export const PROJECT_ID_PATTERN = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const LOOPBACK_EMULATOR_PATTERN = /^(127\.0\.0\.1|localhost):\d+$/;
// Articles and special reports become Posts here. Videos wait for #1400. Unpublished
// WordPress items stay listed until staff decide them at the switch (#1414).
const POST_TYPES = new Set(["post", "special-report"]);
const LEAD_ALT_MAX = 2000;
const LEAD_CAPTION_MAX = 600;

/** Why a story is outside this import, or null when it imports. */
export function importExclusion(story) {
  if (!POST_TYPES.has(story.postType)) return `post-type:${story.postType}`;
  if (story.sourceStatus !== "publish") return `status:${story.sourceStatus}`;
  return null;
}

export function archivePostId(source, postId) {
  return `wp-${source}-${postId}`;
}

export function archiveMediaAssetId(source, postId) {
  return `archive-${sha256(JSON.stringify([source, "item", postId]))}`;
}

/**
 * Spotlight migration commands stay on the dev Firebase project or a local demo emulator
 * until management approval is recorded on the migration epic.
 */
export function assertDevArchiveProject(projectId, emulatorHost = process.env.FIRESTORE_EMULATOR_HOST ?? null) {
  if (!PROJECT_ID_PATTERN.test(projectId ?? "")) {
    throw new ArchiveInputError("Supply a valid Firebase project id with --project.");
  }
  if (emulatorHost !== null && emulatorHost !== undefined) {
    if (!LOOPBACK_EMULATOR_PATTERN.test(emulatorHost) || !projectId.startsWith("demo-")) {
      throw new ArchiveInputError("An emulator run requires a loopback host and explicit demo project.");
    }
    return;
  }
  if (projectId !== DEV_TARGETS.FIREBASE_PROJECT_ID) {
    throw new ArchiveInputError(
      `Archive Post commands target only ${DEV_TARGETS.FIREBASE_PROJECT_ID} or a local demo emulator.`,
    );
  }
}

function normalizeBylineEntries(entries) {
  const extra = new Map();
  for (const [rawKey, rawValue] of entries) {
    if (typeof rawKey !== "string" || typeof rawValue !== "string") {
      throw new ArchiveInputError("Byline map entries must map string slugs to string display names.");
    }
    const trimmedKey = rawKey.trim();
    const login = trimmedKey.startsWith("cap-") ? trimmedKey.slice(4) : trimmedKey;
    const name = termLabel(rawValue);
    if (!login || !name) {
      throw new ArchiveInputError("Byline map entries must have non-empty slugs and display names.");
    }
    const existing = extra.get(login);
    if (existing !== undefined && existing !== name) {
      throw new ArchiveInputError(`Byline map has conflicting display names for "${login}".`);
    }
    extra.set(login, name);
  }
  return extra;
}

/** Parse a JSON object mapping unexported WordPress logins or cap-<login> slugs to display names. */
export function parseBylineMap(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ArchiveInputError("Byline map must be valid JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ArchiveInputError("Byline map must be a JSON object mapping slugs to display names.");
  }
  return normalizeBylineEntries(Object.entries(parsed));
}

/** Display names for byline terms ("cap-<login>"): guest authors, then users, then extra map. */
export function bylineNames(rows, extraBylines = null) {
  const users = new Map(),
    guests = new Map();
  for (const row of rows) {
    if (row.kind === "author" && row.displayName.trim()) users.set(row.login, termLabel(row.displayName));
    if (row.kind === "guestAuthor" && row.displayName.trim()) guests.set(row.login, termLabel(row.displayName));
  }
  let extra;
  if (extraBylines instanceof Map) {
    extra = new Map();
    for (const [login, rawName] of extraBylines.entries()) {
      if (typeof login !== "string" || typeof rawName !== "string") {
        throw new ArchiveInputError("Byline map entries must map string logins to string display names.");
      }
      const name = termLabel(rawName);
      if (!login.trim() || !name) {
        throw new ArchiveInputError("Byline map entries must have non-empty logins and display names.");
      }
      extra.set(login, name);
    }
  } else if (extraBylines && typeof extraBylines === "object" && !Array.isArray(extraBylines)) {
    extra = normalizeBylineEntries(Object.entries(extraBylines));
  } else {
    extra = new Map();
  }
  return { users, guests, extra };
}

// A byline term with no name in the export or byline map goes to review: dropping it
// would lose a contributor, and the WordPress author can be the editor who entered it.
export function storyCredits(story, names) {
  const credits = [];
  const add = (name) => {
    if (name && !credits.some((credit) => credit.name === name)) credits.push({ kind: "custom", name });
  };
  const terms = story.taxonomy.filter(({ taxonomy }) => taxonomy === "author");
  for (const { slug } of terms) {
    const login = slug.startsWith("cap-") ? slug.slice(4) : slug;
    const name = names.guests.get(login) ?? names.users.get(login) ?? names.extra?.get(login);
    if (!name) return null;
    add(name);
  }
  if (terms.length === 0 && story.authorLogin) {
    add(names.users.get(story.authorLogin) ?? names.extra?.get(story.authorLogin));
  }
  // A story with more bylines than Boardwalk allows keeps the first ones in source order.
  return normalizeStoryCredits(credits.slice(0, STORY_CREDITS_MAX));
}

/** The slug to try first: the WordPress slug when Boardwalk accepts it, else one from the title. */
export function preferredSlug(story) {
  return isMintablePostSlug(story.slug) ? story.slug : mintablePostSlugRoot(termLabel(story.title) || story.slug);
}

/** Build draft leadMedia when the story's featured attachment is registered as an active image. */
export function featuredLeadMedia(story, featuredMediaByPostId) {
  if (!story.featuredAttachmentId || !featuredMediaByPostId) return null;
  const asset = featuredMediaByPostId.get(story.featuredAttachmentId);
  if (!asset || asset.kind !== "image") return null;
  const alt = termLabel(asset.altText ?? "").slice(0, LEAD_ALT_MAX);
  const caption = termLabel(asset.description ?? "").slice(0, LEAD_CAPTION_MAX);
  const lead = {
    kind: "image",
    data: {
      assetId: asset.assetId,
      alt,
      ...(caption ? { caption } : {}),
    },
  };
  return isPostLeadMedia(lead, false) ? lead : null;
}

function issueCounts(report) {
  const counts = {};
  for (const issue of report.issues ?? []) counts[issue.code] = (counts[issue.code] ?? 0) + 1;
  return counts;
}

/**
 * @returns {{ post: object, record: object } | { error: string }}
 */
export function archiveDraft(story, { source, terms, names, slug, now, mediaByUrl, featuredMediaByPostId }) {
  const id = archivePostId(source, story.postId);
  const sourceRef = { source, postId: story.postId };
  const { blocks, report } = converter.convertWordPressStory({
    html: story.html,
    permalink: story.permalink,
    sourceRef,
    ...(mediaByUrl ? { mediaByUrl } : {}),
  });
  const credits = storyCredits(story, names);
  if (!credits) return { error: "unresolved-byline" };
  if (!credits.ok) return { error: "invalid-credits" };
  const leadMedia = featuredLeadMedia(story, featuredMediaByPostId);
  const post = {
    id,
    type: "post",
    status: "draft",
    version: 1,
    contentVersion: 1,
    title: termLabel(story.title),
    slug,
    previousSlugs: [],
    locale: "en",
    publishAt: now,
    createdAt: now,
    createdBy: IMPORT_ACTOR,
    updatedAt: now,
    updatedBy: IMPORT_ACTOR,
    // Staff choose the section when they review the draft (#1403 serves Spotlight posts).
    unassignedDraft: true,
    summary: termLabel(story.excerpt),
    ...terms(story),
    credits: credits.credits,
    spotlightNews: true,
    date: "",
    ...(leadMedia ? { leadMedia } : {}),
    blocks,
  };
  // Firestore refuses a document over its size or nesting limit, and the refusal would
  // stop every rerun at the same story. The budget's reserve also covers the history
  // row, which holds this Post one level down plus a few fixed fields.
  if (firestoreDocumentBytes(post, `cmsPosts/${id}`) > DOCUMENT_SIZE_BUDGET_BYTES) return { error: "draft-size-limit" };
  if (!fitsFirestoreDepth({ after: post })) return { error: "draft-depth-limit" };
  if (unsupportedContentFields("cmsPosts", "post", post).length) return { error: "unsupported-field" };
  if (validateContentFieldValues("cmsPosts", "post", post, { complete: false })) return { error: "invalid-draft" };
  const parsed = parseBlocks(blocks, { complete: false });
  if (!parsed.ok || validateSection("post", parsed.blocks) || blockContentError(parsed.blocks, { complete: false })) {
    return { error: "invalid-blocks" };
  }
  // The original dates, address and source revision stay with the import record. The
  // archive publication step uses them; a draft carries no backdate.
  const record = {
    formatVersion: 1,
    postId: id,
    sourceRef,
    postType: story.postType,
    sourceStatus: story.sourceStatus,
    permalink: story.permalink,
    wordpressSlug: story.slug,
    slug,
    postDate: story.postDate,
    postDateUtc: story.postDateUtc,
    featuredAttachmentId: story.featuredAttachmentId,
    ...(leadMedia ? { leadMediaAssetId: leadMedia.data.assetId } : {}),
    sourceRevision: story.revision,
    conversion: { status: report.status, issues: issueCounts(report) },
    importedAt: now,
    importedBy: IMPORT_ACTOR,
  };
  return { post, record };
}
