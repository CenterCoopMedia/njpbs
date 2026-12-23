import { beforeEach, expect, it, vi } from "vitest";
import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import documents from "../../functions/lib/transaction-documents.js";
import transactions from "../../functions/lib/read-only-transaction.js";
import { clearEmulatorFirestore } from "../helpers/emulator-firestore.js";

const { oncePerDocument, readTogether } = documents;
const { runReadOnlyTransaction } = transactions;
const projectId = "demo-njpbs-transaction-documents";
if (!/^(127\.0\.0\.1|localhost):/.test(process.env.FIRESTORE_EMULATOR_HOST ?? ""))
  throw new Error("Use the local demo Firestore emulator.");
const db = getFirestore(initializeApp({ projectId }, projectId));

beforeEach(async () => {
  await clearEmulatorFirestore(
    `http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${projectId}/databases/(default)/documents`,
    { method: "DELETE" },
  );
  await db.doc("rows/a").set({ value: "a" });
  await db.doc("rows/b").set({ value: "b" });
});

it("reads each document once, in the requested order, and leaves queries to the transaction", async () => {
  await runReadOnlyTransaction(db, async (transaction) => {
    const asked = [];
    const observed = new Proxy(transaction, { get(target, key) {
      const value = Reflect.get(target, key, target);
      return key !== "getAll" ? value : (...refs) => { asked.push(refs.map((ref) => ref.path)); return value(...refs); };
    } });
    const reader = oncePerDocument(observed);
    const [a, missing] = [db.doc("rows/a"), db.doc("rows/missing")];
    await readTogether(reader, [a, missing]);
    const rows = await reader.getAll(db.doc("rows/b"), a, missing, a);
    expect(rows.map((row) => row.data()?.value)).toEqual(["b", "a", undefined, "a"]);
    expect(rows[2].exists).toBe(false);
    expect((await reader.get(a)).data()).toEqual({ value: "a" });
    expect(asked).toEqual([["rows/a", "rows/missing"], ["rows/b"]]);
    expect((await reader.get(db.collection("rows"))).size).toBe(2);
    // A caller that changes its copy does not change the next reader's copy.
    rows[1].data().value = "changed";
    expect((await reader.get(a)).data()).toEqual({ value: "a" });
  });
});

it("gives a failed read to every reader of that document", async () => {
  await runReadOnlyTransaction(db, async (transaction) => {
    const getAll = vi.fn().mockRejectedValue(new Error("Firestore unavailable"));
    const reader = oncePerDocument(new Proxy(transaction, { get: (target, key) =>
      key === "getAll" ? getAll : Reflect.get(target, key, target) }));
    await expect(readTogether(reader, [db.doc("rows/a")])).rejects.toThrow("Firestore unavailable");
    await expect(reader.get(db.doc("rows/a"))).rejects.toThrow("Firestore unavailable");
  });
});
