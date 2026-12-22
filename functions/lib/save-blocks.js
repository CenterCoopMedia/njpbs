"use strict";

const { blockContentError } = require("./block-content-validation");
const { remapRowMembership } = require("./content-layout");
const { isPlainObject } = require("./content-metadata");
const { changesCustomHtml } = require("./custom-html");
const { stampDocumentLists } = require("./document-list");
const { homeCompositionError, HOME_OPTIONAL_REGIONS } = require("./home-composition-contract");
const { planHomeCompositionV2 } = require("./home-composition-v2");
const { homeEditorBoundaryError } = require("./home-editor-boundary");
const { verifyHomeSelections } = require("./home-source-selection-admission");
const { can } = require("./rbac");
const { SaveRejection } = require("./save-rejection");
const { withoutPublicVideoData } = require("./video-block");

// A block arriving without a canonical id gets one minted here (#515). The client
// uses a temporary key for React identity while a block is unsaved; that key is
// never persisted as canonical. Absent, empty, and temp-prefixed ids are all treated
// as "needs a canonical id"; any other string is an existing block id and is kept.
const TEMP_ID_PREFIX = "tmp-";

function needsCanonicalId(id) {
  return typeof id !== "string" || id.length === 0 || id.startsWith(TEMP_ID_PREFIX);
}

// Assign a canonical id to every block the stored document does not already own,
// leaving stored ids untouched (#515). The server -- not the client -- owns canonical
// block ids: on a create nothing is stored yet, so every id is minted; on an update
// only ids already present in the stored blocks are kept, and any other id (an absent
// or empty id, a "tmp-" editor key, a client-chosen UUID, or an attempt to reassign an
// existing block's id) is minted server-side. `knownIds` is the set of stored canonical
// block ids. Only plain-object entries are minted for; malformed entries pass through so
// parseBlocks -- not this step -- rejects them, keeping one source of validation truth.
//
// It also reports what it minted, so the response can tell the client which id
// replaced which instead of leaving it to infer that from position (#538). The map
// carries a sent id only when that id is a non-empty string and appears once in the
// request: an omitted id is nothing to key on, and a repeated one cannot name a
// single canonical result. Position is still what the client uses, so an omitted
// entry costs it nothing; the map is additive and there is nothing to fall back
// from yet.
function assignBlockIds(blocks, mintId, knownIds, preserveKnownIds = false) {
  const sentIdCounts = new Map();
  for (const block of blocks) {
    if (!isPlainObject(block) || typeof block.id !== "string" || block.id.length === 0) {
      continue;
    }
    sentIdCounts.set(block.id, (sentIdCounts.get(block.id) ?? 0) + 1);
  }
  // Collected in a Map and converted at the end: assigning "__proto__" as a key
  // on a plain object hits the prototype's setter instead of creating an own
  // property, so that one id would go unreported while the code claimed
  // otherwise. Object.fromEntries defines rather than assigns.
  const minted = new Map();
  const assigned = blocks.map((block) => {
    if (
      !isPlainObject(block) ||
      (preserveKnownIds && knownIds.has(block.id)) ||
      !(needsCanonicalId(block.id) || !knownIds.has(block.id))
    ) {
      return block;
    }
    const canonicalId = mintId();
    if (typeof block.id === "string" && sentIdCounts.get(block.id) === 1) {
      minted.set(block.id, canonicalId);
    }
    return { ...block, id: canonicalId };
  });
  return { blocks: assigned, mintedIds: Object.fromEntries(minted) };
}

