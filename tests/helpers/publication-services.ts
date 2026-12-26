// Stand-ins for the outside services of the publisher container: the sandboxed site build, the Git checkout of its
// image, the private preview bucket and the public publication receipt. Everything that reads the database is real.
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import type { S3Client } from "@aws-sdk/client-s3";

// The container's refresh, preview copy and publishing pass run side by side, and wakes that come close together join.
// The reads then depend on the speed of the machine. Here one of them ends, with its wakes, before the next one starts.
export const wakes = { settled: async () => {} };
function inOrder() {
  let last: Promise<unknown> = Promise.resolve();
  return <Input extends unknown[], Result>(work: (...input: Input) => Promise<Result>) =>
    (...input: Input) => {
      const result = last.then(() => work(...input)).finally(() => wakes.settled());
      last = result.catch(() => {});
      return result;
    };
}
export const oneAtATime = inOrder();

// The function checks the Post and the homepage side by side. The homepage check starts after the Post check here.
const require = createRequire(import.meta.url);
const post = require("../../functions/lib/no-build-post-recovery.js");
const page = require("../../functions/lib/no-build-page-recovery.js");
const checkInOrder = inOrder();
post.recoverNoBuildPostDetail = checkInOrder(post.recoverNoBuildPostDetail);
page.recoverNoBuildHomeRefresh = checkInOrder(page.recoverNoBuildHomeRefresh);

type Input = { retainedInputDirectory?: string };

export async function buildNoBuildCloudPreviewProjection({ retainedInputDirectory }: Input, output: string) {
  // Private like the real build's folder, or the container refuses it when the umask is 0022, as in CI.
  await mkdir(output, { recursive: true, mode: 0o700 });
  await copyFile(path.join(retainedInputDirectory!, "input.json"), path.join(output, "public-context.json"));
}

const outputs = [
  "index.html",
  "posts/index.html",
  "authors/example/index.html",
  "feeds/news.xml",
  "api/v1/content.json",
  "sitemap-index.xml",
  "pagefind/pagefind.js",
  "search/meaning-index.json",
];
export async function buildNoBuildCloudBackground({ retainedInputDirectory }: Input, dist: string) {
  for (const file of outputs) {
    const destination = path.join(dist, file);
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, `Fixture ${file}`);
  }
  for (const file of ["artifact-inventory.json", "public-context.json"])
    await writeFile(path.join(retainedInputDirectory!, file), "{}");
}

export function previewServices(commitSha: string) {
  const objects = new Map<string, Uint8Array>();
  const client = {
    async send({ input }: { input: { Key: string; Body?: Uint8Array } }) {
      if (input.Body) return void objects.set(input.Key, input.Body);
      const bytes = objects.get(input.Key);
      if (!bytes) throw Object.assign(new Error("Missing"), { $metadata: { httpStatusCode: 404 } });
      return { ContentLength: bytes.length, Body: { transformToWebStream: () => new Response(bytes as never).body } };
    },
  } as unknown as S3Client;
  const receipt = {
    schemaVersion: 1,
    digestAlgorithm: "sha256",
    buildBatchId: `cms-${"C".repeat(20)}`,
    generation: 1,
    commitSha,
    artifactDigest: "c".repeat(64),
    artifactReceiptDigest: "d".repeat(64),
    mediaManifestDigest: "e".repeat(64),
  };
  return { client, requestPublication: async () => JSON.stringify(receipt) };
}
