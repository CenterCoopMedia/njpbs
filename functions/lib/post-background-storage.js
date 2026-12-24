"use strict";

// Private background storage. Rendered and checkpointed files are stored once
// under the SHA-256 of their bytes (CONTENT_PREFIX), so a publish sends only
// files whose bytes no earlier job stored. Objects are create-only and every
// reader checks the digest, so one stored copy can serve every job and family.

const { createHash } = require("node:crypto");
const { getStorage } = require("firebase-admin/storage");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { EXTERNAL_INPUT_FILES } = require("./cloud-external-refresh-state");
const PREFIX = "post-background-v1/";
const CONTENT_PREFIX = `${PREFIX}bytes/`;
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const contentKey = (digest) => {
  if (!/^[a-f0-9]{64}$/.test(digest ?? "")) throw new Error("Invalid background content digest");
  return `${CONTENT_PREFIX}${digest}`;
};
/** Store bytes under their digest and return the key. The adapter reuses an
 * object already stored with the same size and MD5; a new write is read back.
 * @param {{ put: Function, get: Function }} artifacts
 * @param {Uint8Array} bytes
 * @param {{ contentType?: string, signal?: AbortSignal, maxBytes?: number }} [options] */
async function storeContent(artifacts, bytes, { contentType, signal, maxBytes } = {}) {
  const content = Buffer.from(bytes);
  const digest = sha256(content);
  const key = contentKey(digest);
  const written = await artifacts.put(key, content, { contentType, signal });
  if (written?.reused === true) return { key, digest, reused: true };
  const readback = await artifacts.get(key, { signal, ...(maxBytes ? { maxBytes } : {}) });
  if (!(readback instanceof Uint8Array) || readback.length !== content.length || sha256(readback) !== digest) {
    throw new Error("Background content was not retained");
  }
  return { key, digest, reused: false };
}
function createPostBackgroundStorage(bucketName = process.env.NO_BUILD_POST_BACKGROUND_BUCKET, app) {
  function file(key) {
    if (
      !/^[a-z0-9][a-z0-9._-]{2,220}$/.test(bucketName ?? "") ||
      typeof key !== "string" ||
      !key.startsWith(PREFIX) ||
      key.includes("..")
    ) {
      throw new Error("Private background storage is unavailable");
    }
    return getStorage(app).bucket(bucketName).file(key);
  }
  // getMetadata takes no abort signal; the race releases the caller at the
  // transfer deadline like get() and put() do.
  async function stat(key, signal) {
    let abort;
    const aborted = new Promise((_, reject) => {
      abort = () => reject(signal.reason);
      signal?.addEventListener("abort", abort, { once: true });
    });
    try {
      signal?.throwIfAborted();
      return (await Promise.race([file(key).getMetadata(), ...(signal ? [aborted] : [])]))[0];
    } catch (error) {
      if (error?.code === 404) return null;
      throw error;
    } finally {
      signal?.removeEventListener("abort", abort);
    }
  }
  return {
    /**
     * @param {string} operationId
     * @param {{ signal?: AbortSignal }} [options]
     */
    async deleteExternalInputs(operationId, { signal } = {}) {
      if (typeof operationId !== "string" || !/^[A-Za-z0-9]{20}$/.test(operationId)) {
        throw new Error("Invalid external refresh operation");
      }
      for (const name of EXTERNAL_INPUT_FILES) {
        signal?.throwIfAborted();
        await file(`${PREFIX}external-inputs/${operationId}/${name}`).delete({ ignoreNotFound: true });
      }
    },
    async put(key, bytes, { contentType, signal } = {}) {
      signal?.throwIfAborted();
      if (key.startsWith(CONTENT_PREFIX)) {
        // Content keys name their bytes: a stored object with the same size and
        // MD5 is that content, so it is not sent again or read back.
        const stored = await stat(key, signal);
        signal?.throwIfAborted();
        const content = Buffer.from(bytes);
        if (
          stored &&
          Number(stored.size) === content.length &&
          stored.md5Hash === createHash("md5").update(content).digest("base64")
        )
          return { reused: true };
      }
      try {
        await pipeline(
          Readable.from(bytes),
          file(key).createWriteStream({
            resumable: false,
            timeout: 10_000,
            preconditionOpts: { ifGenerationMatch: 0 },
            metadata: { contentType, cacheControl: "private, no-store" },
          }),
          { signal },
        );
      } catch (error) {
        // An immutable retry must read back and verify the existing bytes.
        if (error.code !== 412) throw error;
      }
      signal?.throwIfAborted();
    },
    /** With `size`, the bytes go straight into one buffer of that size: no list of parts and no join.
     * @param {string} key
     * @param {{signal?: AbortSignal, maxBytes?: number, size?: number}} [options] */
    async get(key, { signal, maxBytes = 16 * 1024 * 1024, size: expected } = {}) {
      if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 25 * 1024 * 1024)
        throw new Error("Invalid background read bound");
      if (expected !== undefined && !(Number.isSafeInteger(expected) && expected >= 0 && expected <= maxBytes))
        throw new Error("Invalid background read size");
      signal?.throwIfAborted();
      const stream = file(key).createReadStream();
      const abort = () => stream.destroy(signal.reason);
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) abort();
      const chunks = [];
      const whole = expected === undefined ? null : Buffer.allocUnsafe(expected);
      let size = 0;
      try {
        for await (const chunk of stream) {
          size += chunk.length;
          if (size > maxBytes) throw new Error("Background artifact is too large");
          if (whole && size > expected) throw new Error("Background artifact is larger than its receipt");
          if (whole) whole.set(chunk, size - chunk.length);
          else chunks.push(chunk);
        }
      } finally {
        signal?.removeEventListener("abort", abort);
        stream.destroy();
      }
      signal?.throwIfAborted();
      if (whole && size !== expected) throw new Error("Background artifact is smaller than its receipt");
      return whole ?? Buffer.concat(chunks, size);
    },
  };
}
module.exports = { createPostBackgroundStorage, storeContent, contentKey };
