"use strict";

// Saves, scheduling, and withdrawals use one owner decision so each path
// uses the same publication contract for an item. Each family owner keeps
// its own record format and handles preparation and delivery for that format.

const { buildFreeRefusalMessage } = require("./build-free-refusal");
const admission = require("./no-build-family-admission");
const { isSpanishPostSlug } = require("./post-slug-contract");
const { publicPageDefinition } = require("./public-page-contract");
const { SaveRejection } = require("./save-rejection");

function publicationFamily({ collection, documentId, nextDocument }) {
  if (collection === "cmsPages" && publicPageDefinition(documentId)) return "pages";
  if (collection !== "cmsPosts") return null;
  if (nextDocument?.type === "post") return "posts";
  return require("./no-build-record-publication").recordFamily(nextDocument);
}

function publicationContract(input) {
  const family = publicationFamily(input);
  if (!family) return null;
  if (family === "pages") {
    const page = require("./no-build-page-publication");
    return {
      family,
      transport: page.TRANSPORT,
      read: require("./no-build-page-ownership").readNoBuildPageOwner,
      selects: admission.selectsNoBuildPage,
      prepare: page.prepareNoBuildPagePublication,
    };
  }
  if (family === "posts") {
    const post = require("./no-build-post-publication");
    return {
      family,
      transport: post.TRANSPORT,
      read: require("./no-build-post-ownership").readNoBuildPostOwner,
      selects: admission.selectsNoBuildPost,
      prepare: post.prepareNoBuildPostPublication,
    };
  }
  return {
    family,
    transport: require("./public-context-publication").TRANSPORT,
    read: require("./no-build-record-ownership").readNoBuildRecordOwner,
    selects: (config, id) => admission.selectsNoBuildRecord(config, family, id),
    prepare: require("./no-build-record-publication").prepareNoBuildRecordPublication,
  };
}

async function readScheduledPublicationOwner(input) {
  const contract = publicationContract(input);
  const refusal = () => buildFreeRefusalMessage({ collection: input.collection, document: input.nextDocument });
  if (!contract) return { refusal: refusal() };
  const { documentId, nextDocument } = input;
  const [{ state }, config] = await Promise.all([
    contract.read({ ...input, pageId: documentId, postId: documentId }),
    admission.readNoBuildFamilyAdmission(input),
  ]);
  const retained = Boolean(contract.family === "posts" ? state?.operationId && state.mode !== "static" : state);
  const accepted = nextDocument.scheduledPublicationTransport === contract.transport;
  const selected = state?.mode !== "static" && contract.selects(config, documentId);
  const requested = accepted || retained || (config.enabled && selected);
  return {
    family: contract.family,
    transport: contract.transport,
    config,
    retained,
    accepted,
    selected,
    requested,
    refusal: requested ? undefined : refusal(),
  };
}

async function prepareNoBuildContentPublication(input) {
  const { collection, documentId, schedule = false, required = false, requirePageOwner, refusal } = input;
  if (input.firing && (!input.config?.valid || !input.config.enabled)) {
    throw Object.assign(new Error("Instant publication admission is unavailable. Scheduled publication will retry."), {
      scheduleDeferred: true,
    });
  }
  const nextDocument = schedule
    ? {
        ...input.nextDocument,
        version: input.nextDocument.published?.sourceVersion,
        status: "published",
        publiclyVisible: true,
      }
    : input.nextDocument;
  await require("./content-link-directory").assertContentLinkCapacityInTransaction({ ...input, nextDocument });
  const contract = publicationContract(input);
  if (schedule && contract?.family === "posts" && nextDocument.published?.metadata?.type !== "post") {
    throw new SaveRejection(409, "A saved Post snapshot is required for instant scheduling.");
  }
  if (collection === "cmsPosts" && (!contract || contract.family === "posts")) {
    const { state } = await require("./no-build-record-ownership").readNoBuildRecordOwner(input);
    if (state)
      throw Object.assign(new Error("The accepted record kind cannot change."), {
        status: 409,
        code: "record_publication_unavailable",
      });
  }
  const pageSchedule =
    schedule && contract?.family === "pages"
      ? (input.scheduleOwner ?? (await readScheduledPublicationOwner(input)))
      : null;
  const prepared =
    !pageSchedule || pageSchedule.retained || pageSchedule.selected
      ? await contract?.prepare({ ...input, nextDocument, validationOnly: schedule || input.validationOnly })
      : null;
  if (prepared && (!input.withdrawal || prepared.requiresPrimaryAdmission === false)) return prepared;

  if (isSpanishPostSlug(nextDocument?.published?.metadata?.slug)) {
    throw new SaveRejection(409, "Spanish editions need a public Post renderer that supports their routes.");
  }
  if (require("./dataset-dependencies").figureBlocks(nextDocument?.published).length) {
    const noun = collection === "cmsPages" ? "Page" : "Post";
    throw new SaveRejection(
      409,
      `The public site cannot show the data figures in this ${noun} yet. Remove the figures, or ask an administrator.`,
    );
  }
  if (collection === "cmsPages" && documentId === "home") {
    await require("./no-build-post-publication").prepareNoBuildPostPublication(input);
  }
  if (requirePageOwner)
    throw new SaveRejection(409, "Home cannot be published right now. Keep this tab open and ask an administrator.");
  if (required || schedule) {
    throw new SaveRejection(
      409,
      buildFreeRefusalMessage({
        collection,
        document: nextDocument,
        fallbackReason: refusal,
        withdrawal: input.withdrawal,
      }),
    );
  }
  return null;
}

module.exports = { prepareNoBuildContentPublication, readScheduledPublicationOwner };
