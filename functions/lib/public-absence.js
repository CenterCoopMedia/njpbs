"use strict";

const { runReadOnlyTransaction } = require("./read-only-transaction");
const { postSlugForPath } = require("./post-slug-contract");
const { recordFamilyForPath } = require("./no-build-record-contract");
const { findNoBuildPostOwnersForSlug } = require("./no-build-post-ownership");
const { listNoBuildPageOwners } = require("./no-build-page-ownership");
const { recordRouteRef } = require("./no-build-record-ownership");
const { publiclyVisible } = require("./public-video-references");

const AUTHOR_PAGE = /^\/authors\/([a-z0-9]+(?:-[a-z0-9]+)*)\/$/;

/** Is the owned content at this path withdrawn now? The unpublish transaction
 * changes the content record, so this answer never waits for a later job. It
 * does not depend on the release, the renderer or any other public content. */
async function readPublicAbsence({ firestore, path }) {
  return runReadOnlyTransaction(firestore, async (transaction) => {
    const withdrawn = async (collection, ids) => {
      const rows = await Promise.all(ids.map((id) => transaction.get(firestore.doc(`${collection}/${id}`))));
      return rows.length > 0 && !rows.some((row) => publiclyVisible(row.data()));
    };
    const slug = postSlugForPath(path);
    if (slug) {
      const owners = await findNoBuildPostOwnersForSlug({ firestore, transaction, slug });
      return withdrawn(
        "cmsPosts",
        owners.filter((owner) => owner.state.operationId).map((owner) => owner.state.postId),
      );
    }
    if (recordFamilyForPath(path)) {
      const claim = (await transaction.get(recordRouteRef(firestore, path))).data();
      return withdrawn("cmsPosts", claim ? [claim.documentId] : []);
    }
    const author = AUTHOR_PAGE.exec(path)?.[1];
    if (author) {
      // A profile has a public copy only while it is published. A name without a claim never had a profile.
      const claim = (await transaction.get(firestore.doc(`cmsAuthorSlugs/${author}`))).data();
      return (
        Boolean(claim) && !(await transaction.get(firestore.doc(`cmsAuthorProfilesPublic/${claim.authorId}`))).exists
      );
    }
    const owners = await listNoBuildPageOwners({ firestore, transaction, path });
    return withdrawn(
      "cmsPages",
      owners.map((owner) => owner.state.pageId),
    );
  });
}

module.exports = { readPublicAbsence };
