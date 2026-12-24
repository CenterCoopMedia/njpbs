import { cloudflareR2Endpoint } from "./cloudflare-account.mjs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { previewOutputTarget } from "./preview-output-target.mjs";

const require = createRequire(new URL("../../functions/package.json", import.meta.url));
const { S3Client, PutObjectCommand, HeadObjectCommand } = require("@aws-sdk/client-s3");
const { isConditionalConflict, normalizeMetadata, r2ClientConfig } = require("./lib/r2-media.js");
const CACHE_CONTROL = "private, no-store, max-age=0";
// The bucket has no public origin. The serving Worker supplies the validated
// extension's content type; storage itself never interprets executable content.
const CONTENT_TYPE = "application/octet-stream";
const UPLOAD_CONCURRENCY = 8;

function previewObjects(artifact, target) {
  const match = new RegExp(`^${target.origin.replaceAll(".", "\\.")}\\/p\\/([A-Za-z0-9]{20})\\/$`).exec(
    artifact.previewUrl,
  );
  if (!match || !artifact.pageUrl.startsWith(artifact.previewUrl) || !(artifact.files instanceof Map)) {
    throw new Error("Invalid private preview upload identity");
  }
  const queueId = match[1];
  const pageFile = `${artifact.pageUrl.slice(artifact.previewUrl.length)}index.html`;
  const assets = [];
  let html;
  let expiry;
  for (const [file, object] of artifact.files) {
    const metadata = object.customMetadata;
    if (
      typeof file !== "string" ||
      file.split("/").some((segment) => !/^[A-Za-z0-9._~-]+$/.test(segment) || segment === "." || segment === "..") ||
      object.key !== `v1/${queueId}/${file}` ||
      !Buffer.isBuffer(object.body) ||
      object.sha256 !== createHash("sha256").update(object.body).digest("hex") ||
      metadata?.schema !== "njpbs-preview-v1" ||
      metadata.queueid !== queueId ||
      !/^\d{13}$/.test(metadata.expiresatms) ||
      Number(metadata.expiresatms) <= Date.now()
    ) {
      throw new Error("Invalid private preview upload object");
    }
    expiry ??= metadata.expiresatms;
    if (metadata.expiresatms !== expiry) throw new Error("Preview object expiries differ");
    if (/\.html$/i.test(file)) {
      if (html || file !== pageFile) throw new Error("Preview upload includes another page");
      html = object;
    } else assets.push(object);
  }
  if (!html) throw new Error("Preview upload is missing its page");
  return { assets, html };
}

async function putImmutableObject(client, object, abortSignal, bucket) {
  if (Number(object.customMetadata.expiresatms) <= Date.now()) throw new Error("Preview upload expired");
  const Metadata = {
    schema: object.customMetadata.schema,
    queueid: object.customMetadata.queueid,
    expiresatms: object.customMetadata.expiresatms,
    sha256: object.sha256,
  };
  const identity = { Bucket: bucket, Key: object.key };
  try {
    await client.send(
      new PutObjectCommand({
        ...identity,
        Body: object.body,
        ContentLength: object.body.length,
        ContentType: CONTENT_TYPE,
        CacheControl: CACHE_CONTROL,
        Metadata,
        IfNoneMatch: "*",
      }),
      { abortSignal },
    );
  } catch (error) {
    if (!isConditionalConflict(error)) throw error;
    const stored = await client.send(new HeadObjectCommand(identity), { abortSignal });
    const metadata = normalizeMetadata(stored.Metadata);
    if (
      stored.ContentLength !== object.body.length ||
      stored.ContentType !== CONTENT_TYPE ||
      stored.CacheControl !== CACHE_CONTROL ||
      Object.entries(Metadata).some(([name, value]) => metadata[name] !== value)
    ) {
      throw new Error("Existing preview object does not match the frozen artifact");
    }
  }
}

/** Immutable assets first, HTML last. Await every in-flight request before
 * reporting failure, so the processor cannot finalize while uploads still run.
 * Credentials stay in this operator, never in the renderer environment.
 */
/** @param {any} artifact
 * @param {{ accessKeyId?: string, secretAccessKey?: string, client?: any, concurrency?: number, target?: import("./preview-output-target.mjs").PreviewOutputTarget }} [options] */
export async function uploadPrivatePreview(artifact, options = {}) {
  const {
    accessKeyId,
    secretAccessKey,
    client,
    concurrency = UPLOAD_CONCURRENCY,
    target = previewOutputTarget(),
  } = options;
  const selected = previewOutputTarget(target.environment, target.projectId);
  if (target.bucket !== selected.bucket || target.origin !== selected.origin)
    throw new Error("Private preview output target differs");
  const { assets, html } = previewObjects(artifact, selected);
  if (!client && (!accessKeyId || !secretAccessKey))
    throw new Error("Private preview storage credentials are required");
  const storage =
    client ??
    new S3Client({
      ...r2ClientConfig({ endpoint: cloudflareR2Endpoint(), accessKeyId, secretAccessKey }),
      maxAttempts: 3,
    });
  const abortSignal = AbortSignal.timeout(120_000);
  try {
    let next = 0;
    let failed = false;
    const uploadAssets = async () => {
      while (!failed && next < assets.length) {
        const object = assets[next++];
        try {
          await putImmutableObject(storage, object, abortSignal, selected.bucket);
        } catch (error) {
          failed = true;
          throw error;
        }
      }
    };
    const results = await Promise.allSettled(
      Array.from({ length: Math.min(concurrency, assets.length) }, uploadAssets),
    );
    const failure = results.find((result) => result.status === "rejected");
    if (failure) throw failure.reason;
    await putImmutableObject(storage, html, abortSignal, selected.bucket);
  } finally {
    if (!client) storage.destroy();
  }
}
