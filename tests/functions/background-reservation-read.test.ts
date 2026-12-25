import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { firebaseAdminRuntime } from "../../site/scripts/firebase-admin-runtime";
import { readPublicArtifactContentFromDatabase } from "../../site/src/lib/cms-loader";
import { clearEmulatorFirestore } from "../helpers/emulator-firestore.js";

const commitSha = "a".repeat(40);
const operationId = "11111111111111111111";
const contextDigest = "b".repeat(64);
const buildBatchId = `post-background-${operationId}-${contextDigest}`;
let app: ReturnType<typeof firebaseAdminRuntime.initializeApp>;
let firestore: ReturnType<typeof firebaseAdminRuntime.getFirestore>;
let cutoffAt: InstanceType<typeof firebaseAdminRuntime.Timestamp>;
let reservation: Record<string, unknown>;

beforeAll(() => {
  if (!/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? "") || !/^demo-njpbs(?:-[a-z0-9-]+)?$/.test(process.env.GCLOUD_PROJECT ?? "")) {
    throw new Error("Use a local demo Firestore emulator");
  }
  app = firebaseAdminRuntime.initializeApp({ projectId: process.env.GCLOUD_PROJECT ?? "demo-njpbs" }, "background-retained-cutoff");
  firestore = firebaseAdminRuntime.getFirestore(app);
});
afterAll(async () => { if (app) await firebaseAdminRuntime.deleteApp(app); });
beforeEach(async () => {
  await clearEmulatorFirestore(
    `http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${firestore.projectId}/databases/(default)/documents`,
    { method: "DELETE" }, firestore,
  );
  const created = await firestore.doc("cmsPages/home").set({ title: "Retained source", status: "draft", version: 7, blocks: [] });
  cutoffAt = created.writeTime;
  reservation = { schemaVersion: 1, buildBatchId, generation: 279, commitSha, status: "reserved",
    reservedAgainstGeneration: 278, reservedAgainstDeploymentId: "generation-278", reservedAgainstCommitSha: commitSha,
    cutoffAt, reservedAt: cutoffAt };
  await firestore.doc(`cmsPublishQueue/${operationId}/backgroundPreparation/${contextDigest}`).set({
    schemaVersion: 1, contextDigest, status: "building", reservation,
  });
});
const readBackground = (ageMillis: number) => readPublicArtifactContentFromDatabase(firestore as never,
  { buildBatchId, commitSha, batchMode: "background" }, new Date(cutoffAt.toMillis() + ageMillis));

it.each([60_001, 10 * 60_000, 60 * 60_000])("reads the same background reservation at wall-clock age %i ms", async age => {
  const read = await readBackground(age);
  expect(read.reservation.cutoffAt).toEqual(cutoffAt);
  expect(read.reservation).toMatchObject({ buildBatchId, generation: 279, commitSha });
  expect(read.pages).toEqual([{ id: "home", title: "Retained source", status: "draft", version: 7, blocks: [] }]);
  const retained = (await firestore.doc(`cmsPublishQueue/${operationId}/backgroundPreparation/${contextDigest}`).get()).data()!;
  expect(retained.reservation.cutoffAt.isEqual(cutoffAt)).toBe(true);
});

it("reads the small files of a photo from its library record, and nothing else of that record", async () => {
  const hash = "e".repeat(64), folder = "https://media.njpbs.org/cms-media/general/photo";
  const photo = { url: `${folder}/${hash}.webp`, mimeType: "image/webp", width: 1920, height: 1080, altText: "" };
  const thumbnails = [{ url: `${folder}/thumbs/${hash}-w480.webp`, width: 480, height: 270 }];
  await firestore.doc("media_assets_public/photo").set(photo);
  await firestore.doc("media_assets/photo").set({ ...photo, animated: false, thumbnails, note: "Private note" });
  const publishedAt = "2026-08-14T19:00:00.000Z";
  const saved = await firestore.doc("cmsPosts/story").set({ status: "published", publishAt: publishedAt, published: { blocks: [], publishedAt,
    publishedBy: "editor", sourceVersion: 1, metadata: { type: "post", title: "Story", slug: "story", locale: "en", tags: [], credits: [],
      editorialDateSource: "firstPublish", firstPublishedAt: publishedAt, heroImage: "photo", heroImageAlt: "A photo" } } });
  await firestore.doc(`cmsPublishQueue/${operationId}/backgroundPreparation/${contextDigest}`).update({ "reservation.cutoffAt": saved.writeTime,
    "reservation.reservedAt": saved.writeTime });
  expect((await readBackground(60_001)).assets).toEqual([{ id: "photo", ...photo, thumbnails }]);
});

it("refuses an expired or future background cutoff", async () => {
  await expect(readBackground(60 * 60_000 + 1)).rejects.toThrow("cutoff is stale");
  await expect(readBackground(-1)).rejects.toThrow("cutoff is in the future");
});

it("keeps the normal code-build reservation freshness limit at 60 seconds", async () => {
  const codeBuildId = "retained-cutoff-code-control";
  await firestore.doc(`system/publicDeployment/buildBatches/${codeBuildId}`).set({ ...reservation, buildBatchId: codeBuildId });
  await expect(readPublicArtifactContentFromDatabase(firestore as never,
    { buildBatchId: codeBuildId, commitSha }, new Date(cutoffAt.toMillis() + 60_001))).rejects.toThrow("cutoff is stale");
  const fresh = await readPublicArtifactContentFromDatabase(firestore as never,
    { buildBatchId: codeBuildId, commitSha }, new Date(cutoffAt.toMillis() + 60_000));
  expect(fresh.reservation.cutoffAt).toEqual(cutoffAt);
});

it("retains the source, batch and preparation identity checks for the longer window", async () => {
  const preparation = firestore.doc(`cmsPublishQueue/${operationId}/backgroundPreparation/${contextDigest}`);
  await preparation.update({ "reservation.commitSha": "c".repeat(40) });
  await expect(readBackground(120_000)).rejects.toThrow("reservation is unavailable");
  await preparation.update({ "reservation.commitSha": commitSha, "reservation.buildBatchId": "other-batch" });
  await expect(readBackground(120_000)).rejects.toThrow("build batch is invalid");
  await preparation.update({ "reservation.buildBatchId": buildBatchId, contextDigest: "d".repeat(64) });
  await expect(readBackground(120_000)).rejects.toThrow("reservation is unavailable");
});
