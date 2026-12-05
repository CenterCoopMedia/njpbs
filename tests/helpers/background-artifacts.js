import { link, mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";

// Writes a fake background store file so a reader sees no file or all of it, as with the storage
// adapter. Two files with the same bytes share one content key, and the outputs store up to 8 files
// at once: a plain writeFile truncates the key while the other write reads it back, which fails as
// "Background content was not retained". `exclusive` creates the file once and throws EEXIST after.
export async function writeArtifactFile(path, bytes, { exclusive = false } = {}) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporary, bytes);
  try {
    if (exclusive) await link(temporary, path);
    else await rename(temporary, path);
  } finally {
    if (exclusive) await unlink(temporary);
  }
}
