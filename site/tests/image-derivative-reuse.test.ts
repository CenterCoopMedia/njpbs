// @vitest-environment node

import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { build } from "astro";
import { describe, expect, it, vi } from "vitest";
import { freezeRetainedPublicImages, installRetainedPublicImages } from "../scripts/retained-public-images";
import {
  DERIVATIVE_SOURCE,
  derivativeIndexFile,
  previousPreparedDigests,
  restoreImageDerivatives,
  retainImageDerivatives,
} from "../scripts/retained-image-derivatives";
import { derivativeToolsDigest } from "../src/lib/image-derivative-store";
import postBackgroundStorage from "../../functions/lib/post-background-storage.js";

const { contentKey } = postBackgroundStorage;

const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const identity = { buildBatchId: `post-background-${"1".repeat(20)}-${"a".repeat(64)}`, commitSha: "b".repeat(40) };
const urls = ["https://media.njpbs.org/cms-media/fixture/one.jpg", "https://media.njpbs.org/cms-media/fixture/two.jpg"];

function outputs(root: string): Map<string, string> {
  const directory = join(root, "dist/_astro");
  return new Map(
    readdirSync(directory, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const file = join(entry.parentPath, entry.name);
        return [relative(directory, file), sha256(readFileSync(file))];
      }),
  );
}

function storedEntries(store: string): string[] {
  return readdirSync(store, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(store, join(entry.parentPath, entry.name)));
}

