import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import astroPackage from "astro/package.json" with { type: "json" };
import sharp from "sharp";

// A derivative is reused only under an exact key: the SHA-256 of the source
// bytes, the full transform with the image service settings, and the image
// tool versions. Each stored file names the SHA-256 of its own bytes, and a
// reader checks it before use. Anything else is a miss and is generated again.
const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const FORMATS = new Set(["avif", "webp", "png", "jpeg", "jpg", "gif", "svg", "tiff", "heif"]);
const ENTRY = /^([a-f0-9]{64})-([a-f0-9]{64})\.([a-z]{3,4})$/;
export const MAX_DERIVATIVE_BYTES = 16 * 1024 * 1024;

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical((value as Record<string, unknown>)[key])]),
    );
  return value;
}

/** Changes whenever Astro, sharp or any bundled image library changes. */
export const derivativeToolsDigest = sha256(
  JSON.stringify({ schemaVersion: 1, astro: astroPackage.version, tools: canonical(sharp.versions) }),
);

/** The source URL or path is excluded: the output depends on the bytes, not their location. */
export function derivativeTransformDigest(options: Record<string, unknown>, settings: unknown): string {
  const transform = { ...options };
  delete transform.src;
  return sha256(JSON.stringify(canonical({ transform, settings })));
}

export function parseDerivativeEntry(name: string) {
  const match = ENTRY.exec(name);
  return match && FORMATS.has(match[3]) ? { transform: match[1], digest: match[2], format: match[3] } : null;
}

export function derivativeEntryName(transform: string, data: Uint8Array, format: string): string | null {
  return FORMATS.has(format) ? `${transform}-${sha256(data)}.${format}` : null;
}

export function derivativeSourceDirectory(store: string, sourceDigest: string) {
  return path.join(store, derivativeToolsDigest, sourceDigest);
}

/** Return verified bytes for this exact key, or null. */
export async function readLocalDerivative(store: string, source: Uint8Array, transform: string) {
  const directory = derivativeSourceDirectory(store, sha256(source));
  let names: string[];
  try {
    names = (await readdir(directory)).sort();
  } catch {
    return null;
  }
  for (const name of names) {
    const entry = parseDerivativeEntry(name);
    if (!entry || entry.transform !== transform) continue;
    try {
      const data = await readFile(path.join(directory, name));
      if (data.length > 0 && data.length <= MAX_DERIVATIVE_BYTES && sha256(data) === entry.digest)
        return { data, format: entry.format };
    } catch {
      // An unreadable entry is a miss.
    }
  }
  return null;
}

export async function writeLocalDerivative(
  store: string,
  source: Uint8Array,
  transform: string,
  result: { data: Uint8Array; format: string },
) {
  const name = derivativeEntryName(transform, result.data, result.format);
  if (!name || !result.data.length || result.data.length > MAX_DERIVATIVE_BYTES) return;
  const directory = derivativeSourceDirectory(store, sha256(source));
  await mkdir(directory, { recursive: true, mode: 0o700 });
  try {
    await writeFile(path.join(directory, name), result.data, { mode: 0o600, flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}

export { sha256 as derivativeDigest };
