import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import type { Firestore } from "firebase-admin/firestore";
import { transferEach } from "./bounded-transfer";
import {
  MAX_DERIVATIVE_BYTES,
  derivativeDigest,
  derivativeSourceDirectory,
  derivativeToolsDigest,
  parseDerivativeEntry,
} from "../src/lib/image-derivative-store";
import { retainedImageManifestFile } from "./retained-public-images";

const require = createRequire(import.meta.url);
const { contentKey, storeContent } = require("../../functions/lib/post-background-storage");
const { CHECKPOINT_MANIFEST_BYTES_MAX } = require("../../functions/lib/no-build-record-namespace");

// Each prepared checkpoint lists the derivatives its build used in
// derivatives.json; their bytes sit in the content store under their digest.
// The next build reads the list from the last verified preparation
// (DERIVATIVE_SOURCE) and restores only derivatives of sources in its own sealed image
// manifest, so a withdrawn image's derivatives are never restored. Any failure
// leaves a miss for the renderer to generate again; it never fails the build.
export const derivativeIndexFile = "derivatives.json";
const MAX_INDEX_BYTES = 2 * 1024 * 1024;
interface IndexEntry {
  source: string;
  name: string;
}
interface DerivativeStorage {
  get(key: string, options: { signal?: AbortSignal; maxBytes?: number }): Promise<Buffer>;
  put(key: string, bytes: Buffer, options: { signal?: AbortSignal; contentType?: string }): Promise<unknown>;
}
const request = () => ({ signal: AbortSignal.timeout(30_000) });
const HEX = /^[a-f0-9]{64}$/;

async function sealedSources(directory: string): Promise<Set<string>> {
  try {
    const manifest = JSON.parse(await readFile(path.join(directory, retainedImageManifestFile), "utf8"));
    return new Set(manifest.images.map((image: { digest: string }) => image.digest).filter((d: string) => HEX.test(d)));
  } catch {
    return new Set();
  }
}

async function verifiedContent(storage: DerivativeStorage, digest: string, maxBytes: number) {
  const bytes = await storage.get(contentKey(digest), { ...request(), maxBytes });
  if (derivativeDigest(bytes) !== digest) throw new Error("Stored derivative bytes differ");
  return bytes;
}

/** Set in the transaction that marks a preparation verified. Only restore
 * reads it; a stale or missing pointer only costs reuse, because every entry
 * is keyed by its exact source bytes, transform and tools and checked by digest. */
export const DERIVATIVE_SOURCE = "system/publicDeployment/aggregateContexts/derivatives";

/** The files of the last verified preparation in this bucket, or none. */
async function previousPreparedFiles(
  firestore: Firestore,
  storage: DerivativeStorage,
  bucket: string,
): Promise<{ path: string; digest: string }[]> {
  const pointer = (await firestore.doc(DERIVATIVE_SOURCE).get()).data();
  const operationId = pointer?.operationId;
  const contextDigest = pointer?.contextDigest;
  if (!/^[A-Za-z0-9]{20}$/.test(operationId ?? "") || !HEX.test(contextDigest ?? "")) return [];
  const prepared = (
    await firestore.doc(`cmsPublishQueue/${operationId}/backgroundPreparation/${contextDigest}`).get()
  ).data();
  if (prepared?.status !== "verified" || prepared.backgroundBucket !== bucket || !HEX.test(prepared.preparedDigest))
    return [];
  const manifestBytes = await storage.get(
    `post-background-v1/preparation/${operationId}/${contextDigest}/prepared.json`,
    {
      ...request(),
      maxBytes: CHECKPOINT_MANIFEST_BYTES_MAX,
    },
  );
  if (derivativeDigest(manifestBytes) !== prepared.preparedDigest) return [];
  const files = JSON.parse(manifestBytes.toString("utf8")).files;
  return Array.isArray(files) ? files.filter((file) => typeof file?.path === "string" && HEX.test(file.digest)) : [];
}

/** The derivative list of the last verified preparation, or none. */
async function previousIndex(firestore: Firestore, storage: DerivativeStorage, bucket: string): Promise<IndexEntry[]> {
  const receipt = (await previousPreparedFiles(firestore, storage, bucket)).find(
    (file) => file.path === derivativeIndexFile,
  );
  if (!receipt) return [];
  const index = JSON.parse((await verifiedContent(storage, receipt.digest, MAX_INDEX_BYTES)).toString("utf8"));
  return index?.schemaVersion === 1 && index.tools === derivativeToolsDigest && Array.isArray(index.entries)
    ? index.entries
    : [];
}

