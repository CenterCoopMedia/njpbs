"use strict";

// Staff names for media tools. A name is the account's display name, and never an email address.

const { requesterName } = require("./video-processing-status");

const STAFF_UID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_STAFF_DIRECTORY = 1_000;

// The staff that a person can choose: approved active accounts with a usable name. This is the
// same rule as isApprovedActiveAccount, which the server applies again to each choice.
async function listNamedStaff(firestore) {
  const snapshot = await firestore.collection("users").limit(MAX_STAFF_DIRECTORY).get();
  return snapshot.docs
    .flatMap((document) => {
      const data = document.data();
      const name = requesterName(data?.displayName);
      return data?.active !== false && name && STAFF_UID_PATTERN.test(document.id) ? [{ uid: document.id, name }] : [];
    })
    .sort((left, right) => left.name.localeCompare(right.name) || left.uid.localeCompare(right.uid));
}

/** Each account's name, or null without a usable one, and whether it is active. A missing account is inactive. */
async function readStaffAccounts(firestore, uids) {
  const unique = [...new Set(uids)];
  if (unique.length === 0) return new Map();
  const snapshots = await firestore.getAll(...unique.map((uid) => firestore.collection("users").doc(uid)));
  return new Map(
    snapshots.map((snapshot, index) => [
      unique[index],
      {
        name: requesterName(snapshot.data()?.displayName),
        active: snapshot.exists && snapshot.data()?.active !== false,
      },
    ]),
  );
}

module.exports = { STAFF_UID_PATTERN, listNamedStaff, readStaffAccounts };
