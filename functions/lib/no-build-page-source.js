"use strict";

const { runReadOnlyTransaction } = require("./read-only-transaction");
const { readNoBuildFamilyAdmission, admitsNoBuildPage } = require("./no-build-family-admission");
const { validateNoBuildPageSnapshot } = require("./no-build-page-contract");
const {
  projectPublicPageDocument,
  publicAssetRequirementsForDocument,
  PublicContentProjectionError,
  legacyBlockOnlySnapshot,
} = require("./public-content-projection");
const { assertPublishedAssetProjection } = require("./published-media-safety");
const { assertMediaPublicationReady } = require("./public-deployment-pointer");
const { pendingMediaReplacements } = require("./media-replacement");
const { pagePublicationTarget } = require("./no-build-page-target");
const { noteRecordClock } = require("./public-page-reuse");

/** Selected snapshots in each exact environment use the same strict reader.
 * A malformed selected snapshot cannot escape through an older read. */
async function readSelectedNoBuildPageProjection({ firestore, pageId, now = new Date(), env = process.env, target }) {
  // This optional lane precedes the legacy reader, including demo/local
  // callers. Explicit native readers still require an exact deployment.
  if (!target && !["njpbs-site", "njpbs-site-dev"].includes(firestore?.projectId)) return null;
  target = pagePublicationTarget({ firestore, target, environment: env.CMS_DEPLOYMENT_ENVIRONMENT });
  return runReadOnlyTransaction(firestore, async (transaction) => {
    const admission = await readNoBuildFamilyAdmission({ firestore, transaction, env });
    if (!admitsNoBuildPage(admission, pageId)) return null;
    return readNoBuildPageProjectionInTransaction({ firestore, transaction, pageId, now });
  });
}

async function readNoBuildPageProjectionInTransaction({ firestore, transaction, pageId, now = new Date(), document }) {
  const snapshot = document === undefined ? await transaction.get(firestore.doc(`cmsPages/${pageId}`)) : null;
  document = document === undefined ? (snapshot.exists ? snapshot.data() : null) : document;
  noteRecordClock(transaction, document);
  // A legacy block-only snapshot has never owned this reader's Page body.
  // Preserve the shared projector's unmanaged result until canonical republish.
  if (document?.published && !legacyBlockOnlySnapshot(document.published)) {
    validateNoBuildPageSnapshot({ pageId, snapshot: document.published });
  }
  const requirements = publicAssetRequirementsForDocument({ pageId, document, now });
  const { assetIds, documentAssetIds, imageAssetIds } = requirements;
  const refs = assetIds.flatMap((id) => [
    firestore.doc(`media_assets/${id}`),
    firestore.doc(`media_assets_public/${id}`),
  ]);
  const [media, replacements] = refs.length
    ? await Promise.all([transaction.getAll(...refs), pendingMediaReplacements(firestore, transaction, assetIds)])
    : [[], new Set()];
  let uploadedMediaReady = false;
  if (assetIds.some((_id, index) => media[index * 2]?.data()?.source === "upload")) {
    assertMediaPublicationReady((await transaction.get(firestore.doc("system/publicDeployment"))).data());
    uploadedMediaReady = true;
  }
  const assets = new Map(
    assetIds.map((assetId, index) => {
      if (replacements.has(assetId)) throw new PublicContentProjectionError("Page media replacement is pending");
      return [
        assetId,
        assertPublishedAssetProjection({
          assetId,
          owner: "published Page",
          privateSnapshot: media[index * 2],
          publicSnapshot: media[index * 2 + 1],
          uploadedMediaReady,
          requiresPdf: documentAssetIds.includes(assetId),
          requiresImage: imageAssetIds.includes(assetId),
        }),
      ];
    }),
  );
  return projectPublicPageDocument({ pageId, document, assets, now });
}

module.exports = { readSelectedNoBuildPageProjection, readNoBuildPageProjectionInTransaction };
