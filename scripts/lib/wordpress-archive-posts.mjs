// Turn validated archive story rows into Boardwalk draft Posts. Pure functions: the
// import command supplies the clock, the actor and the free slug.

import { createRequire } from "node:module";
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
const { DOCUMENT_SIZE_BUDGET_BYTES, firestoreDocumentBytes } = require("../../functions/lib/document-size.js");
import { fitsFirestoreDepth } from "../stage-wordpress-archive.mjs";

export const IMPORT_ACTOR = "system:wordpress-archive-import";
// Articles and special reports become Posts here. Videos wait for #1400. Unpublished
// WordPress items stay listed until staff decide them at the switch (#1414).
const POST_TYPES = new Set(["post", "special-report"]);

/** Why a story is outside this import, or null when it imports. */
export function importExclusion(story) {
  if (!POST_TYPES.has(story.postType)) return `post-type:${story.postType}`;
  if (story.sourceStatus !== "publish") return `status:${story.sourceStatus}`;
  return null;
}

export function archivePostId(source, postId) {
  return `wp-${source}-${postId}`;
}

/** Display names for byline terms ("cap-<login>"): guest authors first, then users. */
export function bylineNames(rows) {
  const users = new Map(),
    guests = new Map();
  for (const row of rows) {
    if (row.kind === "author" && row.displayName.trim()) users.set(row.login, termLabel(row.displayName));
    if (row.kind === "guestAuthor" && row.displayName.trim()) guests.set(row.login, termLabel(row.displayName));
  }
  return { users, guests };
}

// A byline term with no name in the export goes to review: dropping it would lose a
// contributor, and the WordPress author can be the editor who entered the story.
function storyCredits(story, names) {
  const credits = [];
  const add = (name) => {
    if (name && !credits.some((credit) => credit.name === name)) credits.push({ kind: "custom", name });
  };
  const terms = story.taxonomy.filter(({ taxonomy }) => taxonomy === "author");
  for (const { slug } of terms) {
    const login = slug.startsWith("cap-") ? slug.slice(4) : slug;
    const name = names.guests.get(login) ?? names.users.get(login);
    if (!name) return null;
    add(name);
  }
  if (terms.length === 0 && story.authorLogin) add(names.users.get(story.authorLogin));
  // A story with more bylines than Boardwalk allows keeps the first ones in source order.
  return normalizeStoryCredits(credits.slice(0, STORY_CREDITS_MAX));
}

/** The slug to try first: the WordPress slug when Boardwalk accepts it, else one from the title. */
export function preferredSlug(story) {
  return isMintablePostSlug(story.slug) ? story.slug : mintablePostSlugRoot(termLabel(story.title) || story.slug);
}

function issueCounts(report) {
  const counts = {};
  for (const issue of report.issues ?? []) counts[issue.code] = (counts[issue.code] ?? 0) + 1;
  return counts;
}

/**
 * @returns {{ post: object, record: object } | { error: string }}
 */
export function archiveDraft(story, { source, terms, names, slug, now }) {
  const id = archivePostId(source, story.postId);
  const sourceRef = { source, postId: story.postId };
  const { blocks, report } = converter.convertWordPressStory({
    html: story.html,
    permalink: story.permalink,
    sourceRef,
  });
  const credits = storyCredits(story, names);
  if (!credits) return { error: "unresolved-byline" };
  if (!credits.ok) return { error: "invalid-credits" };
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
    sourceRevision: story.revision,
    conversion: { status: report.status, issues: issueCounts(report) },
    importedAt: now,
    importedBy: IMPORT_ACTOR,
  };
  return { post, record };
}