// Start remains recovery data; the hero stays in metadata.
// The Newsletter starts as an empty slot; no source content is invented.
// Remaining authored content keeps its
// existing v1 visual order, including manual shelf placements and row children.
function editorialHomeBlocks(blocks, mintId) {
  const planned = planHomeCompositionV2(blocks);
  if (HOME_OPTIONAL_REGIONS.some(([section, type]) => section === "home-newscast" && type === "home_newscast")) {
    planned.push({
      id: mintId(),
      type: "home_newscast",
      section: "home-newscast",
      order: planned.length,
      visible: true,
      data: {
        showId: "ad1f378e-9779-4ef1-a629-40a8a6f8f8d5",
        heading: "Latest newscast",
        summary: "",
        layout: "feature",
        watchLabel: "Watch the latest",
        pastLabel: "Past newscasts",
        liveLabel: "Watch live",
      },
    });
  }
  planned.push({
    id: mintId(),
    section: "home-newsletter",
    type: "newsletter_signup",
    order: planned.length,
    visible: true,
    data: { newsletterIds: [], actionLabel: "Sign up by email" },
  });
  const sections = [
    "home-start",
    "home-start-action",
    "home-spotlight",
    "home-newscast",
    "home-featured",
    "home-more",
    "home-newsletter",
    "home-passport-copy",
    "home-passport-action",
    "home-posts",
    "home-donor",
  ];
  const named = sections.flatMap((section) => planned.filter((block) => block.section === section));
  return [...named, ...planned.filter((block) => !sections.includes(block.section))].map((block, order) => ({
    ...block,
    order,
  }));
}

