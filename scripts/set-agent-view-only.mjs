#!/usr/bin/env node
// Marks one Viewer account as view-only for an agent, or removes the mark. A Viewer can still comment,
// report a bug and save a profile; the mark (token claim agentAccess "view") refuses that too.
// cms-api/src/view-only.ts and firestore.rules read the mark. A level change or a deactivation keeps it.
// Usage: <service-account JSON on stdin> | node scripts/set-agent-view-only.mjs mark|remove --project <id> --email-file <path> [--confirm]
// STAFF_RECOVERY_PROJECTS works as in restore-staff-owner.mjs. Without --confirm it only reads.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FieldValue } from "firebase-admin/firestore";
import authSync from "../functions/lib/staff-auth-sync.js";
import { readAccount, readSignIn, refuse, runAccountCommand } from "./restore-staff-owner.mjs";

const isViewOnly = (user) => user.customClaims?.agentAccess === "view";

export async function setAgentViewOnly({ firestore, auth, email, mark, confirm = false }) {
  const user = await readSignIn(auth, email);
  const { profile, ref } = await firestore.runTransaction((transaction) =>
    readAccount(firestore, transaction, user.uid),
  );
  // The mark stops all work, so it never goes on an account that does some.
  if (mark && profile.accessTier !== "viewer") refuse("only a Viewer account can be marked");
  const before = isViewOnly(user);
  const state = { level: profile.accessTier ?? null, viewOnlyBefore: before };
  // A repeated mark runs again in full, because an earlier run can stop before it ends the old sessions.
  if (!confirm || (!mark && !before)) return { ...state, changed: false };

  // The audit row comes first: no change is ever without one, and a run that stops can be repeated.
  // The fields of adminLogEntry (functions/lib/audit.js), which loads the default Firebase app.
  await firestore.collection("admin_logs").add({
    actorUid: "system:set-agent-view-only",
    actorEmail: null,
    action: mark ? "staff.agent_view_only.mark" : "staff.agent_view_only.remove",
    target: user.uid,
    before: { viewOnly: before },
    after: { viewOnly: mark },
    source: "scripts/set-agent-view-only.mjs",
    timestamp: FieldValue.serverTimestamp(),
    at: new Date().toISOString(),
  });
  // This call replaces every claim, so the others are carried over.
  const claims = { ...user.customClaims };
  if (mark) claims.agentAccess = "view";
  else delete claims.agentAccess;
  await auth.setCustomUserClaims(user.uid, claims);
  // A session from before the mark has no claim. End it, in Auth and in the staff record that the rules read.
  if (mark) await auth.revokeRefreshTokens(user.uid);
  const stored = await auth.getUser(user.uid);
  if (isViewOnly(stored) !== mark) throw new Error("readback failed");
  if (mark) {
    await firestore.runTransaction(async (transaction) => {
      const current = (await transaction.get(ref)).data();
      const tokensValidAfter = Math.max(current?.tokensValidAfter ?? 0, authSync.revocationSeconds(stored));
      transaction.update(ref, { tokensValidAfter, updatedAt: FieldValue.serverTimestamp() });
    });
  }
  return { ...state, changed: true, viewOnlyAfter: mark };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, ...args] = process.argv.slice(2);
  if (mode !== "mark" && mode !== "remove") {
    console.error("Stopped: start with mark or remove.");
    process.exitCode = 1;
  } else {
    await runAccountCommand({
      args,
      change: (input) => setAgentViewOnly({ ...input, mark: mode === "mark" }),
      unchanged: `Add --confirm to ${mode} view-only access.`,
    });
  }
}
