"use strict";
const { createVersionedCmsReaderHandler } = require("./lib/cms-versioned-reader");
const { createCmsGetPublicPageHandler } = require("./public-content");
const { createCmsGetPublishedSettingsHandler } = require("./settings");
const { createCmsPreviewHandler, createCmsPreviewStatusHandler } = require("./preview");

// The default-off reader mounts construct explicit named versions from this factory.
function createCmsReaderInstallation({ firestore, readers, version, authenticate, edge, now = Date.now } = {}) {
  const common = {
    firestore,
    retainedReplies: true,
    now,
    ...(authenticate ? { requirePrincipalFn: authenticate } : {}),
  };
  return {
    reader: createVersionedCmsReaderHandler({
      firestore,
      readers,
      version,
      authenticate,
      edge,
      now,
      handlers: {
        cmsGetPublicPage: createCmsGetPublicPageHandler({ firestore, retainedReplies: true, now }),
        cmsGetPublishedSettings: createCmsGetPublishedSettingsHandler(common),
        cmsPreview: createCmsPreviewHandler(common),
        cmsPreviewStatus: createCmsPreviewStatusHandler(common),
      },
    }),
  };
}
module.exports = { createCmsReaderInstallation };