async function prepareSaveBlocks({
  tx,
  firestore,
  collection,
  docId,
  document,
  stored,
  currentPrincipal,
  writeResource,
  expectedPageTemplate,
  conversionFingerprint,
  conversionTarget,
  enforceHomeEditorBoundary,
  incompleteDraftIsAllowed,
  timestamp,
  mintId,
  parseBlocksFn,
  validateSectionFn,
}) {
  // Blocks: mint a canonical id for every block the stored document does not
  // already own (#515), then re-validate the whole array with the shared
  // parseBlocks contract. A page/post carries blocks; other records do not.
  const hasBlocks = document.blocks !== undefined || (conversionFingerprint !== null && conversionTarget === 2);
  let outBlocks;
  let mintedIds = {};
  if (hasBlocks) {
    let conversionBlocks = document.blocks;
    if (conversionFingerprint !== null && conversionTarget === 2) {
      const parsedStored = parseBlocksFn(stored.blocks, { complete: !incompleteDraftIsAllowed, pageId: docId });
      if (!parsedStored.ok) throw new SaveRejection(400, parsedStored.error);
      try {
        conversionBlocks = editorialHomeBlocks(parsedStored.blocks, mintId);
      } catch (error) {
        throw new SaveRejection(400, error.message);
      }
    } else if (conversionFingerprint !== null) {
      if (!Array.isArray(stored.blocks)) {
        throw new SaveRejection(400, "Home recovery content is not readable. Conversion has not changed it.");
      }
      const manual = stored.blocks.filter((block) => block?.type === "promotion_playlist");
      if (manual.length > 8) {
        throw new SaveRejection(400, "Home contains more than eight manual shelves. Review them before conversion.");
      }
      // Retain the stored shelves, never client replacements. Their positions
      // are owned by data.placement; array order follows the seven regions.
      conversionBlocks = [...document.blocks, ...manual.map((block, index) => ({ ...block, order: 7 + index }))];
    }
    if (conversionTarget !== 2 || conversionFingerprint === null)
      conversionBlocks = stampDocumentLists(conversionBlocks, stored?.blocks, timestamp);
    // `public` on a video block is server-owned: only the publish
    // transaction stamps it, from cmsPublicVideos (#2751).
    if (conversionTarget !== 2 || conversionFingerprint === null)
      conversionBlocks = withoutPublicVideoData(conversionBlocks);
    let withIds = conversionBlocks;
    const hasLayout =
      Array.isArray(conversionBlocks) &&
      conversionBlocks.some((block) => isPlainObject(block) && (block.type === "row" || block.layout !== undefined));
    // Validate temporary identities before minting: duplicate row IDs
    // cannot ambiguously bind a child to one of two newly minted rows.
    if (hasLayout) {
      const proposed = parseBlocksFn(conversionBlocks, {
        complete: !incompleteDraftIsAllowed,
        pageId: collection === "cmsPages" ? docId : undefined,
      });
      if (!proposed.ok) throw new SaveRejection(400, proposed.error);
    }
    if (Array.isArray(conversionBlocks) && !(conversionFingerprint !== null && conversionTarget === 2)) {
      const storedBlocks = Array.isArray(stored?.blocks) ? stored.blocks : [];
      const knownIds = new Set(
        storedBlocks
          .map((b) => (isPlainObject(b) ? b.id : undefined))
          .filter((id) => typeof id === "string" && id.length > 0),
      );
      const assigned = assignBlockIds(
        conversionBlocks,
        mintId,
        knownIds,
        collection === "cmsPages" && docId === "home" && stored?.homeCompositionVersion === 2,
      );
      withIds = hasLayout ? remapRowMembership(assigned.blocks, assigned.mintedIds) : assigned.blocks;
      mintedIds = assigned.mintedIds;
    }
    const parsed = parseBlocksFn(withIds, {
      complete: !incompleteDraftIsAllowed,
      pageId: collection === "cmsPages" ? docId : undefined,
    });
    if (!parsed.ok) throw new SaveRejection(400, parsed.error);
    const section =
      collection === "cmsPages" ? expectedPageTemplate : (document.type ?? stored?.type) === "post" ? "post" : null;
    if (section !== null) {
      const sectionError = validateSectionFn(section, parsed.blocks);
      if (sectionError) {
        throw new SaveRejection(400, sectionError.reason);
      }
    }
    const contentError = blockContentError(parsed.blocks, { complete: !incompleteDraftIsAllowed });
    if (contentError) throw new SaveRejection(400, contentError);
    outBlocks = parsed.blocks;
    if (!can(currentPrincipal, "content.publish", writeResource) && changesCustomHtml(stored?.blocks, outBlocks)) {
      throw new SaveRejection(403, "Only Publishers, Admins and Owners can add or change custom HTML.");
    }
    if (conversionFingerprint !== null) {
      const homeError = homeCompositionError(docId, conversionTarget, outBlocks, {
        complete: !incompleteDraftIsAllowed,
      });
      if (homeError) throw new SaveRejection(400, homeError);
    } else if (enforceHomeEditorBoundary) {
      const boundaryError = homeEditorBoundaryError({
        collection,
        documentId: docId,
        storedBlocks: stored?.blocks,
        nextBlocks: outBlocks,
        storedVersion: stored?.homeCompositionVersion,
        nextVersion: document.homeCompositionVersion ?? stored?.homeCompositionVersion,
        complete: !incompleteDraftIsAllowed,
      });
      if (boundaryError) throw new SaveRejection(400, boundaryError);
    }
  }

  if (collection === "cmsPages" && stored?.homeCompositionVersion !== undefined) {
    const parsedHome = parseBlocksFn(outBlocks ?? stored.blocks, {
      complete: !incompleteDraftIsAllowed,
      pageId: docId,
    });
    if (!parsedHome.ok) throw new SaveRejection(400, parsedHome.error);
    const homeError = homeCompositionError(
      docId,
      conversionFingerprint === null ? stored.homeCompositionVersion : conversionTarget,
      parsedHome.blocks,
      { complete: !incompleteDraftIsAllowed },
    );
    if (homeError) throw new SaveRejection(400, homeError);
  }

  if (collection === "cmsPages" && docId === "home" && stored?.homeCompositionVersion === 2 && outBlocks) {
    try {
      await verifyHomeSelections({ firestore, transaction: tx, blocks: outBlocks, previousBlocks: stored.blocks });
    } catch (error) {
      if (error.code === "HOME_SELECTION_ADMISSION") throw new SaveRejection(409, error.publicMessage);
      throw error;
    }
  }
  return { hasBlocks, mintedIds, outBlocks };
}

module.exports = { assignBlockIds, needsCanonicalId, prepareSaveBlocks, TEMP_ID_PREFIX };
