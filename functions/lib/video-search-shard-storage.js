"use strict";

const { createHash } = require("node:crypto");
const { promisify } = require("node:util");
const zlib = require("node:zlib");
const { S3Client, GetObjectCommand, PutObjectCommand } = require("@aws-sdk/client-s3");
const { createAwsRoleCredentialProvider } = require("./aws-workload-credentials");
const { cloudClientConfig } = require("./cloud-client-limits");
const MAX_SHARD_BYTES = 2 * 1024 * 1024;
// A shard has at most 4,000 passages, and a packed vector takes 515 bytes.
const MAX_VECTORS_BYTES = 3 * 1024 * 1024;
// The words of all videos in one file, see video-search-words.js. One key, so older versions can expire.
const WORDS_KEY = "transcripts/results/search-v1/library-words.json.gz";
const MAX_WORDS_FILE_BYTES = 24 * 1024 * 1024;
const MAX_WORDS_BYTES = 64 * 1024 * 1024;
const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const shardKey = (digest) => `transcripts/results/search-v1/${digest}.json`;
const vectorsKey = (digest) => `transcripts/results/search-v1/${digest}-vectors.json`;

function createVideoSearchShardStorage(config, dependencies = {}) {
  const s3 =
    dependencies.s3 ??
    new S3Client(
      cloudClientConfig({
        region: config.region,
        maxAttempts: 3,
        credentials: createAwsRoleCredentialProvider({
          roleArn: config.controlRoleArn,
          audience: config.audience,
          region: config.region,
        }),
      }),
    );
  const location = (Key) => ({ Bucket: config.bucket, Key, ExpectedBucketOwner: config.accountId });
  async function write(Key, Body, options, kind) {
    const result = await s3.send(
      new PutObjectCommand({
        ...location(Key),
        Body,
        CacheControl: "private, no-store",
        ServerSideEncryption: "AES256",
        ...options,
      }),
    );
    if (!result.VersionId) throw new Error(`search_${kind}_version_missing`);
    return { digest: hash(Body), objectVersion: result.VersionId };
  }
  async function readExact(Key, descriptor, limit, kind) {
    if (!/^[a-f0-9]{64}$/.test(descriptor?.digest ?? "") || !descriptor.objectVersion)
      throw new Error(`search_${kind}_invalid`);
    const response = await s3.send(new GetObjectCommand({ ...location(Key), VersionId: descriptor.objectVersion }));
    const buffers = [];
    let bytes = 0;
    try {
      if (response.ContentLength > limit) throw new Error(`search_${kind}_too_large`);
      for await (const chunk of response.Body) {
        const buffer = Buffer.from(chunk);
        bytes += buffer.length;
        if (bytes > limit) throw new Error(`search_${kind}_too_large`);
        buffers.push(buffer);
      }
    } finally {
      response.Body?.destroy?.();
    }
    const body = Buffer.concat(buffers);
    if (hash(body) !== descriptor.digest) throw new Error(`search_${kind}_digest_mismatch`);
    return body;
  }
  // The newest words file this instance read or wrote. A search asks the state document first, so it is never served
  // after a newer one.
  let words = {};
  return {
    async put(content) {
      const Body = JSON.stringify(content);
      if (Buffer.byteLength(Body) > MAX_SHARD_BYTES) throw new Error("search_shard_too_large");
      return write(shardKey(hash(Body)), Body, { ContentType: "application/json" }, "shard");
    },
    async read(descriptor) {
      const body = await readExact(shardKey(descriptor?.digest), descriptor, MAX_SHARD_BYTES, "shard");
      const content = JSON.parse(body.toString("utf8"));
      if (content.schema !== 1 || !Array.isArray(content.chunks)) throw new Error("search_shard_invalid");
      return content;
    },
    async putVectors(content) {
      const Body = JSON.stringify(content);
      if (Buffer.byteLength(Body) > MAX_VECTORS_BYTES) throw new Error("search_vectors_too_large");
      return write(vectorsKey(hash(Body)), Body, { ContentType: "application/json" }, "vectors");
    },
    async readVectors(descriptor) {
      const body = await readExact(vectorsKey(descriptor?.digest), descriptor, MAX_VECTORS_BYTES, "vectors");
      return JSON.parse(body.toString("utf8"));
    },
    async putWords(content) {
      const text = Buffer.from(JSON.stringify(content));
      const Body = await gzip(text);
      if (text.length > MAX_WORDS_BYTES || Body.length > MAX_WORDS_FILE_BYTES)
        throw new Error("search_words_too_large");
      const file = await write(WORDS_KEY, Body, { ContentType: "application/gzip" }, "words");
      words = { objectVersion: file.objectVersion, content: Promise.resolve(content) };
      return file;
    },
    async readWords(descriptor) {
      if (words.objectVersion && words.objectVersion === descriptor?.objectVersion) return words.content;
      const content = (async () => {
        const body = await readExact(WORDS_KEY, descriptor, MAX_WORDS_FILE_BYTES, "words");
        const value = JSON.parse((await gunzip(body, { maxOutputLength: MAX_WORDS_BYTES })).toString("utf8"));
        if (value.schema !== 1 || !value.videos) throw new Error("search_words_invalid");
        return value;
      })();
      const entry = { objectVersion: descriptor?.objectVersion, content };
      words = entry;
      // A failed read must not stay for the next search.
      content.catch(() => {
        if (words === entry) words = {};
      });
      return content;
    },
  };
}

module.exports = { createVideoSearchShardStorage, hash, MAX_SHARD_BYTES };
