import { readFileSync } from "node:fs";
import { assertFails, assertSucceeds, initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { collection, deleteDoc, doc, getDoc, getDocs, setDoc, updateDoc } from "firebase/firestore";

// firestore.rules admits a signed-in user only with a verified email, a session under 60 days
// old, an active profile with an access tier and the staff activation receipt
// (hasValidStaffSession). A refusal for a user who lacks any of these says nothing about staff,
// so rules tests admit users here, and staffFirestore proves the admission before it returns.
export const STAFF_TIERS = ["viewer", "contributor", "editor", "publisher", "admin", "owner"];

export function rulesEnvironment(projectId) {
  const port = Number(process.env.FIRESTORE_EMULATOR_HOST?.split(":").at(-1));
  if (!Number.isInteger(port)) throw new Error("Use the real local Firestore emulator.");
  return initializeTestEnvironment({ projectId, firestore: {
    host: "127.0.0.1", port, rules: readFileSync(new URL("../../firestore.rules", import.meta.url), "utf8"),
  } });
}

/** Writes the activation receipt and one active profile per uid. The default admits each tier as its own uid. */
export async function admitStaff(firestore, tiersByUid = Object.fromEntries(STAFF_TIERS.map(tier => [tier, tier]))) {
  await setDoc(doc(firestore, "system/staffAccessActivation"), { schema: 1, state: "active", cleanScan: true });
  for (const [uid, accessTier] of Object.entries(tiersByUid)) {
    await setDoc(doc(firestore, "users", uid), { accessTier, active: true });
  }
}

export async function staffFirestore(environment, uid) {
  const firestore = environment.authenticatedContext(uid, {
    auth_time: Math.floor(Date.now() / 1000) - 3600, email_verified: true,
  }).firestore();
  await assertSucceeds(getDoc(doc(firestore, "users", uid)));
  return firestore;
}

/** Each path must exist: the update and the delete target it, and the create targets `${path}-new`. */
export async function expectServerOnly(firestore, paths, data = { forged: true }) {
  for (const path of paths) {
    const reference = doc(firestore, path);
    await assertFails(getDoc(reference));
    await assertFails(getDocs(collection(firestore, reference.parent.path)));
    await assertFails(setDoc(doc(firestore, `${path}-new`), data));
    await assertFails(updateDoc(reference, data));
    await assertFails(deleteDoc(reference));
  }
}
