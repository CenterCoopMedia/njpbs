// Functions test group: unit
import { createHash } from "node:crypto";
import { Miniflare } from "miniflare";
import { expect, it } from "vitest";
import { asyncR2Bucket, asyncR2Worker } from "../helpers/async-r2";
import { publicReleaseR2Fixture } from "../helpers/public-release-r2-fixture";

it("streams fresh real R2 bytes and plain metadata, retaining conditional writes, checksums and cancellation", async () => {
  const { runtime, store } = await publicReleaseR2Fixture("pair-fixture-contract");
  try {
    const bytes = new TextEncoder().encode("actual R2 fixture bytes"), key = "pair/object";
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    expect(await store.get(key)).toBeNull();
    expect(await store.head(key)).toBeNull();
    const written = (await store.put(key, bytes, { onlyIf: { etagDoesNotMatch: "*" }, sha256,
      customMetadata: { bodydigest: sha256, label: "é" }, httpMetadata: { contentType: "text/plain", cacheControl: "no-store" } }))!;
    const observed = (await store.get(key))!;
    expect(written).toMatchObject({ key, size: bytes.length, customMetadata: { bodydigest: sha256, label: "é" } });
    expect(written.etag).toMatch(/^[a-f0-9]{32}$/);
    expect(observed).toMatchObject({ key, size: bytes.length, etag: written.etag, customMetadata: written.customMetadata,
      httpMetadata: { contentType: "text/plain", cacheControl: "no-store" } });
    expect(observed.uploaded).toBeInstanceOf(Date);
    expect(observed.uploaded.toISOString()).toBe(written.uploaded.toISOString());
    expect(Buffer.from(observed.checksums.sha256!).toString("hex")).toBe(sha256);
    expect(Object.getOwnPropertyDescriptor(observed, "size")?.value).toBe(bytes.length);
    expect(observed.bodyUsed).toBe(false);
    expect(new Uint8Array(await observed.arrayBuffer())).toEqual(bytes);
    expect(observed.bodyUsed).toBe(true);
    // A failed create-only replacement must preserve the actual retained bytes.
    expect(await store.put(key, "overwrite", { onlyIf: { etagDoesNotMatch: "*" } })).toBeNull();
    expect(await store.put(key, "overwrite", { onlyIf: { etagMatches: "0".repeat(32) } })).toBeNull();
    expect(await (await store.get(key))!.text()).toBe(new TextDecoder().decode(bytes));
    await expect(store.put("bad-checksum", bytes, { sha256: "0".repeat(64) })).rejects.toThrow();
    expect(await store.get("bad-checksum")).toBeNull();
    const canceled = (await store.get(key))!;
    await canceled.body.cancel();
    const latest = new TextEncoder().encode("changed actual bytes");
    const replaced = (await store.put(key, latest.buffer, { onlyIf: { etagMatches: written.etag }, customMetadata: { revision: "2" } }))!;
    const changed = (await store.get(key))!;
    expect(changed.customMetadata).toEqual({ revision: "2" });
    expect(changed.etag).toBe(replaced.etag);
    expect(new Uint8Array(await changed.arrayBuffer())).toEqual(latest);
    await store.put("pair/second", "second");
    await store.put("other/third", "third");
    expect((await store.list({ prefix: "pair/" })).objects.map(object => object.key)).toEqual([key, "pair/second"]);
    expect((await store.list()).objects).toHaveLength(3);
    expect((await store.head(key))!).toMatchObject({ key, size: latest.length, etag: replaced.etag });
    await store.delete(key);
    expect(await store.get(key)).toBeNull();
    await store.delete(["pair/second", "other/third"]);
    expect((await store.list()).objects).toEqual([]);
    await expect(store.get(key, {})).rejects.toThrow("R2 GET options are unsupported");
  } finally { await runtime.dispose(); }
}, 30_000);

it("shares the bucket with the test's own worker, which still receives every other request", async () => {
  const runtime = new Miniflare({ workers: [asyncR2Worker({ STORE: "shared-files" }, { type: "worker", workerName: "reader" }), { config: { name: "reader", type: "worker", compatibilityDate: "2026-07-09",
    manifest: { mainModule: "index.js", modules: { "index.js": { type: "esm",
      contents: "export default { async fetch(request, env) { const object = await env.FILES.get(new URL(request.url).pathname.slice(1)); return new Response(object ? object.body : 'missing'); } }" } } },
    env: { FILES: { type: "r2", name: "shared-files" } } } }] });
  try {
    const store = asyncR2Bucket(runtime, "STORE");
    await store.put("page", "stored through the helper");
    expect(await (await runtime.dispatchFetch("https://reader.invalid/page")).text()).toBe("stored through the helper");
    await expect(asyncR2Bucket(runtime, "MISSING").get("page")).rejects.toThrow("Unknown R2 binding");
  } finally { await runtime.dispose(); }
}, 30_000);
