"use strict";

// Staff names for media tools. A name is the account's display name, and never an email address.
// Only the staff list for sharing adds an email address, for people who have one name and one access level,
// and only for a reader who has the users.view right.

const { isAccessTier } = require("./rbac");
const { requesterName } = require("./video-processing-status");

const STAFF_UID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_STAFF_DIRECTORY = 1_000;

// The accounts that a person can choose: approved active accounts with a usable name. This is the
// same rule as isApprovedActiveAccount, which the server applies again to each choice.
async function readChoosableAccounts(firestore) {
  const snapshot = await firestore.collection("users").limit(MAX_STAFF_DIRECTORY).get();
  return snapshot.docs
    .flatMap((document) => {
      const data = document.data();
      const name = requesterName(data?.displayName);
      return data?.active !== false && name && STAFF_UID_PATTERN.test(document.id)
        ? [{ uid: document.id, name, data }]
        : [];
    })
    .sort((left, right) => left.name.localeCompare(right.name) || left.uid.localeCompare(right.uid));
}

async function listNamedStaff(firestore) {
  return (await readChoosableAccounts(firestore)).map(({ uid, name }) => ({ uid, name }));
}

/**
 * The staff to share with. The access level tells apart people with one name. If that is the same too, a
 * reader with `canViewUsers` also gets the email address.
 */
async function listSharingStaff(firestore, { canViewUsers }) {
  const accounts = (await readChoosableAccounts(firestore)).map(({ uid, name, data }) => {
    const accessTier = isAccessTier(data.accessTier) ? data.accessTier : undefined;
    return { uid, name, accessTier, email: data.email, look: `${name.toLocaleLowerCase()}/${accessTier}` };
  });
  const seen = new Map();
  for (const { look } of accounts) seen.set(look, (seen.get(look) ?? 0) + 1);
  return accounts.map(({ uid, name, accessTier, email, look }) => ({
    uid,
    name,
    ...(accessTier ? { accessTier } : {}),
    ...(canViewUsers && seen.get(look) > 1 && typeof email === "string" ? { email } : {}),
  }));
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

module.exports = { STAFF_UID_PATTERN, listNamedStaff, listSharingStaff, readStaffAccounts };
