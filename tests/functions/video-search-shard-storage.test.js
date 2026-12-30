// Functions test group: unit
import { expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import storageModule from "../../functions/lib/video-search-shard-storage.js";
const config = { bucket: "private-renditions", accountId: "123456789012" };
it("writes versioned encrypted private shards within existing transcript permissions", async () => {
  const s3 = { send: vi.fn(async () => ({ VersionId: "stored-v1" })) };
  const store = storageModule.createVideoSearchShardStorage(config, { s3 });
  const content = { schema: 1, chunks: [], asset: { id: "asset" } };
  const descriptor = await store.put(content);
  expect(s3.send.mock.calls[0][0].input).toMatchObject({ Bucket: config.bucket, ExpectedBucketOwner: config.accountId,
    Key: `transcripts/results/search-v1/${descriptor.digest}.json`, ServerSideEncryption: "AES256", CacheControl: "private, no-store" });
  expect(descriptor).toEqual({ digest: createHash("sha256").update(JSON.stringify(content)).digest("hex"), objectVersion: "stored-v1" });
});
it("reads the exact object version and verifies its digest", async () => {
  const body = JSON.stringify({ schema: 1, chunks: [] }); const digest = createHash("sha256").update(body).digest("hex");
  const s3 = { send: vi.fn(async () => ({ Body: Readable.from([body]), ContentLength: body.length })) };
  const store = storageModule.createVideoSearchShardStorage(config, { s3 });
  expect(await store.read({ digest, objectVersion: "v1" })).toEqual({ schema: 1, chunks: [] });
  expect(s3.send.mock.calls[0][0].input.VersionId).toBe("v1");
  await expect(store.read({ digest: "a".repeat(64), objectVersion: "v1" })).rejects.toThrow("digest_mismatch");
});
it("bounds writes and streams and closes rejected response bodies", async () => {
  const body = Readable.from([Buffer.alloc(storageModule.MAX_SHARD_BYTES + 1)]);
  const s3 = { send: vi.fn(async () => ({ Body: body })) };
  const store = storageModule.createVideoSearchShardStorage(config, { s3 });
  await expect(store.put({ schema: 1, chunks: [], text: "x".repeat(storageModule.MAX_SHARD_BYTES) })).rejects.toThrow("too_large");
  expect(s3.send).not.toHaveBeenCalled();
  await expect(store.read({ digest: "a".repeat(64), objectVersion: "v1" })).rejects.toThrow("too_large");
  expect(body.destroyed).toBe(true);
});
it("keeps the words of all videos in one compressed private file and reads each version once", async () => {
  const objects = new Map();
  const s3 = { send: vi.fn(async ({ input }) => {
    if (!input.Body) return { Body: Readable.from([objects.get(input.VersionId)]) };
    const VersionId = `v${objects.size + 1}`; objects.set(VersionId, input.Body); return { VersionId };
  }) };
  const content = { schema: 1, videos: { asset: { digest: "a", about: "Meeting", passages: [] } } };
  const writer = storageModule.createVideoSearchShardStorage(config, { s3 });
  const file = await writer.putWords(content);
  expect(s3.send.mock.calls[0][0].input).toMatchObject({ Key: "transcripts/results/search-v1/library-words.json.gz",
    ServerSideEncryption: "AES256", CacheControl: "private, no-store", ExpectedBucketOwner: config.accountId });
  expect(await writer.readWords(file)).toBe(content);
  expect(s3.send).toHaveBeenCalledTimes(1);
  const reader = storageModule.createVideoSearchShardStorage(config, { s3 });
  expect(await reader.readWords(file)).toEqual(content); await reader.readWords(file);
  expect(s3.send).toHaveBeenCalledTimes(2);
  await expect(reader.readWords({ ...file, objectVersion: "v1b" })).rejects.toThrow();
  // The failed read is not kept.
  expect(await reader.readWords(file)).toEqual(content);
  await expect(storageModule.createVideoSearchShardStorage(config, { s3 }).readWords({ ...file, digest: "b".repeat(64) })).rejects.toThrow("search_words_digest_mismatch");
});
it("keeps vectors beside their shard and checks them the same way", async () => {
  let stored;
  const s3 = { send: vi.fn(async ({ input }) => input.Body ? (stored = input.Body, { VersionId: "v1" }) : { Body: Readable.from([stored]) }) };
  const store = storageModule.createVideoSearchShardStorage(config, { s3 });
  const content = { shard: "a".repeat(64), model: "m", vectors: ["AAAA", null] };
  const descriptor = await store.putVectors(content);
  expect(s3.send.mock.calls[0][0].input).toMatchObject({ Key: `transcripts/results/search-v1/${descriptor.digest}-vectors.json`, ServerSideEncryption: "AES256" });
  expect(await store.readVectors(descriptor)).toEqual(content);
  stored = "changed";
  await expect(store.readVectors(descriptor)).rejects.toThrow("digest_mismatch");
});