describe("image derivative reuse", () => {
  it("reuses only digest-verified derivatives and keeps output bytes equal to a full build", async () => {
    const siteRoot = process.cwd();
    const fixtureRoot = mkdtempSync(join(siteRoot, ".tmp-derivative-reuse-"));
    const watch = readFileSync(join(siteRoot, "public/brand/spotlight/watch.jpg"));
    // Two distinct sources: a trailing byte after the JPEG end marker changes the digest only.
    const sources = [watch, Buffer.concat([watch, Buffer.from([0])])];
    let restore: (() => void) | undefined;
    try {
      writeFileSync(
        join(fixtureRoot, "input.json"),
        JSON.stringify({
          recordCards: [],
          programs: urls.map((url, index) => ({
            keyArt: { url, mimeType: "image/jpeg", width: 640, height: 360 },
            slug: `p${index}`,
          })),
        }),
      );
      await freezeRetainedPublicImages(
        fixtureRoot,
        identity,
        async (url) => new Response(sources[urls.indexOf(String(url))], { headers: { "content-type": "image/jpeg" } }),
      );
      vi.stubEnv("ASTRO_TELEMETRY_DISABLED", "1");
      vi.stubEnv("CMS_OFFLINE_BUILD", "1");
      vi.stubEnv("CMS_RETAINED_IMAGES_READY", "1");
      vi.stubEnv("PUBLIC_ARTIFACT_RETAINED_IMAGES_PATH", join(fixtureRoot, "remote-images.json"));
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => {
          throw new Error("Derivative build attempted network");
        }),
      );
      restore = await installRetainedPublicImages(join(fixtureRoot, "remote-images.json"), identity);
      mkdirSync(join(fixtureRoot, "src/pages"), { recursive: true });
      writeFileSync(
        join(fixtureRoot, "astro.config.mjs"),
        `import config, { buildImageBudget } from "../astro.config.mjs";\n` +
          `export default { image: config.image, integrations: [buildImageBudget("../src/lib/build-image-service.ts", 24)] };\n`,
      );
      writeFileSync(
        join(fixtureRoot, "src/pages/index.astro"),
        `---
import { getImage } from "astro:assets";
const images = await Promise.all(${JSON.stringify(urls)}.flatMap((src) => [
  getImage({ src, width: 320, height: 180, format: "webp" }),
  getImage({ src, width: 640, height: 360, format: "avif" }),
]));
---
<html lang="en"><body>{images.map((image) => <img src={image.src} alt="" />)}</body></html>
`,
      );
      const run = async (name: string) => {
        await build({ root: fixtureRoot, cacheDir: join(fixtureRoot, `cache-${name}`), logLevel: "silent" });
        return outputs(fixtureRoot);
      };

      const full = await run("full");
      const store = join(fixtureRoot, "derivatives");
      mkdirSync(store, { mode: 0o700 });
      expect(await run("first")).toEqual(full);
      const entries = storedEntries(store);
      expect(entries).toHaveLength(4);
      for (const entry of entries) {
        const [tools, source, name] = entry.split("/");
        expect(tools).toBe(derivativeToolsDigest);
        expect(sources.map((bytes) => sha256(bytes))).toContain(source);
        expect(sha256(readFileSync(join(store, entry)))).toBe(name.split("-")[1].split(".")[0]);
      }
      expect(await run("reuse")).toEqual(full);

      // A verified entry is used as stored: substitute valid bytes under their own digest.
      const [tools, source, name] = entries[0].split("/");
      const [transform, rest] = name.split("-");
      const format = rest.split(".")[1];
      const substitute = Buffer.from(`substitute ${format}`);
      unlinkSync(join(store, entries[0]));
      writeFileSync(join(store, tools, source, `${transform}-${sha256(substitute)}.${format}`), substitute);
      expect([...(await run("substitute")).values()]).toContain(sha256(substitute));

      // An entry whose bytes differ from its recorded digest is never used.
      for (const entry of storedEntries(store)) writeFileSync(join(store, entry), "tampered");
      expect(await run("tampered")).toEqual(full);
    } finally {
      restore?.();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      rmSync(fixtureRoot, { recursive: true, force: true });
    }
  }, 60_000);

  it("restores and stores only sealed sources of the verified checkpoint and never fails the build", async () => {
    const directory = mkdtempSync(join(process.cwd(), ".tmp-derivative-store-"));
    const bucket = "background-fixture";
    const [sealed, withdrawn] = ["a".repeat(64), "c".repeat(64)];
    const good = Buffer.from("good");
    const goodName = `${"1".repeat(64)}-${sha256(good)}.webp`;
    const objects = new Map<string, Buffer>();
    const content = (bytes: Buffer) => {
      objects.set(contentKey(sha256(bytes)), bytes);
      return { digest: sha256(bytes), size: bytes.length };
    };
    const index = Buffer.from(
      JSON.stringify({
        schemaVersion: 1,
        tools: derivativeToolsDigest,
        entries: [
          { source: sealed, name: goodName },
          // Listed but stored bytes differ from the digest in the name.
          { source: sealed, name: `${"2".repeat(64)}-${"f".repeat(64)}.webp` },
          { source: withdrawn, name: goodName },
        ],
      }),
    );
    content(good);
    objects.set(contentKey("f".repeat(64)), Buffer.from("other bytes"));
    const operationId = "Q".repeat(20);
    const contextDigest = "d".repeat(64);
    const manifest = Buffer.from(JSON.stringify({ files: [{ path: derivativeIndexFile, ...content(index) }] }));
    objects.set(`post-background-v1/preparation/${operationId}/${contextDigest}/prepared.json`, manifest);
    const docs: Record<string, unknown> = {
      [DERIVATIVE_SOURCE]: { operationId, contextDigest },
      [`cmsPublishQueue/${operationId}/backgroundPreparation/${contextDigest}`]: {
        status: "verified",
        backgroundBucket: bucket,
        preparedDigest: sha256(manifest),
      },
    };
    const firestore = { doc: (name: string) => ({ get: async () => ({ data: () => docs[name] }) }) } as never;
    const storage = {
      get: vi.fn(async (key: string) => {
        const bytes = objects.get(key);
        if (!bytes) throw Object.assign(new Error("missing"), { code: 404 });
        return bytes;
      }),
      put: vi.fn(async (key: string, bytes: Buffer) => void objects.set(key, bytes)),
    };
    try {
      writeFileSync(join(directory, "remote-images.json"), JSON.stringify({ images: [{ digest: sealed }] }));
      const restored = await restoreImageDerivatives(firestore, storage, bucket, directory);
      expect([...restored]).toEqual([`${sealed}/${goodName}`]);
      expect(await previousPreparedDigests(firestore, storage, bucket)).toEqual(new Set([sha256(index)]));
      await expect(previousPreparedDigests(firestore, storage, "another-bucket")).resolves.toEqual(new Set());
      const local = join(directory, "derivatives", derivativeToolsDigest);
      expect(storedEntries(local)).toEqual([...restored]);

      const generated = Buffer.from("generated");
      const newName = `${"3".repeat(64)}-${sha256(generated)}.avif`;
      writeFileSync(join(local, sealed, newName), generated);
      writeFileSync(join(local, sealed, `${"4".repeat(64)}-${"e".repeat(64)}.avif`), "mismatch");
      mkdirSync(join(local, withdrawn));
      writeFileSync(join(local, withdrawn, newName), generated);
      expect(await retainImageDerivatives(storage, directory, restored)).toEqual([derivativeIndexFile]);
      expect(storage.put.mock.calls.map(([key]) => key)).toEqual([contentKey(sha256(generated))]);
      expect(JSON.parse(readFileSync(join(directory, derivativeIndexFile), "utf8")).entries).toEqual([
        { source: sealed, name: goodName },
        { source: sealed, name: newName },
      ]);

      // A changed checkpoint manifest, or storage that refuses, is a miss and not a failure.
      objects.set(`post-background-v1/preparation/${operationId}/${contextDigest}/prepared.json`, Buffer.from("{}"));
      await expect(restoreImageDerivatives(firestore, storage, bucket, directory)).resolves.toEqual(new Set());
      await expect(previousPreparedDigests(firestore, storage, bucket)).resolves.toEqual(new Set());
      storage.get.mockRejectedValue(new Error("storage unavailable"));
      storage.put.mockRejectedValue(new Error("write refused"));
      await expect(restoreImageDerivatives(firestore, storage, bucket, directory)).resolves.toEqual(new Set());
      await expect(retainImageDerivatives(storage, directory, new Set())).resolves.toEqual([]);
      await expect(previousPreparedDigests(firestore, storage, bucket)).resolves.toEqual(new Set());
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
