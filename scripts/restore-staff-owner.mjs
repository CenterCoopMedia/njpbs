#!/usr/bin/env node
// Recovery when no Owner can sign in: set one existing Boardwalk staff account to Owner.
// Staff access normally does this, but only for a signed-in Owner (functions/staff-access-level.js).
// Usage: <service-account JSON on stdin> | node scripts/restore-staff-owner.mjs --project <id> --email-file <path> [--confirm]
// STAFF_RECOVERY_PROJECTS lists the project IDs that this may touch, separated by commas. It has no default.
// Without --confirm it only reads. It prints states and counts, never an address, an ID or a credential.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cert, deleteApp, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { FieldValue, Filter, getFirestore } from "firebase-admin/firestore";
import activation from "../functions/lib/access-tier-activation.js";
import principal from "../functions/lib/principal.js";

class Refused extends Error {}
export const refuse = (message) => {
  throw new Refused(message);
};
const isOwner = (profile) => principal.administrativeRoleFromUserDoc(profile, true) === "super_admin";

export async function readAccount(firestore, transaction, uid) {
  const users = firestore.collection("users");
  const [active, target, owners] = await Promise.all([
    activation.accessTierReadsActive(firestore, transaction),
    transaction.get(users.doc(uid)),
    transaction.get(
      users.where(Filter.or(Filter.where("role", "==", "super_admin"), Filter.where("accessTier", "==", "owner"))),
    ),
  ]);
  if (!active) refuse("staff levels are not active in this project");
  if (!target.exists) refuse("this sign-in has no staff account");
  const profile = target.data();
  if (profile.active !== undefined && profile.active !== true) refuse("the staff account is inactive");
  return {
    profile,
    ref: target.ref,
    otherOwners: owners.docs.filter((row) => row.id !== uid && isOwner(row.data())).length,
  };
}

export async function readSignIn(auth, email) {
  const user = await auth.getUserByEmail(email).catch((error) => {
    if (error?.code === "auth/user-not-found") return refuse("no sign-in has this address");
    throw error;
  });
  if (user.disabled) refuse("the sign-in is disabled");
  if (user.emailVerified !== true) refuse("the address is not verified");
  return user;
}

export async function restoreStaffOwner({ firestore, auth, email, confirm = false }) {
  const user = await readSignIn(auth, email);
  const before = await firestore.runTransaction(async (transaction) => {
    const { profile, ref, otherOwners } = await readAccount(firestore, transaction, user.uid);
    const changed = confirm && !isOwner(profile);
    if (changed) {
      const now = new Date();
      transaction.update(ref, {
        accessTier: "owner",
        role: null,
        grants: [],
        updatedAt: FieldValue.serverTimestamp(),
      });
      // The fields of adminLogEntry (functions/lib/audit.js), which loads the default Firebase app.
      transaction.set(firestore.collection("admin_logs").doc(), {
        actorUid: "system:restore-staff-owner",
        actorEmail: null,
        action: "staff.level.restore_owner",
        target: user.uid,
        before: {
          role: profile.role ?? null,
          grants: Array.isArray(profile.grants) ? profile.grants : [],
          ...(Object.hasOwn(profile, "accessTier") ? { accessTier: profile.accessTier } : {}),
        },
        after: { accessTier: "owner", role: null, grants: [] },
        source: "scripts/restore-staff-owner.mjs",
        timestamp: FieldValue.serverTimestamp(),
        at: now.toISOString(),
      });
    }
    return { level: profile.accessTier ?? null, otherOwners, changed };
  });
  const result = { before: before.level, otherActiveOwners: before.otherOwners, changed: before.changed };
  if (!confirm) return result;
  const stored = (await firestore.collection("users").doc(user.uid).get()).data();
  if (!isOwner(stored)) throw new Error("readback failed");
  return { ...result, after: stored.accessTier };
}

export function options(args, env = process.env) {
  const usage = "use --project <id> --email-file <path> [--confirm]";
  const permitted = (env.STAFF_RECOVERY_PROJECTS ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  const confirm = args.at(-1) === "--confirm";
  const [projectFlag, project, fileFlag, file, ...extra] = confirm ? args.slice(0, -1) : args;
  if (projectFlag !== "--project" || !project || fileFlag !== "--email-file" || !file || extra.length) refuse(usage);
  if (!permitted.length) refuse("set STAFF_RECOVERY_PROJECTS to the permitted project IDs");
  if (!permitted.includes(project)) refuse("STAFF_RECOVERY_PROJECTS does not list this project");
  if (env.FIRESTORE_EMULATOR_HOST || env.FIREBASE_AUTH_EMULATOR_HOST) refuse("unset the emulator variables");
  let email;
  try {
    email = readFileSync(file, "utf8").trim().toLowerCase();
  } catch {
    refuse("the address file could not be read");
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) refuse("the file must hold exactly one address");
  return { project, email, confirm };
}

// Runs one account change for scripts/set-agent-view-only.mjs too.
export async function runAccountCommand({ args, change, unchanged }) {
  try {
    const { project, email, confirm } = options(args);
    let key;
    try {
      key = JSON.parse(readFileSync(0, "utf8"));
    } catch {
      refuse("the service account JSON is required on stdin");
    }
    if (key.type !== "service_account" || key.project_id !== project) refuse("the credential is for another project");
    const app = initializeApp({ credential: cert(key), projectId: project }, "staff-account-command");
    try {
      const result = await change({ firestore: getFirestore(app), auth: getAuth(app), email, confirm });
      console.log(JSON.stringify({ project, ...result }));
      if (!confirm) console.log(`Nothing was changed. ${unchanged}`);
    } finally {
      await deleteApp(app);
    }
  } catch (error) {
    // A provider error can quote the address, so only its code is printed.
    const reason = error instanceof Refused ? error.message : `error ${error?.code ?? error?.name ?? "unknown"}`;
    console.error(`Stopped: ${reason}. Run without --confirm to see the present state.`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runAccountCommand({
    args: process.argv.slice(2),
    change: restoreStaffOwner,
    unchanged: "Add --confirm to set this account to Owner.",
  });
}
