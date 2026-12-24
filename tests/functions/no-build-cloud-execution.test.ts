import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createRequire } from "node:module";
import { firebaseAdminRuntime } from "../../site/scripts/firebase-admin-runtime";
import { documents, operation, preparationPath, release, runtime, taskPath } from "../no-build-cloud-contract";
import cloudWork from "../../functions/lib/no-build-cloud-work.js";
import dueQueries from "../../functions/lib/no-build-cloud-due-queries.js";
const require = createRequire(import.meta.url);
const { wakeNoBuildCloud } = require("../../functions/no-build-cloud-wake.js");
let app: ReturnType<typeof firebaseAdminRuntime.initializeApp>;
let firestore: ReturnType<typeof firebaseAdminRuntime.getFirestore>;
beforeAll(() => {
  if (!/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? "") ||
      !["demo-njpbs", "demo-cloud3057-pr3"].includes(process.env.GCLOUD_PROJECT ?? "")) throw new Error("Dedicated demo emulator required");
  app = firebaseAdminRuntime.initializeApp({ projectId: "demo-cloud3057-pr3" }, "cloud-execution-test");
  firestore = firebaseAdminRuntime.getFirestore(app);
});
afterAll(async () => { if (app) await firebaseAdminRuntime.deleteApp(app); });
beforeEach(async () => {
  for (const name of ["system", "cmsPublishQueue", "cmsBackgroundOutputs"]) {
    await firestore.recursiveDelete(firestore.collection(name));
  }
  const batch = firestore.batch();
  for (const [path, data] of Object.entries(documents())) batch.set(firestore.doc(path), data);
  await batch.commit();
});
const work = () => cloudWork.readNoBuildCloudWork({ runtime, now: 1000, read: async path => (await firestore.doc(path).get()).data() ?? null,
  ...dueQueries.cloudDueQueries(firestore) });
it("reads durable due work and sleeps through bounded retry backoff and exhaustion", async () => {
  expect((await work()).maintenance).toBe(true);
  await firestore.doc(preparationPath).set({ runtime, status: "building", attempts: 1, nextAttemptAt: 1001 });
  expect((await work()).maintenance).toBe(false);
  await firestore.doc(preparationPath).update({ status: "verified" });
  expect((await work()).maintenance).toBe(true);
  await firestore.doc(taskPath).update({ status: "failed", attempts: 4, nextAttemptAt: null });
  expect((await work()).maintenance).toBe(false);
});
it.each(["missing", "invalid", "different-post"])("wakes an owned reserved Home removal after %s admission", async change => {
  // Isolate the Home reservation from unrelated accepted family work, which
  // now also drains after admission changes.
  await firestore.doc("cmsBackgroundOutputs/listings").delete();
  await firestore.doc("system/publicDeployment/noBuildPosts/current").update({ visible: false });
  await firestore.doc(`cmsPublishQueue/${operation}`).update({ homeFullBuild: { status: "reserved" } });
  const admission = firestore.doc("system/noBuildPostAdmission");
  if (change === "missing") await admission.delete();
  else await admission.update(change === "invalid" ? { schemaVersion: 99 } : { postId: "another-post" });
  expect(await work()).toEqual({ maintenance: true, reconcile: false });
  await firestore.doc(`cmsPublishQueue/${operation}`).update({ homeFullBuild: { status: "queued" } });
  expect(await work()).toEqual({ maintenance: false, reconcile: false });
});
it("delivers an authenticated hint from current durable control without changing accepted work", async () => {
  await firestore.doc("system/cmsPublicationRuntime").set({ schemaVersion: 1, phase: "ready", commitSha: release, serializerId: "cloudflare-publisher" });
  const wakeDatabase = { projectId: "njpbs-site", doc: firestore.doc.bind(firestore) }; // Still routed only to the dedicated emulator above.
  let attempts = 0;
  const before = (await firestore.doc(taskPath).get()).data();
  const fetchImpl = async (url: string, init: RequestInit) => {
    attempts++;
    expect(url).toBe("https://publisher-health.njpbs.org/wake");
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).get("x-publication-release")).toBe(release);
    expect(new Headers(init.headers).get("x-publication-target")).toBe("production");
    expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${"x".repeat(32)}`);
    return new Response(null, { status: 204 });
  };
  // The demo project cannot enable a production-bound packaged decision.
  // Inject only that public decision; durable control and emulator writes stay real.
  const getDeployment = () => ({ enabled: true, environment: "production" });
  await wakeNoBuildCloud({ firestore: wakeDatabase, environment: "production", getDeployment, fetchImpl, getToken: () => "x".repeat(32) });
  await wakeNoBuildCloud({ firestore: wakeDatabase, environment: "production", getDeployment, fetchImpl, getToken: () => "x".repeat(32) });
  expect(attempts).toBe(2);
  expect((await firestore.doc(taskPath).get()).data()).toEqual(before);
});
