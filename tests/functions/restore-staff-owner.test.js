import { clearEmulatorFirestore, isolatedFirestore } from "../helpers/emulator-firestore.js";
import { beforeEach, describe, expect, it } from "vitest";
import { options, restoreStaffOwner } from "../../scripts/restore-staff-owner.mjs";

const host = process.env.FIRESTORE_EMULATOR_HOST;
const db = isolatedFirestore("restore-staff-owner.test.js");
const identities = {
  "editor@example.org": { uid: "editor", emailVerified: true, disabled: false },
  "gone@example.org": { uid: "gone", emailVerified: true, disabled: false },
  "disabled@example.org": { uid: "editor", emailVerified: true, disabled: true },
  "unverified@example.org": { uid: "editor", emailVerified: false, disabled: false },
  "reader@example.org": { uid: "no-staff-account", emailVerified: true, disabled: false },
};
const auth = {
  async getUserByEmail(email) {
    if (!identities[email]) throw Object.assign(new Error("missing"), { code: "auth/user-not-found" });
    return identities[email];
  },
};
const restore = (email, confirm) => restoreStaffOwner({ firestore: db, auth, email, confirm });
const users = async () => Object.fromEntries((await db.collection("users").get()).docs.map((row) => [row.id, row.data()]));
const audit = async () => (await db.collection("admin_logs").get()).docs.map((row) => row.data());

beforeEach(async () => {
  await clearEmulatorFirestore(`http://${host}/emulator/v1/projects/demo-njpbs/databases/(default)/documents`, { method: "DELETE" }, db);
  await db.doc("system/staffAccessActivation").set({ schema: 1, state: "active", cleanScan: true });
  await db.doc("users/editor").set({ accessTier: "editor", active: true, displayName: "Kept" });
  await db.doc("users/other").set({ accessTier: "owner", active: true });
  await db.doc("users/gone").set({ active: false });
});

describe("Owner recovery", () => {
  it("takes the permitted projects from the environment only", () => {
    const args = ["--project", "demo-one", "--email-file", "/nonexistent"];
    expect(() => options(args, {})).toThrow("set STAFF_RECOVERY_PROJECTS");
    expect(() => options(args, { STAFF_RECOVERY_PROJECTS: "demo-two" })).toThrow("does not list this project");
    // A listed project goes on to the next check.
    expect(() => options(args, { STAFF_RECOVERY_PROJECTS: "demo-two, demo-one" })).toThrow("address file could not be read");
  });

  it("reads without a change, then sets one account to Owner with one audit row", async () => {
    const before = await users();
    expect(await restore("editor@example.org")).toEqual({ before: "editor", otherActiveOwners: 1, changed: false });
    expect(await users()).toEqual(before);
    expect(await audit()).toEqual([]);

    expect(await restore("editor@example.org", true)).toEqual({ before: "editor", otherActiveOwners: 1, changed: true, after: "owner" });
    const after = await users();
    expect(after.editor).toMatchObject({ accessTier: "owner", active: true, displayName: "Kept" });
    expect({ ...after, editor: null }).toEqual({ ...before, editor: null });
    expect(await audit()).toMatchObject([{ action: "staff.level.restore_owner", target: "editor", before: { accessTier: "editor" } }]);

    expect(await restore("editor@example.org", true)).toMatchObject({ before: "owner", changed: false, after: "owner" });
    expect(await audit()).toHaveLength(1);
  });

  it.each([
    ["missing@example.org", "no sign-in"],
    ["disabled@example.org", "disabled"],
    ["unverified@example.org", "not verified"],
    ["reader@example.org", "no staff account"],
    ["gone@example.org", "inactive"],
  ])("refuses %s and changes nothing", async (email, reason) => {
    const before = await users();
    await expect(restore(email, true)).rejects.toThrow(reason);
    expect(await users()).toEqual(before);
  });

  it("refuses while staff levels are not active", async () => {
    await db.doc("system/staffAccessActivation").delete();
    await expect(restore("editor@example.org", true)).rejects.toThrow("not active");
  });
});
