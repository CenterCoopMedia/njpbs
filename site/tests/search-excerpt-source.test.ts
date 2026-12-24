// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { renderPostBranding } from "../../packages/content-core/src/post-branding";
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

it("still finds a page by the parts that the excerpt leaves out", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "search-excerpt-source-"));
  const server = createServer(async (request, response) => {
    const file = path.join(directory, path.normalize(new URL(request.url!, "http://localhost").pathname));
    response.end(await readFile(file));
  });
  try {
    const page = (parts: string, label = "") =>
      `<html lang="en"><body><main data-pagefind-body>${label}<h1>Congress Hall</h1>${parts}<p>A tour of a landmark.</p></main></body></html>`;
    await writeFile(
      path.join(directory, "video.html"),
      page(
        `<p data-pagefind-ignore><span data-pagefind-meta="program" data-pagefind-filter="show">Jersey Tales</span></p>
        <p data-pagefind-ignore data-pagefind-meta="byline">By Example Author</p>`,
        renderPostBranding(true, "headline", {
          id: "elections",
          name: "Ballot Watch",
          href: "/elections/",
          backgroundColor: "#123456",
          textColor: "#ffffff",
          retired: false,
        }),
      ),
    );
    // Pagefind falls back to a shorter word when it finds none, so a hit counts only next to a page that lacks the word.
    await writeFile(path.join(directory, "other.html"), page(""));
    await buildSearchIndex(directory);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const pagefind = await import(/* @vite-ignore */ path.join(directory, "pagefind/pagefind.js"));
    await pagefind.options({ basePath: `http://127.0.0.1:${(server.address() as AddressInfo).port}/pagefind/` });

    const search = async (query: string | null, options = {}) => {
      const { results } = await pagefind.search(query, options);
      return (await Promise.all(results.map((result: { data: () => Promise<unknown> }) => result.data()))) as {
        url: string;
        content: string;
      }[];
    };

    expect(await search("landmark")).toHaveLength(2);
    for (const query of ["tales", "example author", '"example author"', "spotlight", "ballot"]) {
      const found = await search(query);
      expect(
        found.map(({ url, content }) => [new URL(url).pathname, content]),
        query,
      ).toEqual([["/video.html", "Congress Hall. A tour of a landmark."]]);
    }
    expect((await search(null, { filters: { show: "Jersey Tales" } })).map(({ url }) => new URL(url).pathname)).toEqual(
      ["/video.html"],
    );
  } finally {
    server.close();
    await rm(directory, { recursive: true, force: true });
  }
});
