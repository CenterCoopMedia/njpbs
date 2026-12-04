import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getFirestore, Timestamp, type Firestore } from "firebase-admin/firestore";
import serving from "../../functions/lib/public-release-serving.js";
import { releasePair, releaseSelector } from "../helpers/private-public-release-pair.js";
const other = releasePair("b", "b".repeat(40));
let app: ReturnType<typeof initializeApp>, db: Firestore;
beforeAll(() => {
  if (!/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? "")) throw new Error("Use a loopback Firestore emulator");
  app = initializeApp({ projectId: "demo-layer4-serving" }, "layer4-serving"); db = getFirestore(app);
});
afterAll(async () => { await deleteApp(app); });
beforeEach(async () => { await db.recursiveDelete(db.collection("system")); });
it("strips stored Timestamp metadata from the committed selector", async () => {
  const old = releaseSelector(), current = { ...old, epoch: 2, activeCommitSha: other.commitSha, selectedPair: old.recoveryPair,
    recoveryPair: old.selectedPair, switchOperationId: "switch-two", contentHead: { ...old.contentHead, pairId: other.pairId } };
  await db.doc("system/publicDeployment").set({ ...current, updatedAt: Timestamp.fromMillis(1_800_000_000_000) });
  const fresh = await serving.readPublicReleaseSelector({ firestore: db, environment: "development" });
  expect(fresh.selector).toEqual(current); expect("updatedAt" in fresh.selector).toBe(false);
});
