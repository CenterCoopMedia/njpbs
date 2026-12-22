"use strict";

// One browser upload, named by the browser, so a Stop learns the truth about it. The commit
// transaction writes `saved`, and a Stop writes `stopped`. Both read this document first, so exactly
// one of them wins: an upload that was saved is reported as saved, and a stopped upload is never
// saved later.

const { Timestamp } = require("firebase-admin/firestore");
const { MediaValidationError } = require("./media-contract");

const UPLOAD_REQUESTS_COLLECTION = "mediaUploadRequests";
const UPLOAD_ID_PATTERN = /^[A-Za-z0-9-]{16,64}$/;
// Longer than any upload request can run. Afterward Firestore deletes the document.
const RETENTION_MS = 24 * 60 * 60 * 1_000;

function uploadRequestRef(firestore, uid, uploadId) {
  if (typeof uploadId !== "string" || !UPLOAD_ID_PATTERN.test(uploadId)) {
    throw new MediaValidationError("The upload ID is invalid");
  }
  // The account is part of the name, so nobody can stop or read another person's upload.
  return firestore.collection(UPLOAD_REQUESTS_COLLECTION).doc(`${uid}:${uploadId}`);
}

function expireAt(nowIso) {
  return Timestamp.fromMillis(Date.parse(nowIso) + RETENTION_MS);
}

async function readUploadStopped(transaction, requestRef) {
  return (await transaction.get(requestRef)).data()?.state === "stopped";
}

function saveUploadReceipt(transaction, requestRef, assetId, nowIso) {
  transaction.set(requestRef, { state: "saved", assetId, expireAt: expireAt(nowIso) });
}

/** Stops an upload that is not saved yet. Returns the active asset when it was already saved, or null. */
async function stopUpload(firestore, uid, body, nowIso) {
  if (
    typeof body !== "object" ||
    body === null ||
    Array.isArray(body) ||
    body.action !== "stop" ||
    Object.keys(body).some((key) => key !== "action" && key !== "uploadId")
  ) {
    throw new MediaValidationError("The stop request is invalid");
  }
  const requestRef = uploadRequestRef(firestore, uid, body.uploadId);
  return firestore.runTransaction(async (transaction) => {
    const request = (await transaction.get(requestRef)).data();
    if (request?.state !== "saved") {
      transaction.set(requestRef, { state: "stopped", expireAt: expireAt(nowIso) });
      return null;
    }
    const asset = await transaction.get(firestore.collection("media_assets").doc(request.assetId));
    return asset.data()?.lifecycle === "active" ? { ...asset.data(), id: asset.id } : null;
  });
}

module.exports = {
  UPLOAD_REQUESTS_COLLECTION,
  readUploadStopped,
  saveUploadReceipt,
  stopUpload,
  uploadRequestRef,
};
