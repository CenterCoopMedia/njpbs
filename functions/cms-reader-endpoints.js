"use strict";
const { onRequest } = require("firebase-functions/v2/https");
const { db } = require("./lib/firebase");
const { cmsEdgeOptions } = require("./lib/cms-edge");
const { createCmsReaderMount } = require("./cms-reader-mount");

module.exports = {
  cmsReaderV1: onRequest(cmsEdgeOptions({ invoker: "public" }), createCmsReaderMount({ firestore: db, version: 1 })),
  cmsReaderV2: onRequest(cmsEdgeOptions({ invoker: "public" }), createCmsReaderMount({ firestore: db, version: 2 })),
};
