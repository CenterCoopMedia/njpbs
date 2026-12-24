import { createHash } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import type { App } from "firebase-admin/app";
import type { Firestore } from "firebase-admin/firestore";

const require = createRequire(import.meta.url);
const { lastGood } = require("../../functions/lib/post-background-outputs");
const { readRecordManifest } = require("../../functions/lib/post-background-record-manifest");
const { createPostBackgroundStorage } = require("../../functions/lib/post-background-storage");

/** A new release, a fresh container and a killed render all start without a finished index.
 * Give the build the last verified one, so it encodes only new text. The build runs without it too. */
export async function seedSearchVectors({
  firestore,
  bucket,
  app,
  distDirectory,
}: {
  firestore: Firestore;
  bucket: string;
  app?: App;
  distDirectory: string;
}): Promise<void> {
  try {
    const receipt = lastGood((await firestore.doc("cmsBackgroundOutputs/search").get()).data())?.receipt;
    if (!receipt?.fileManifest) return;
    const artifacts = createPostBackgroundStorage(bucket, app);
    const signal = AbortSignal.timeout(20_000);
    const files: { path: string; key: string; digest: string }[] = await readRecordManifest({
      receipt,
      output: "search",
      artifacts,
      signal,
      scope: bucket,
    });
    const index = files.find((file) => file.path === "/search/meaning-index.json");
    if (!index) return;
    const bytes = await artifacts.get(index.key, { signal });
    if (createHash("sha256").update(bytes).digest("hex") !== index.digest) throw new Error("Search index differs");
    // The previous render wrote this folder. Replace it, so no link from that render is followed.
    await rm(path.join(distDirectory, "search"), { recursive: true, force: true });
    await mkdir(path.join(distDirectory, "search"), { recursive: true, mode: 0o700 });
    await writeFile(path.join(distDirectory, "search/meaning-index.json"), bytes, { mode: 0o600 });
  } catch {
    console.error("The last verified search index is unavailable; this render may encode every passage");
  }
}
