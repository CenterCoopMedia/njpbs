import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { assertFails, assertSucceeds, initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { doc, getDoc, serverTimestamp, setDoc, updateDoc } from "firebase/firestore";

const rules = readFileSync(new URL("../../firestore.rules", import.meta.url), "utf8");
// The rules refuse a session 60 days after auth_time, so fixtures sign in recently.
const recentAuthTime = Math.floor(Date.now() / 1000) - 3600;
const pin = "a".repeat(64);

let environment;
const database = (uid, claims = {}) =>
  environment.authenticatedContext(uid, { auth_time: recentAuthTime, email_verified: true, ...claims }).firestore();
const lock = {
  surfaceKey: "cmsPosts:post-1", contentCollection: "cmsPosts", contentId: "post-1", ownerId: "editor", ownerName: "Editor",
  sessionId: "session-0123456789-abcdef", acquiredAt: serverTimestamp(), heartbeatAt: serverTimestamp(),
};

// Cold rules initialization can exceed the default 10 s on loaded CI.
beforeAll(async () => {
  environment = await initializeTestEnvironment({ projectId: "demo-view-only", firestore: {
    host: "127.0.0.1", port: Number(process.env.FIRESTORE_EMULATOR_HOST?.split(":").at(-1) ?? 8080), rules,
  } });
}, 20_000);
afterAll(async () => { await environment?.cleanup(); });
beforeEach(async () => {
  await environment.clearFirestore();
  await environment.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await setDoc(doc(db, "system/staffAccessActivation"), { schema: 1, state: "active", cleanScan: true });
    await setDoc(doc(db, "users/viewer"), { accessTier: "viewer" });
    await setDoc(doc(db, "users/editor"), { accessTier: "editor" });
    await setDoc(doc(db, "cmsPosts/post-1"), { createdBy: "editor" });
  });
});

const writes = {
  "a profile field": ["viewer", client => updateDoc(doc(client, "users/viewer"), { displayName: "New" })],
  "a preference": ["viewer", client => updateDoc(doc(client, "users/viewer"), { "preferences.homeShortcuts": ["media"] })],
  "a collection pin": ["viewer", client => setDoc(doc(client, "mediaCollectionPins/viewer"), { version: 1, ids: [pin] })],
  // The mark still holds when somebody raises the account's level.
  "an editing lock": ["editor", client => setDoc(doc(client, "cmsEditorLocks/cmsPosts:post-1"), lock)],
};

describe("view-only agent accounts", () => {
  it.each(Object.entries(writes))("refuses %s with the mark, and keeps it for every other account", async (_name, [uid, write]) => {
    await assertFails(write(database(uid, { agentAccess: "view" })));
    await assertSucceeds(write(database(uid)));
  });

  it.each([null, "", "View", "edit", true, ["view"], { view: true }])("treats the claim value %j as a normal account", async agentAccess => {
    await assertSucceeds(writes["a profile field"][1](database("viewer", { agentAccess })));
  });

  it("refuses to change a stored pin list or a held editing lock", async () => {
    await assertSucceeds(writes["a collection pin"][1](database("viewer")));
    await assertSucceeds(writes["an editing lock"][1](database("editor")));
    const heartbeat = client => updateDoc(doc(client, "cmsEditorLocks/cmsPosts:post-1"), { heartbeatAt: serverTimestamp() });
    await assertFails(updateDoc(doc(database("viewer", { agentAccess: "view" }), "mediaCollectionPins/viewer"), { ids: [] }));
    await assertFails(heartbeat(database("editor", { agentAccess: "view" })));
    await assertSucceeds(heartbeat(database("editor")));
  });

  it("keeps the reads of a Viewer", async () => {
    const client = database("viewer", { agentAccess: "view" });
    await assertSucceeds(getDoc(doc(client, "users/viewer")));
    await assertSucceeds(getDoc(doc(client, "mediaCollectionPins/viewer")));
  });

  it("has the check on every rule that admits a browser write", () => {
    const source = rules.replace(/\/\/.*$/gm, "");
    const admitting = [...source.matchAll(/allow ([^:;]+):\s*if\s+([^;]+);/g)]
      .filter(([, methods, condition]) => /create|update|delete|write/.test(methods) && condition.trim() !== "false");
    expect(admitting.length).toBe(4);
    for (const [rule] of admitting) expect(rule).toMatch(/if (isOwner\(userId\) && )?mayWrite\(\) && /);
    // An allow without a condition admits everyone.
    expect(source).not.toMatch(/allow [^:;]+;/);
  });
});
