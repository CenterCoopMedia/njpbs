// @vitest-environment node
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { expect, it } from "vitest";
import { buildSearchIndex } from "../scripts/build-with-production-sync.mjs";

const source = (name: string) => readFile(new URL(`../src/${name}`, import.meta.url), "utf8");

// The text under a search result starts at the story or the description. The search still finds these
// parts, because Pagefind also searches the metadata of a page.
it.each([
  ["components/PostByline.astro", '<p class="post-byline"', "byline"],
  ["components/PostImageCaption.astro", '<span class="post-image-credit"', "credit"],
  ["components/PostPage.astro", '<p class="post-head__eyebrow"', "section"],
  ["components/SpecialReportPost.astro", '<div class="special-report__brand"', "section"],
  ["components/MultimediaFeaturePost.astro", '<div class="multimedia-feature__brand"', "section"],
  ["components/InteractiveDataPost.astro", '<div class="interactive-data__brand"', "section"],
  ["pages/watch/programs/[...slug].astro", '<p class="video-page__captions"', "captions"],
])("%s keeps %s out of the excerpt", async (file, element, key) => {
  expect(await source(file)).toContain(`${element} data-pagefind-ignore data-pagefind-meta="${key}">`);
});

it.each([
  ["components/PostPage.astro", '<footer class="post-topics"'],
  ["components/SpecialReportPost.astro", '<footer class="special-report__topics"'],
  ["components/MultimediaFeaturePost.astro", '<footer class="multimedia-feature__topics"'],
  ["components/InteractiveDataPost.astro", '<div class="interactive-data__rail-section"'],
])("%s keeps its categories and tags out of the excerpt", async (file, element) => {
  const text = await source(file);
  expect(text).toContain(`${element} data-pagefind-ignore>`);
  expect(text).toMatch(/<h2>Categories<\/h2>\s*<ul data-pagefind-meta="categories"/);
  expect(text).toMatch(/<h2>Tags<\/h2>\s*<ul data-pagefind-meta="tags"/);
});

it("still records metadata and filters inside the parts that the excerpt leaves out", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "search-excerpt-source-"));
  try {
    await writeFile(
      path.join(directory, "index.html"),
      `<html lang="en"><body><main data-pagefind-body><h1>Congress Hall</h1>
        <p data-pagefind-ignore><span data-pagefind-meta="program" data-pagefind-filter="show">Tales</span></p>
        <p>A tour of a landmark.</p></main></body></html>`,
    );
    await buildSearchIndex(directory);
    const fragments = path.join(directory, "pagefind", "fragment");
    const [file] = await readdir(fragments);
    const bytes = gunzipSync(await readFile(path.join(fragments, file!))).toString();
    const fragment = JSON.parse(bytes.slice(bytes.indexOf("{")));
    expect(fragment.content).toBe("Congress Hall. A tour of a landmark.");
    expect(fragment.meta).toMatchObject({ title: "Congress Hall", program: "Tales" });
    expect(fragment.filters).toMatchObject({ show: ["Tales"] });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
