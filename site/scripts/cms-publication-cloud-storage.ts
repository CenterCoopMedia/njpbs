import { cloudflareR2Endpoint } from "./cloudflare-account.mjs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import {
  publicationTarget,
  assertPublicationTarget,
  type PublicationTarget,
} from "../../functions/lib/publication-target.js";
import { S3Client, GetObjectCommand, PutObjectCommand, HeadBucketCommand } from "@aws-sdk/client-s3";

const require = createRequire(new URL("../../functions/package.json", import.meta.url));
const { isConditionalConflict, normalizeMetadata, r2ClientConfig } = require("./lib/r2-media.js");
const MAX_OBJECT_BYTES = 64 * 1024 * 1024;
const CACHE_CONTROL = "private, no-store, max-age=0";
const CONTENT_TYPE = "application/octet-stream";
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

export interface CloudPublicationIdentity {
  queueId: string;
  commitSha: string;
  buildBatchId: string;
  inputSha256: string;
}
function prefix(queueId: string) {
  if (!/^[A-Za-z0-9]{20}$/.test(queueId)) throw new Error("Invalid cloud publication queue identity");
  return `publication/${queueId}`;
}
/** Private immutable release inputs. */
export function createCmsPublicationCloudStorage({
  accessKeyId,
  secretAccessKey,
  client,
  target: configuredTarget = publicationTarget(),
}: {
  accessKeyId?: string;
  secretAccessKey?: string;
  client?: S3Client;
  target?: PublicationTarget;
}) {
  const target = assertPublicationTarget(configuredTarget);
  const BUCKET = target.publicationBucket;
  if (!client && (!accessKeyId || !secretAccessKey))
    throw new Error("Cloud publication storage credentials are required");
  const storage =
    client ??
    new S3Client({
      ...r2ClientConfig({
        endpoint: cloudflareR2Endpoint(),
        accessKeyId,
        secretAccessKey,
      }),
      maxAttempts: 3,
    });
  const options = () => ({ abortSignal: AbortSignal.timeout(60_000) });
  async function read(key: string): Promise<Buffer | null> {
    let object;
    try {
      object = await storage.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }), options());
    } catch (error) {
      if ((error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404) return null;
      throw error;
    }
    if (
      !object.Body ||
      !Number.isSafeInteger(object.ContentLength) ||
      object.ContentLength! < 0 ||
      object.ContentLength! > MAX_OBJECT_BYTES ||
      object.ContentType !== CONTENT_TYPE ||
      object.CacheControl !== CACHE_CONTROL
    ) {
      await object.Body?.transformToWebStream().cancel();
      throw new Error("Invalid cloud publication storage object");
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of object.Body.transformToWebStream()) {
      size += chunk.length;
      if (size > MAX_OBJECT_BYTES) throw new Error("Cloud publication storage object exceeds its size limit");
      chunks.push(Buffer.from(chunk));
    }
    const bytes = Buffer.concat(chunks, size);
    const metadata = normalizeMetadata(object.Metadata);
    if (
      size !== object.ContentLength ||
      metadata.schema !== "njpbs-publication-v1" ||
      metadata.sha256 !== digest(bytes)
    ) {
      throw new Error("Cloud publication storage bytes differ");
    }
    return bytes;
  }
  async function put(key: string, bytes: Buffer): Promise<Buffer> {
    if (!Buffer.isBuffer(bytes) || bytes.length > MAX_OBJECT_BYTES)
      throw new Error("Cloud publication object exceeds its size limit");
    try {
      await storage.send(
        new PutObjectCommand({
          Bucket: BUCKET,
          Key: key,
          Body: bytes,
          ContentLength: bytes.length,
          ContentType: CONTENT_TYPE,
          CacheControl: CACHE_CONTROL,
          Metadata: { schema: "njpbs-publication-v1", sha256: digest(bytes) },
          IfNoneMatch: "*",
        }),
        options(),
      );
    } catch (error) {
      if (!isConditionalConflict(error)) throw error;
    }
    const stored = await read(key);
    if (!stored) throw new Error("Cloud publication upload was not retained");
    return stored;
  }
  return {
    target,
    assertReady: async () => {
      await storage.send(new HeadBucketCommand({ Bucket: BUCKET }), options());
    },
    readInput: (queueId: string) => read(`${prefix(queueId)}/input.json`),
    freezeInput: (queueId: string, bytes: Buffer) => put(`${prefix(queueId)}/input.json`, bytes),
    close: () => {
      if (!client) storage.destroy();
    },
  };
}
