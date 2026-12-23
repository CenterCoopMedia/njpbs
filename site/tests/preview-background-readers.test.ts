// @vitest-environment node
import { createRequire } from "node:module";
import { Readable } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { previewBackgroundReaders } from "../scripts/preview-background-readers";

// The same firebase-admin copy that functions/lib loads.
const load = createRequire(new URL("../../functions/lib/post-background-storage.js", import.meta.url));
const { deleteApp, getApps, initializeApp } = load("firebase-admin/app");
const { getStorage } = load("firebase-admin/storage");
const { createPostBackgroundStorage } = load("./post-background-storage.js");
const key = "post-background-v1/external-inputs/SSSSSSSSSSSSSSSSSSSS/spotlight-news.json";

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(getApps().map(deleteApp));
});

it("reads the reporting input when the runtime has a named Firebase app only", async () => {
  const app = initializeApp({ projectId: "demo-njpbs" }, "cms-preview-cloud");
  const file = Object.getPrototypeOf(getStorage(app).bucket("demo-background").file(key));
  const reads: string[] = [];
  vi.spyOn(file, "createReadStream").mockImplementation(function (this: { name: string; bucket: { name: string } }) {
    reads.push(`${this.bucket.name}/${this.name}`);
    return Readable.from([Buffer.from("reporting")]);
  });
  const readers = previewBackgroundReaders({} as never, "demo-background", app);
  expect((await readers.readReportingInput(key)).toString()).toBe("reporting");
  expect(reads).toEqual([`demo-background/${key}`]);
  // Without the app, the same read fails before it reaches the bucket.
  await expect(createPostBackgroundStorage("demo-background").get(key)).rejects.toThrow(/default Firebase app/);
  expect(reads).toHaveLength(1);
});
