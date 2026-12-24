// @vitest-environment node
import { createHash } from "node:crypto";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const storageModule = createRequire(import.meta.url)("../../functions/lib/post-background-storage.js");
const hash = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
const family = "post-background-v1/search/11111111-1111-4111-8111-111111111111";
const indexPath = "/search/meaning-index.json";
const indexKey = `${family}/${hash(indexPath)}`;
const index = Buffer.from('{"version":1}');
let dist: string;
let log: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  dist = await mkdtemp(path.join(tmpdir(), "seed-vectors-"));
  log = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dist, { recursive: true, force: true });
});

async function seed(receipt: object | null, objects: Map<string, Buffer>) {
  const buckets: string[] = [];
  vi.spyOn(storageModule, "createPostBackgroundStorage").mockImplementation(((bucket: string) => {
    buckets.push(bucket);
    return {
      get: async (key: string) => {
        const bytes = objects.get(key);
        if (!bytes) throw new Error("absent");
        return bytes;
      },
    };
  }) as never);
  vi.resetModules();
  const { seedSearchVectors } = await import("../scripts/seed-search-vectors");
  const state = receipt && { status: "failed", lastGood: { after: null, receipt } };
  const firestore = { doc: () => ({ get: async () => ({ data: () => state ?? undefined }) }) };
  await seedSearchVectors({ firestore: firestore as never, bucket: "demo-background", distDirectory: dist });
  return buckets;
}
function verified(name: string) {
  const manifest = Buffer.from(
    JSON.stringify([
      { path: indexPath, key: indexKey, digest: hash(index), size: index.length, contentType: `application/${name}` },
    ]),
  );
  const key = `${family}/manifest.json`;
  const fileManifest = { key, digest: hash(manifest), size: manifest.length, count: 1, assetPathHashes: [] };
  return { receipt: { contextDigest: "c".repeat(64), fileManifest }, key, manifest };
}

it("writes the last verified index of the target's bucket for the build", async () => {
  const { receipt, key, manifest } = verified("json");
  const buckets = await seed(
    receipt,
    new Map([
      [key, manifest],
      [indexKey, index],
    ]),
  );
  expect(buckets).toEqual(["demo-background"]);
  expect(await readFile(path.join(dist, indexPath))).toEqual(index);
  expect(log).not.toHaveBeenCalled();
});

it.each([
  ["missing", undefined],
  ["damaged", Buffer.from('{"version":2}')],
])("writes nothing and lets the build run when the index is %s", async (name, bytes) => {
  const { receipt, key, manifest } = verified(name);
  await seed(receipt, new Map([[key, manifest], ...(bytes ? [[indexKey, bytes] as [string, Buffer]] : [])]));
  await expect(access(path.join(dist, "search"))).rejects.toThrow();
  expect(log).toHaveBeenCalledOnce();
});

it("writes nothing before a first verified index exists", async () => {
  await seed(null, new Map());
  await expect(access(path.join(dist, "search"))).rejects.toThrow();
  expect(log).not.toHaveBeenCalled();
});
