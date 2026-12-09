"use strict";
const { operatorRefusal } = require("./operator-refusal");
const { isSpanishPostSlug } = require("./post-slug-contract");

function assertSpanishPostTransport(input, prepared) {
  if (!prepared && isSpanishPostSlug(input.nextDocument?.published?.metadata?.slug)) {
    throw operatorRefusal(
      Object.assign(new Error("Spanish editions need a public Post renderer that supports their routes."), {
        status: 409,
      }),
    );
  }
}

async function prepareNoBuildContentPublication(input) {
  await require("./content-link-directory").assertContentLinkCapacityInTransaction(input);
  if (input.collection === "cmsPages") {
    const page = await require("./no-build-page-publication").prepareNoBuildPagePublication(input);
    // Unselected Home retains the existing Post placement exclusion. An owned
    // Page never falls through to the serializer or a different family owner.
    if (page) return page;
    if (require("./dataset-dependencies").figureBlocks(input.nextDocument?.published).length) {
      throw operatorRefusal(
        Object.assign(new Error("Data figures require the compiled Page publication owner."), { status: 409 }),
      );
    }
  }
  const record = await require("./no-build-record-publication").prepareNoBuildRecordPublication(input);
  if (record) return record;
  const post = await require("./no-build-post-publication").prepareNoBuildPostPublication(input);
  assertSpanishPostTransport(input, post);
  if (!post && require("./dataset-dependencies").figureBlocks(input.nextDocument?.published).length) {
    throw operatorRefusal(
      Object.assign(new Error("Data figures require the compiled Post publication owner."), { status: 409 }),
    );
  }
  return post;
}
async function assertNoBuildContentScheduleInTransaction(input) {
  await require("./content-link-directory").assertContentLinkCapacityInTransaction({
    ...input,
    nextDocument: { ...input.nextDocument, status: "published", publiclyVisible: true },
  });
  if (input.collection === "cmsPages") {
    const page = await require("./no-build-page-publication").assertNoBuildPageScheduleInTransaction(input);
    if (page) return page;
  }
  if (input.collection === "cmsPosts" && require("./no-build-record-publication").recordFamily(input.nextDocument)) {
    const record = await require("./no-build-record-publication").prepareNoBuildRecordPublication({
      ...input,
      nextDocument: {
        ...input.nextDocument,
        version: input.nextDocument.published?.sourceVersion,
        status: "published",
        publiclyVisible: true,
        publishAt: input.nextDocument.published?.publishedAt,
      },
      queueRef: input.firestore.collection("cmsPublishQueue").doc(),
      actor: { uid: "system:scheduler" },
    });
    return record?.transport;
  }
  const transport = await require("./no-build-post-publication").assertNoBuildScheduleInTransaction(input);
  assertSpanishPostTransport(input, transport);
  return transport;
}
module.exports = { prepareNoBuildContentPublication, assertNoBuildContentScheduleInTransaction };
