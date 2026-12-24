// @vitest-environment node

import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { type GetObjectCommand, PutObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import { expect, it, vi } from "vitest";
import { createCmsPublicationCloudStorage } from "../scripts/cms-publication-cloud-storage";
import { publicationTarget } from "../../functions/lib/publication-target.js";

const QUEUE_ID = "11111111111111111111";
const INPUT = Buffer.from('{"frozen":true}\n');
const sha256 = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
const PREFIX = `publication/${QUEUE_ID}`;

it("keeps development inputs in its exact private bucket", async () => {
  const target = publicationTarget("development");
  const boundary = s3();
  const { send } = boundary;
  const storage = createCmsPublicationCloudStorage({ target, client: boundary.client });
  await storage.freezeInput(QUEUE_ID, INPUT);
  expect(send).toHaveBeenCalledTimes(2); // Conditional put followed by digest-checked readback.
  for (const [command] of send.mock.calls as unknown as [{ input: { Bucket: string } }][]) {
    expect(command.input.Bucket).toBe(target.publicationBucket);
  }
  expect(() =>
    createCmsPublicationCloudStorage({
      target: { ...target, publicationBucket: publicationTarget().publicationBucket },
      client: { send } as unknown as S3Client,
    }),
  ).toThrow("mixed publication target");
});

type StoredObject = {
  bytes: Buffer;
  ContentLength: number;
  ContentType?: string;
  CacheControl?: string;
  Metadata?: Record<string, string>;
};

function s3() {
  const objects = new Map<string, StoredObject>();
  const send = vi.fn(async (command: GetObjectCommand | PutObjectCommand) => {
    const key = command.input.Key!;
    if (command instanceof PutObjectCommand) {
      if (command.input.IfNoneMatch === "*" && objects.has(key)) {
        throw { $metadata: { httpStatusCode: 412 } };
      }
      const bytes = Buffer.from(command.input.Body as Buffer);
      objects.set(key, {
        bytes,
        ContentLength: bytes.length,
        ContentType: command.input.ContentType,
        CacheControl: command.input.CacheControl,
        Metadata: command.input.Metadata,
      });
      return {};
    }
    const stored = objects.get(key);
    if (!stored) throw { $metadata: { httpStatusCode: 404 } };
    return {
      ...stored,
      Body: {
        transformToWebStream: () => Readable.toWeb(Readable.from([stored.bytes])),
      },
    };
  });
  const client = { send } as unknown as S3Client;
  return {
    client,
    objects,
    send,
    storage: createCmsPublicationCloudStorage({ client }),
  };
}

it("freezes the first input and returns it on a conflicting retry", async () => {
  const cloud = s3();

  await expect(cloud.storage.readInput(QUEUE_ID)).resolves.toBeNull();
  await expect(cloud.storage.freezeInput(QUEUE_ID, INPUT)).resolves.toEqual(INPUT);
  await expect(cloud.storage.freezeInput(QUEUE_ID, Buffer.from("different\n"))).resolves.toEqual(INPUT);
  await expect(cloud.storage.readInput(QUEUE_ID)).resolves.toEqual(INPUT);

  const puts = cloud.send.mock.calls
    .map(([command]) => command)
    .filter((command) => command instanceof PutObjectCommand);
  expect(puts).toHaveLength(2);
  expect(puts.every((command) => command.input.IfNoneMatch === "*")).toBe(true);
  expect(cloud.objects.get(`${PREFIX}/input.json`)?.bytes).toEqual(INPUT);
});
