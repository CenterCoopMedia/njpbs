import { createRequire } from "node:module";
import type { Firestore } from "firebase-admin/firestore";
import { beforeAll, beforeEach, expect, it } from "vitest";
import { clearEmulatorFirestore, isolatedFirestore } from "../helpers/emulator-firestore.js";

const requireModule = createRequire(import.meta.url);
const { assertMediaLifecycleDeploymentFence, assertMediaPublicationReady, PublicDeploymentFenceError } =
  requireModule("../../functions/lib/public-deployment-pointer.js");
const { assertPublishedMediaSafe } = requireModule("../../functions/lib/published-media-safety.js");

let db: Firestore;
const POINTER = { schemaVersion: 1, mediaLifecycleReady: true, state: "idle", activeGeneration: 7,
  activeDeploymentId: "44444444-4444-4444-8444-444444444444", activeCommitSha: "b".repeat(40),
  lastReservedGeneration: 7, newestEligibleGeneration: 7, newestEligibleBuildBatchId: "cms-active" };
const ACTIVE = { generation: 7, deploymentId: POINTER.activeDeploymentId, commitSha: POINTER.activeCommitSha };
const fence = (pointer: Record<string, unknown> = POINTER) => assertMediaPublicationReady(pointer);

beforeAll(() => { db = isolatedFirestore("publishing-media-fence.test.ts") as unknown as Firestore; });
beforeEach(async () => {
  await clearEmulatorFirestore(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/demo-njpbs/databases/(default)/documents`,
    { method: "DELETE" }, db);
});

// Publishing needs media lifecycle on, not an idle release pipeline (#1001).
it("stays open for publishing while a release is reserved, staged or failed with its generation eligible", () => {
  expect(fence()).toMatchObject({ activeGeneration: 7 });
  expect(fence({ ...POINTER, lastReservedGeneration: 9 })).toMatchObject({ activeGeneration: 7 });
  expect(fence({ ...POINTER, lastReservedGeneration: 8, newestEligibleGeneration: 8, newestEligibleBuildBatchId: "cms-8" }))
    .toMatchObject({ activeGeneration: 7 });
});

it("closes for publishing only while media lifecycle is off or the pointer is unreadable", () => {
  expect(() => fence({ ...POINTER, mediaLifecycleReady: false })).toThrow(PublicDeploymentFenceError);
  expect(() => fence({ ...POINTER, activeGeneration: 0, lastReservedGeneration: 0, newestEligibleGeneration: 0 }))
    .toThrow(PublicDeploymentFenceError);
  expect(() => fence({ schemaVersion: 1 })).toThrow(PublicDeploymentFenceError);
  // A converted schema-two root is read-only compatibility, never admission.
  expect(() => fence({ ...POINTER, schemaVersion: 2 })).toThrow(PublicDeploymentFenceError);
});

it("keeps the strict fence that tombstone and purge use while a release is in flight", () => {
  expect(assertMediaLifecycleDeploymentFence(POINTER)).toEqual(ACTIVE);
  expect(() => assertMediaLifecycleDeploymentFence({ ...POINTER, lastReservedGeneration: 8 })).toThrow(PublicDeploymentFenceError);
  expect(() => assertMediaLifecycleDeploymentFence({ ...POINTER, lastReservedGeneration: 8, newestEligibleGeneration: 8,
    newestEligibleBuildBatchId: "cms-8" })).toThrow(PublicDeploymentFenceError);
});

it("lets the site-wide check before every publish pass while a release is in flight", async () => {
  await db.doc("system/publicDeployment").set({ ...POINTER, lastReservedGeneration: 8 });
  await db.doc("system/publicDeployment/buildBatches/cms-8").set({ buildBatchId: "cms-8", generation: 8, status: "reserved" });
  await db.doc("media_assets/upload-one").set({ lifecycle: "active", source: "upload", mimeType: "image/webp", width: 1600, height: 900,
    url: "https://media.njpbs.org/cms-media/news/upload-one/hash.webp", altText: "Studio" });
  await db.doc("media_assets_public/upload-one").set({ url: "https://media.njpbs.org/cms-media/news/upload-one/hash.webp", altText: "Studio",
    mimeType: "image/webp", width: 1600, height: 900 });
  await db.doc("cmsPosts/image-post").set({ status: "published", publishAt: "2026-11-01T12:00:00.000Z",
    published: { metadata: { type: "post", heroImage: "upload-one" }, sourceVersion: 1, blocks: [] } });
  await expect(assertPublishedMediaSafe({ firestore: db })).resolves.toMatchObject({ assetCount: 1 });
  await db.doc("system/publicDeployment").set({ ...POINTER, mediaLifecycleReady: false });
  await expect(assertPublishedMediaSafe({ firestore: db })).rejects.toThrow(/upload-one cannot enter public content/);
});
