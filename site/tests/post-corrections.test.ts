import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import {
  POST_CORRECTION_TEXT_MAX,
  postCorrections,
  postCorrectionsError,
  publicPostCorrectionsError,
} from "../../packages/content-core/src/post-corrections";
import { projectCmsPost } from "../src/lib/cms-posts-projection";
import { createExternalContentManifest, renderExternalContentRss } from "../src/lib/external-content-feed";
import { correctionNotes } from "../src/lib/post-corrections";

const { createPublishedSnapshot } = createRequire(import.meta.url)("../../functions/lib/publish-snapshot.js");
const correction = { date: "2026-12-23", text: "The vote was in 2025, not <2024>." };

describe("corrections on a draft", () => {
  it.each([
    [undefined, true],
    [[], true],
    [[correction, { date: "", text: "" }], true],
    [Array(10).fill(correction), true],
    [Array(11).fill(correction), false],
    [[{ ...correction, date: "2026-02-30" }], false],
    [[{ ...correction, text: "a".repeat(POST_CORRECTION_TEXT_MAX + 1) }], false],
    [[{ ...correction, by: "editor-1" }], false],
    [[correction.text], false],
    [correction, false],
    [null, false],
  ])("accepts or refuses %#", (value, valid) => {
    expect(postCorrectionsError(value) === null).toBe(valid);
  });
});

describe("corrections on a public story", () => {
  it.each([
    [undefined, null],
    [[correction], null],
    [[{ ...correction, date: "2026-12-24" }], null],
    [[{ ...correction, text: "  " }], "Write the text of each correction, or remove the empty one."],
    [[{ ...correction, date: "" }], "Choose a date for each correction."],
    [[{ ...correction, date: "2026-12-25" }], "A correction cannot have a date after the day the story is published."],
  ])("checks %j on Dec. 24", (value, error) => {
    expect(publicPostCorrectionsError(value, "2026-12-24")).toBe(error);
  });

  it("leaves unfinished and malformed corrections off the page", () => {
    expect(postCorrections([{ date: "2026-12-24", text: " " }, correction])).toEqual([correction]);
    expect(postCorrections("The vote was in 2025.")).toEqual([]);
  });
});

describe("a published story with a correction", () => {
  const snapshot = (corrections: unknown, options = {}) =>
    createPublishedSnapshot({
      collection: "cmsPosts",
      document: {
        type: "post",
        title: "County vote",
        slug: "county-vote",
        previousSlugs: [],
        locale: "en",
        tags: [],
        date: "2026-11-01",
        editorialDateSource: "backdated",
        blocks: [],
        version: 4,
        corrections,
      },
      // 11:30 PM on Dec. 23 in New Jersey.
      publishedAt: "2026-12-24T04:30:00.000Z",
      publishedBy: "editor-1",
      ...options,
    });
  const project = (published: unknown) =>
    projectCmsPost(
      {
        id: "county-vote",
        type: "post",
        status: "published",
        publiclyVisible: true,
        publishAt: "2026-12-24T04:30:00.000Z",
        published,
      } as never,
      { now: new Date("2026-12-24T05:00:00.000Z") },
    )!;

  it("keeps the original date and shows the note on the page and in the feed", () => {
    const post = project(snapshot([correction]));
    expect(post).toMatchObject({ displayDate: "2026-11-01", updateShown: false, corrections: [correction] });
    expect(correctionNotes(post)).toEqual([
      { label: "Correction", date: "2026-12-23", day: "Dec. 23, 2026", text: correction.text },
    ]);
    const feed = createExternalContentManifest({ site: "https://njpbs.org", posts: [post], programs: [], authors: [] });
    expect(feed.items[0].contentHtml).toMatch(
      /^<p><strong>Correction, Dec\. 23, 2026:<\/strong> The vote was in 2025, not &lt;2024&gt;\.<\/p>/,
    );
    expect(renderExternalContentRss(feed)).toContain("Correction, Dec. 23, 2026:");
  });

  it("says it in Spanish on a Spanish edition", () => {
    expect(correctionNotes({ locale: "es", corrections: [correction] })[0]).toMatchObject({
      label: "Corrección",
      day: "23 de diciembre de 2026",
    });
  });

  it("uses the New Jersey day of the publication and refuses an unfinished correction", () => {
    expect(() => snapshot([{ ...correction, date: "2026-12-24" }])).toThrow("after the day the story is published");
    expect(() => snapshot([{ date: "2026-12-23", text: "" }])).toThrow("Write the text of each correction");
  });

  it("lets a private preview show a draft whose correction is not finished", () => {
    const published = snapshot([{ date: "2026-12-23", text: "" }], { allowIncompletePresentation: true });
    expect(project(published)).not.toHaveProperty("corrections");
  });

  it("adds nothing to a story without corrections", () => {
    expect(project(snapshot(undefined))).not.toHaveProperty("corrections");
    expect(project(snapshot([]))).not.toHaveProperty("corrections");
  });
});
