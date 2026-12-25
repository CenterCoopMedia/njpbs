// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { extractPassages } from "../src/search/build-corpus";
const page = (body: string, ignore = "") =>
  `<html ${ignore}><head><title>Guide</title></head><body><main data-pagefind-body>${body}</main></body></html>`;
describe("meaning search corpus boundary", () => {
  it("excludes private, noindex and ignored content from public passages", () => {
    for (const url of ["/wiki/secret/", "/admin/docs/", "/prototype/", "/design-system/"])
      expect(extractPassages(page("<p>secret</p>"), url, "public")).toEqual([]);
    expect(extractPassages(page("<p>draft</p>", 'data-pagefind-ignore="all"'), "/draft/", "public")).toEqual([]);
    expect(
      extractPassages(
        page("<p>public words</p><section data-pagefind-ignore><p>private transcript</p></section>"),
        "/about/",
        "public",
      )
        .map((p) => p.text)
        .join(" "),
    ).toBe("public words");
  });
  it("honors rendered robots exclusions independently of Pagefind attributes", () => {
    const html = page("<p>retired draft</p>").replace("<head>", '<head><meta content="noindex, follow" name="robots">');
    expect(extractPassages(html, "/retired/", "public")).toEqual([]);
  });
  it("indexes guide sections only in its separate scope with anchors", () => {
    const html = page(
      '<h1>Publishing</h1><h2 id="schedule">Schedule a story</h2><p>Choose a New York publication time.</p>',
      'data-pagefind-ignore="all"',
    );
    expect(extractPassages(html, "/admin/docs/publishing/", "guide")).toMatchObject([
      {
        url: "/admin/docs/publishing/#schedule",
        title: "Publishing: Schedule a story",
        text: "Choose a New York publication time.",
      },
    ]);
    expect(extractPassages(html, "/about/", "guide")).toEqual([]);
  });
  it("keeps passage size bounded and covers the middle of long pages", () => {
    const parts = Array.from({ length: 1000 }, (_, i) => `word${i}`).join(" ");
    const passages = extractPassages(page(`<p>${parts}</p>`), "/long/", "public");
    expect(passages.every((p) => p.text.split(" ").length <= 180)).toBe(true);
    expect(passages.map((p) => p.text).join(" ")).toContain("word500");
    expect(new Set(passages.map((p) => p.id)).size).toBe(passages.length);
  });
  it("gives an id of its own to each section with the same words", () => {
    const section = (heading: string) => `<h2>${heading}</h2><p>Source: AP</p>`;
    const passages = extractPassages(
      page(`<h1>Results</h1>${section("U.S. Senate")}${section("House races")}${section("House races")}`),
      "/results/",
      "public",
    );
    expect(passages.map((p) => p.title)).toEqual(["Results: U.S. Senate", "Results: House races"]);
    expect(new Set(passages.map((p) => p.id)).size).toBe(2);
  });
  // The site removes each passage with no source from its stored index while any Post is withdrawn.
  it("names a source only for pages that do not copy the text of a Post", () => {
    const source = (file: string) => readFileSync(new URL(`../src/pages/${file}`, import.meta.url), "utf8");
    expect(source("_external-content/api-reference.astro")).toContain('meaningSearchSource="/api/"');
    // The Schedule is a Page: its own address lets a withdrawal of that Page remove it.
    expect(source("schedule/[...schedule].astro")).toContain(
      'meaningSearchSource={cmsSchedule?.data.path ?? "/schedule/"}',
    );
    // Home and author pages list Posts by title and summary, so a removed Post could stay in them.
    for (const file of ["index.astro", "authors/[...slug].astro"])
      expect(source(file), file).not.toContain("meaningSearchSource");
  });
});