/** Content digests the last verified preparation stored. Content keys are
 * create-only and no bucket rule deletes a live object (production and
 * development, Dec. 18, 2026), so the next checkpoint need not ask storage
 * about them again. A failure returns none and only costs that request. */
export async function previousPreparedDigests(
  firestore: Firestore,
  storage: DerivativeStorage,
  bucket: string,
): Promise<Set<string>> {
  try {
    return new Set((await previousPreparedFiles(firestore, storage, bucket)).map((file) => file.digest));
  } catch (error) {
    console.error(`Previous preparation unavailable: ${(error as Error).message}`);
    return new Set();
  }
}

/** Fill `<directory>/derivatives` with verified derivatives of the sealed images.
 * Returns the entries restored, so only new ones are stored after the build. */
export async function restoreImageDerivatives(
  firestore: Firestore,
  storage: DerivativeStorage,
  bucket: string,
  directory: string,
): Promise<Set<string>> {
  const store = path.join(directory, "derivatives");
  const restored = new Set<string>();
  await mkdir(store, { recursive: true, mode: 0o700 });
  try {
    const sources = await sealedSources(directory);
    const entries = (await previousIndex(firestore, storage, bucket)).filter(
      (entry) => sources.has(entry.source) && parseDerivativeEntry(entry.name),
    );
    await transferEach(entries, 8, async ({ source, name }) => {
      try {
        const bytes = await verifiedContent(storage, parseDerivativeEntry(name)!.digest, MAX_DERIVATIVE_BYTES);
        const local = derivativeSourceDirectory(store, source);
        await mkdir(local, { recursive: true, mode: 0o700 });
        await writeFile(path.join(local, name), bytes, { mode: 0o600, flag: "wx" }).catch((error) => {
          // A retried job keeps its earlier files; the renderer checks each digest.
          if (error.code !== "EEXIST") throw error;
        });
        restored.add(`${source}/${name}`);
      } catch (error) {
        console.error(`Image derivative restore skipped: ${(error as Error).message}`);
      }
    });
  } catch (error) {
    console.error(`Image derivative restore skipped: ${(error as Error).message}`);
  }
  return restored;
}

/** Store derivatives this build generated and write their list for the
 * checkpoint. Returns the list's file name, or none when nothing is stored. */
export async function retainImageDerivatives(
  storage: DerivativeStorage,
  directory: string,
  restored: Set<string>,
): Promise<string[]> {
  try {
    const tools = path.join(directory, "derivatives", derivativeToolsDigest);
    const candidates: IndexEntry[] = [];
    // Bytes of a source outside the sealed manifest are not a public image.
    for (const source of await sealedSources(directory))
      for (const name of await readdir(path.join(tools, source)).catch(() => [] as string[]))
        if (parseDerivativeEntry(name)) candidates.push({ source, name });
    const entries: IndexEntry[] = [];
    await transferEach(candidates, 8, async (entry) => {
      try {
        const bytes = await readFile(path.join(tools, entry.source, entry.name));
        if (!bytes.length || bytes.length > MAX_DERIVATIVE_BYTES) return;
        if (derivativeDigest(bytes) !== parseDerivativeEntry(entry.name)!.digest) return;
        if (!restored.has(`${entry.source}/${entry.name}`))
          await storeContent(storage, bytes, {
            ...request(),
            contentType: "application/octet-stream",
            maxBytes: MAX_DERIVATIVE_BYTES,
          });
        entries.push(entry);
      } catch (error) {
        console.error(`Image derivative store skipped: ${(error as Error).message}`);
      }
    });
    // One line per build shows the gain in production: made=0 is full reuse.
    console.log(
      JSON.stringify({
        event: "image_derivatives",
        restored: restored.size,
        made: candidates.filter((entry) => !restored.has(`${entry.source}/${entry.name}`)).length,
      }),
    );
    if (!entries.length) return [];
    entries.sort((a, b) => `${a.source}/${a.name}`.localeCompare(`${b.source}/${b.name}`));
    const index = Buffer.from(JSON.stringify({ schemaVersion: 1, tools: derivativeToolsDigest, entries }));
    if (index.length > MAX_INDEX_BYTES) return [];
    await writeFile(path.join(directory, derivativeIndexFile), index, { mode: 0o600 });
    return [derivativeIndexFile];
  } catch (error) {
    console.error(`Image derivative store skipped: ${(error as Error).message}`);
    return [];
  }
}
