import { clearEmulatorFirestore, isolatedFirestore } from "../helpers/emulator-firestore.js";
import { createRequire } from "node:module";
import { beforeEach, describe, expect, it } from "vitest";
import { setAgentViewOnly } from "../../scripts/set-agent-view-only.mjs";

const require = createRequire(import.meta.url);
const { syncStaffAuth } = require("../../functions/lib/staff-auth-sync.js");
const { admin } = require("../../functions/lib/firebase.js");

const host = process.env.FIRESTORE_EMULATOR_HOST;
const db = isolatedFirestore("set-agent-view-only.test.js");
const auth = admin.auth();
const email = "agent-view@example.org";
let uid;
const run = (mark, confirm) => setAgentViewOnly({ firestore: db, auth, email, mark, confirm });
const claims = async () => (await auth.getUser(uid)).customClaims ?? {};
const profile = async () => (await db.doc(`users/${uid}`).get()).data();
const audit = async () => (await db.collection("admin_logs").get()).docs.map((row) => row.data());

beforeEach(async () => {
  await clearEmulatorFirestore(`http://${host}/emulator/v1/projects/demo-njpbs/databases/(default)/documents`, { method: "DELETE" }, db);
  const old = await auth.getUserByEmail(email).catch(() => null);
  if (old) await auth.deleteUser(old.uid);
  ({ uid } = await auth.createUser({ email, emailVerified: true }));
  await auth.setCustomUserClaims(uid, { other: "kept" });
  await db.doc("system/staffAccessActivation").set({ schema: 1, state: "active", cleanScan: true });
  await db.doc(`users/${uid}`).set({ accessTier: "viewer", active: true });
});

describe("view-only mark", () => {
  it("only reads without --confirm", async () => {
    const before = await profile();
    expect(await run(true)).toEqual({ level: "viewer", viewOnlyBefore: false, changed: false });
    expect(await claims()).toEqual({ other: "kept" });
    expect(await profile()).toEqual(before);
    expect(await audit()).toEqual([]);
  });

  it("marks the account, ends its old sessions, and removes only the mark", async () => {
    const startedAt = Math.floor(Date.now() / 1000);
    expect(await run(true, true)).toEqual({ level: "viewer", viewOnlyBefore: false, changed: true, viewOnlyAfter: true });
    expect(await claims()).toEqual({ other: "kept", agentAccess: "view" });
    const marked = await profile();
    expect(marked).toMatchObject({ accessTier: "viewer", active: true });
    expect(marked.tokensValidAfter).toBeGreaterThanOrEqual(startedAt);

    expect(await run(false, true)).toMatchObject({ viewOnlyBefore: true, changed: true, viewOnlyAfter: false });
    expect(await claims()).toEqual({ other: "kept" });
    expect(await run(false, true)).toMatchObject({ viewOnlyBefore: false, changed: false });
    expect((await audit()).map((row) => row.action).sort()).toEqual(["staff.agent_view_only.mark", "staff.agent_view_only.remove"]);
  });

  it.each([true, false])("writes the audit row before the claim changes, and a repeat completes (mark: %s)", async (mark) => {
    if (!mark) await auth.setCustomUserClaims(uid, { other: "kept", agentAccess: "view" });
    const before = await claims();
    const change = (parts) => setAgentViewOnly({ firestore: db, auth, email, mark, confirm: true, ...parts });
    const noAudit = { collection: (name) => (name === "admin_logs" ? { add: async () => { throw new Error("down"); } } : db.collection(name)), doc: (path) => db.doc(path), runTransaction: (run) => db.runTransaction(run) };
    await expect(change({ firestore: noAudit })).rejects.toThrow("down");
    expect(await claims()).toEqual(before);

    const authDown = Object.assign(Object.create(auth), { setCustomUserClaims: async () => { throw new Error("auth down"); } });
    await expect(change({ auth: authDown })).rejects.toThrow("auth down");
    expect(await audit()).toHaveLength(1);
    expect(await change()).toMatchObject({ changed: true, viewOnlyAfter: mark });
    expect(await claims()).toEqual(mark ? { other: "kept", agentAccess: "view" } : { other: "kept" });
  });

  it("keeps the mark through a level change, a deactivation and a reactivation", async () => {
    await run(true, true);
    for (const state of [{ accessTier: "editor" }, { active: false }, { active: true }]) {
      await db.doc(`users/${uid}`).update(state);
      await syncStaffAuth({ firestore: db, authClient: auth, uid, now: () => new Date() });
      expect(await claims()).toEqual({ other: "kept", agentAccess: "view" });
    }
    // The mark can still be removed from an account whose level was raised.
    expect(await run(false, true)).toMatchObject({ level: "editor", viewOnlyAfter: false });
  });

  it.each(["contributor", "editor", "publisher", "admin", "owner"])("refuses to mark a %s", async (accessTier) => {
    await db.doc(`users/${uid}`).update({ accessTier });
    await expect(run(true, true)).rejects.toThrow("only a Viewer");
    expect(await claims()).toEqual({ other: "kept" });
  });
});
