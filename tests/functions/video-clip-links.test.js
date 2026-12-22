import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { clearEmulatorFirestore, isolatedFirestore } from "../helpers/emulator-firestore.js";
import sourceMedia from "../../functions/source-media.js";
import contract from "../../functions/lib/source-media-contract.js";
import links from "../../functions/lib/video-clip-links.js";

const source = { id: "video-library", prefix: "objects/", access: "active_staff", writable: true, enabled: true };
const version = contract.sourceMediaFileVersion("original-v1");
let db;

const video = (overrides = {}) => ({
  sourceId: source.id, lifecycle: "active", name: "Council meeting", originalName: "council.mp4", nameSort: "council meeting",
  updatedAtSort: "2026-12-20T15:00:00.000Z", mimeType: "video/mp4", kind: "video", sizeBytes: 1000, preview: "browser",
  rightsStatus: "pending", tags: [], version: 1, objectKey: "objects/council.mp4", objectVersionId: "original-v1", ...overrides,
});
const clip = (name, inMs, overrides = {}) => video({
  name, objectKey: `objects/${name.replaceAll(" ", "-")}.mp4`, objectVersionId: `${name}-v1`,
  parentSource: { sourceId: source.id, assetId: "parent", fileVersion: version, inMs, outMs: inMs + 5000 }, ...overrides,
});
const save = (records) => Promise.all(Object.entries(records).map(([id, data]) => db.doc(`mediaSourceAssets/${id}`).set(data)));

async function read(body, deps = {}) {
  const res = { statusCode: null, set() {}, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } };
  await sourceMedia.createCmsListSourceMediaHandler({
    firestore: db, requirePrincipalFn: async () => ({ uid: "staff" }), registryFn: () => new Map([[source.id, source]]),
    authorizeFn: async () => true, createReadFn: async (_source, asset) => ({ assetId: asset.id, url: `https://signed.example/${asset.id}`, expiresAt: "2026-12-22T15:05:00.000Z" }),
    log: { error: vi.fn(), warn: vi.fn() }, ...deps,
  })({ method: "POST", body, headers: { "content-type": "application/json" }, rawBody: Buffer.from(JSON.stringify(body)) }, res);
  return res;
}
const linksOf = (assetId, deps) => read({ sourceId: source.id, assetId, clipLinks: true }, deps);

beforeAll(() => { db = isolatedFirestore("video-clip-links.test.js"); });
beforeEach(() => clearEmulatorFirestore(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/demo-njpbs/databases/(default)/documents`, { method: "DELETE" }, db));

it("lists the clips of a video in the order of their ranges and leaves out clips staff cannot open", async () => {
  await save({
    parent: video(), late: clip("Vote", 60_000), early: clip("Opening", 1000),
    deleted: clip("Deleted", 2000, { lifecycle: "tombstoned" }), outside: clip("Outside", 3000, { objectKey: "other/outside.mp4" }),
    other: clip("Other video", 4000, { parentSource: { sourceId: source.id, assetId: "another", fileVersion: version, inMs: 0, outMs: 5000 } }),
  });
  const { statusCode, body } = await linksOf("parent");
  expect(statusCode).toBe(200);
  expect(body).toEqual({
    success: true, original: null, more: false, posters: [],
    clips: [
      { id: "early", name: "Opening", inMs: 1000, outMs: 6000, earlierFile: false },
      { id: "late", name: "Vote", inMs: 60_000, outMs: 65_000, earlierFile: false },
    ],
  });
});

it("says on both sides when the original's file was replaced after the clip was saved", async () => {
  await save({ parent: video({ objectVersionId: "original-v2" }), old: clip("Opening", 1000),
    current: clip("Vote", 60_000, { parentSource: { ...clip("Vote", 60_000).parentSource, fileVersion: contract.sourceMediaFileVersion("original-v2") } }),
    unversioned: clip("Edited story", 0, { parentSource: { sourceId: source.id, assetId: "parent" } }) });
  expect((await linksOf("parent")).body.clips).toEqual([
    { id: "unversioned", name: "Edited story", earlierFile: false },
    expect.objectContaining({ id: "old", earlierFile: true }),
    expect.objectContaining({ id: "current", earlierFile: false }),
  ]);
  expect((await linksOf("old")).body).toMatchObject({ clips: [], original: { id: "parent", name: "Council meeting", inMs: 1000, outMs: 6000, earlierFile: true } });
  expect((await linksOf("current")).body.original.earlierFile).toBe(false);
});

it("names no original after it leaves the library", async () => {
  await save({ parent: video({ lifecycle: "tombstoned" }), saved: clip("Opening", 1000) });
  expect((await linksOf("saved")).body).toMatchObject({ original: null, clips: [] });
  expect((await linksOf("parent")).statusCode).toBe(404);
  expect((await linksOf("missing")).statusCode).toBe(404);
});

it("says when a video has more clips than the list holds", async () => {
  await save({ parent: video(), ...Object.fromEntries(Array.from({ length: links.MAX_LISTED_CLIPS + 1 }, (_, index) => [`clip-${index}`, clip(`Clip ${index}`, index * 1000)])) });
  const { body } = await linksOf("parent");
  expect(body.clips).toHaveLength(links.MAX_LISTED_CLIPS);
  expect(body.more).toBe(true);

  // Clips in the recycle bin take no place in the list.
  await Promise.all(Array.from({ length: links.MAX_LISTED_CLIPS }, (_, index) => db.doc(`mediaSourceAssets/clip-${index}`).update({ lifecycle: "tombstoned" })));
  const kept = (await linksOf("parent")).body;
  expect(kept.clips.map(({ id }) => id)).toEqual([`clip-${links.MAX_LISTED_CLIPS}`]);
  expect(kept.more).toBe(false);
});

it("checks access first and refuses list options beside the clip links", async () => {
  await save({ parent: video() });
  const denied = Object.assign(new Error("Media source access denied"), { status: 403 });
  expect((await linksOf("parent", { authorizeFn: async () => { throw denied; } })).statusCode).toBe(403);
  for (const body of [{ sourceId: source.id, clipLinks: true }, { sourceId: source.id, assetId: "parent", clipLinks: false },
    { sourceId: source.id, assetId: "parent", clipLinks: true, limit: 5 }, { sourceId: source.id, assetId: "../parent", clipLinks: true }]) {
    expect((await read(body)).statusCode).toBe(400);
  }
});
