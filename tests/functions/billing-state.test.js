import admin from "../helpers/firebase-admin.js";
import { beforeAll, afterEach, describe, expect, it } from "vitest";
import billingState from "../../functions/lib/billing-state.js";

const { assertBillingEnabled, BILLING_DOC_PATH } = billingState;

let db;

beforeAll(() => {
  if (!admin.apps.length) {
    admin.initializeApp({ projectId: "demo-njpbs" });
  }
  db = admin.firestore();
});

afterEach(async () => {
  await db.doc(BILLING_DOC_PATH).delete();
});

describe("assertBillingEnabled", () => {
  it("throws a failed-precondition error when disabled is true", async () => {
    await db.doc(BILLING_DOC_PATH).set({
      disabled: true,
      reason: "spend limit reached",
    });

    await expect(assertBillingEnabled(db)).rejects.toMatchObject({
      code: "failed-precondition",
    });
  });

  it("resolves true when disabled is false", async () => {
    await db.doc(BILLING_DOC_PATH).set({ disabled: false });

    await expect(assertBillingEnabled(db)).resolves.toBe(true);
  });

  it("resolves true when the billing doc is absent", async () => {
    await db.doc(BILLING_DOC_PATH).delete();

    await expect(assertBillingEnabled(db)).resolves.toBe(true);
  });
});
