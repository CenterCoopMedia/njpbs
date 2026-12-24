// @vitest-environment node
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { afterAll, beforeAll, expect, it } from "vitest";
import { buildSearchIndex } from "../scripts/build-with-production-sync.mjs";
import { decodePagefindFragment } from "../src/lib/pagefind-index";

// Written in neither address order nor its reverse.
const slugs = ["m", "b", "z", "a", "q", "k", "story-9", "story-10"];
const page = (slug: string, index: number) =>
  `<html lang="en"><head><title>${slug}</title></head><body><main data-pagefind-body><h1>${slug}</h1>` +
  `<p data-pagefind-filter="kind:${index % 3}">school budget ${slug}</p></main></body></html>`;
const pages = slugs.map((slug, index) => [slug, page(slug, index)] as const);

let root: string;
const build = async (name: string, list: readonly (readonly [string, string])[]) => {
  const directory = path.join(root, name);
  for (const [slug, html] of list) {
    await mkdir(path.join(directory, "posts", slug), { recursive: true });
    await writeFile(path.join(directory, "posts", slug, "index.html"), html);
  }
  await buildSearchIndex(directory);
  const output = path.join(directory, "pagefind");
  const files = new Map<string, Buffer>();
  for (const entry of await readdir(output, { recursive: true, withFileTypes: true }))
    if (entry.isFile()) {
      const file = path.join(entry.parentPath, entry.name);
      files.set(path.relative(output, file), await readFile(file));
    }
  return files;
};

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "search-index-order-"));
});
afterAll(() => rm(root, { recursive: true, force: true }));

it("gives equal search files for equal pages, whatever order the disk holds them in", async () => {
  const first = await build("first", pages);
  const second = await build("second", [...pages].reverse());
  // Pagefind writes filter values in a random order, and these files name the filter files.
  const stable = (files: Map<string, Buffer>) =>
    [...files].filter(([name]) => !/^filter\/|\.pf_meta$|^pagefind-entry\.json$/.test(name)).sort();
  expect(stable(first).some(([name]) => name.startsWith("index/"))).toBe(true);
  // A digest for each name, so a failure names the file that differs.
  const digests = (files: Map<string, Buffer>) =>
    Object.fromEntries(
      stable(files).map(([name, bytes]) => [
        name,
        `${bytes.length} ${createHash("sha256").update(bytes).digest("hex")}`,
      ]),
    );
  expect(digests(second)).toEqual(digests(first));
  expect(stable(first).filter(([, bytes]) => bytes.length === 0)).toEqual([]);

  // The page numbers follow the addresses, so they do not depend on the disk.
  const meta = gunzipSync([...first].find(([name]) => name.endsWith(".pf_meta"))![1]);
  const numbered = [...first]
    .filter(([name]) => name.startsWith("fragment/"))
    .map(([name, bytes]) => ({
      position: meta.indexOf(path.basename(name, ".pf_fragment")),
      url: decodePagefindFragment(bytes).url,
    }))
    .sort((one, other) => one.position - other.position);
  expect(numbered.every(({ position }) => position > 0)).toBe(true);
  expect(numbered.map(({ url }) => url)).toEqual([...slugs].sort().map((slug) => `/posts/${slug}/`));
});
