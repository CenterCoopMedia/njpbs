"use strict";

const LIST_OUTPUTS = ["listings", "feed"];
// The current version of a file, and the one before it while requests still use it.
const VERSIONS = 2;

/** The files that every Post list needs (the Posts page and the feed catalog), kept in instance
 * memory with their packed reply (#1771). A digest names bytes that never change. Memory only
 * saves the file read and the packing: each request still makes every authority check, and it
 * makes the last ones after its bytes are chosen, so a withdrawn Post cannot return from here. */
function createPostListMemory() {
  /** @type {Map<string, { digest: string, bytes: Promise<Uint8Array>, packed?: { key: string, gzip: Buffer } }[]>} */
  const files = new Map();
  return {
    holds: (output) => LIST_OUTPUTS.includes(output),
    /** Requests that need a file while it loads wait for that load. A failed load does not stay. */
    read(file, load) {
      const versions = files.get(file.path) ?? [];
      const held = versions.find((version) => version.digest === file.digest);
      if (held) return held.bytes;
      const version = { digest: file.digest, bytes: load() };
      files.set(file.path, [version, ...versions].slice(0, VERSIONS));
      version.bytes.catch(() =>
        files.set(
          file.path,
          files.get(file.path).filter((value) => value !== version),
        ),
      );
      return version.bytes;
    },
    /** `key` names everything in the reply. Only the newest reply of a version stays. */
    pack(digest, key, build) {
      const version = [...files.values()].flat().find((value) => value.digest === digest);
      if (version?.packed?.key === key) return version.packed.gzip;
      const gzip = build();
      if (version) version.packed = { key, gzip };
      return gzip;
    },
  };
}

module.exports = { createPostListMemory };
