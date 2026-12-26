// @vitest-environment node
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { buildSearchIndex, searchThatNeedsItsFiles, writeSearchFiles } from "../scripts/build-with-production-sync.mjs";
import { decodePagefindFragment } from "../src/lib/pagefind-index";

// Written in neither address order nor its reverse.
const slugs = ["m", "b", "z", "a", "q", "k", "story-9", "story-10"];
const page = (slug: string, index: number) =>
  `<html lang="en"><head><title>${slug}</title></head><body><main data-pagefind-body><h1>${slug}</h1>` +
  `<p data-pagefind-filter="kind:${index}">school budget ${slug}</p></main></body></html>`;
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
  const listed = (files: Map<string, Buffer>) =>
    [...files]
      .map(([name, bytes]) => `${name} ${bytes.length} ${createHash("sha256").update(bytes).digest("hex")}`)
      .sort();
  for (const folder of ["index/", "filter/"]) expect(listed(first).some((file) => file.startsWith(folder))).toBe(true);
  expect(listed(second)).toEqual(listed(first));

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

it("ranks headline matches before passing mentions and honors filters", async () => {
  const articles = [
    ["school-budget", "School budget approved", "The board published its plan after a public hearing.", "education"],
    ["city-notes", "News from city hall", "The council will discuss a school budget next month.", "local"],
    ["flood-warning", "Flood warning for river towns", "Residents can check road closures before travel.", "weather"],
    ["community-calendar", "Community calendar", "A workshop explains how a flood warning is issued.", "local"],
  ];
  const files = await build(
    "ranking",
    articles.map(([slug, title, body, kind]) => [
      slug,
      `<html lang="en"><head><title>${title}</title></head><body><main data-pagefind-body><h1>${title}</h1>` +
        `<p data-pagefind-filter="kind:${kind}">${body}</p></main></body></html>`,
    ]),
  );
  vi.stubGlobal("fetch", async (input: string) => {
    const file = files.get(new URL(input).pathname.slice("/pagefind/".length));
    return file ? new Response(new Uint8Array(file)) : new Response(null, { status: 404 });
  });
  try {
    const pagefind = await import(pathToFileURL(path.join(root, "ranking/pagefind/pagefind.js")).href);
    await pagefind.options({ basePath: "https://example.org/pagefind/" });
    const cases = [
      { query: "school budget", slugs: ["school-budget", "city-notes"] },
      { query: "flood warning", slugs: ["flood-warning", "community-calendar"] },
      { query: "school budget", filters: { kind: "local" }, slugs: ["city-notes"] },
      { query: "flood warning", filters: { kind: "weather" }, slugs: ["flood-warning"] },
    ];
    for (const { query, filters, slugs: expected } of cases) {
      const { results } = await pagefind.search(query, { filters });
      const matches = await Promise.all(results.map((result: { data(): Promise<{ url: string }> }) => result.data()));
      expect(matches.map(({ url }) => new URL(url).pathname)).toEqual(expected.map((slug) => `/posts/${slug}/`));
    }
    await pagefind.destroy();
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each(["index", "filter"])("reports a missing %s file as a failed search", async (folder) => {
  const directory = `missing-${folder}`;
  const files = await build(directory, pages);
  let missing = false;
  vi.stubGlobal("fetch", async (input: string) => {
    const name = String(input).split("?")[0].split("/pagefind/")[1];
    return missing && name.startsWith(`${folder}/`)
      ? new Response("Not found", { status: 404 })
      : new Response(new Uint8Array(files.get(name)!));
  });
  const report = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const pagefind = await import(pathToFileURL(path.join(root, directory, "pagefind/pagefind.js")).href);
    const options = { basePath: "https://example.org/pagefind/" };
    const search = () => pagefind.search("budget", { filters: { kind: "0" } });
    await pagefind.options(options);
    expect((await search()).results.length).toBeGreaterThan(0);
    missing = true;
    await pagefind.destroy();
    await pagefind.options(options);
    await expect(search()).rejects.toThrow();
    expect(report).toHaveBeenCalledWith(expect.stringContaining(`/pagefind/${folder}/`));
  } finally {
    vi.unstubAllGlobals();
    report.mockRestore();
  }
});

it("stops the build at a changed Pagefind script", () => {
  const script = (text: string) => [{ path: "pagefind-worker.js", content: Buffer.from(text) }];
  expect(() => searchThatNeedsItsFiles(script("const other = 1;"))).toThrow(
    "pagefind-worker.js no longer has the expected load_index_chunk rejection handler",
  );
});

it("stops the build at a search file that is empty or not whole, and names it", async () => {
  const directory = path.join(root, "files");
  await writeSearchFiles(directory, [{ path: "index/a.pf_index", content: Buffer.from("abc") }]);
  expect(await readFile(path.join(directory, "index/a.pf_index"), "utf8")).toBe("abc");
  await expect(
    writeSearchFiles(directory, [{ path: "pagefind-entry.json", content: Buffer.alloc(0) }]),
  ).rejects.toThrow("pagefind-entry.json has 0 bytes");
  const short = Object.defineProperty(Buffer.from("abc"), "length", { value: 4 });
  await expect(writeSearchFiles(directory, [{ path: "pagefind.js", content: short }])).rejects.toThrow(
    "pagefind.js has 3 bytes on the disk and 4 in the index",
  );
});
