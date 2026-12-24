import { describe, expect, it } from "vitest";
import type { PageBlock } from "../../packages/content-core/src/content-model";
import type { RenderedContentGroup } from "../../packages/content-core/src/content-row-render";
import { withPrivacyChoiceControl } from "../src/lib/privacy-choice-control";

const HEADING = '<h2 id="your-privacy-choices">Your privacy choices</h2>';
const leaf = (
  id: string,
  html: string,
  type = "prose",
  extra: { id?: string; layout?: PageBlock["layout"] } = {},
): RenderedContentGroup => ({
  block: { id, type, order: 0, visible: true, data: {}, layout: extra.layout } as unknown as PageBlock,
  html,
  id: extra.id,
});
const page = (leaves: RenderedContentGroup[]): string => {
  const { leaves: result, endHtml } = withPrivacyChoiceControl(leaves);
  return (result.map((item) => item.html).join("") + endHtml).replace(
    /<p class="privacy-choice-control"( id="your-privacy-choices")?.*?<\/p>/g,
    (_match, id) => (id ? "[control+anchor]" : "[control]"),
  );
};

describe("privacy choice control", () => {
  it("follows the text of the section that staff published in one block", () => {
    expect(page([leaf("a", `${HEADING}<p>Ask.</p>`), leaf("b", "<h2>Contact</h2><p>Email.</p>")])).toBe(
      `${HEADING}<p>Ask.</p>[control]<h2>Contact</h2><p>Email.</p>`,
    );
  });

  it("stays inside the section when one block holds the next section too", () => {
    expect(page([leaf("a", `<h2>Data</h2>${HEADING}<p>Ask.</p><h3>By mail</h3><p>Write.</p><h2>Contact</h2>`)])).toBe(
      `<h2>Data</h2>${HEADING}<p>Ask.</p><h3>By mail</h3><p>Write.</p>[control]<h2>Contact</h2>`,
    );
  });

  it("follows the text blocks below a separate headline block", () => {
    const headline = leaf("a", "<h2>Your privacy choices</h2>", "headline", { id: "your-privacy-choices" });
    expect(page([headline, leaf("b", "<p>One.</p>"), leaf("c", "<p>Two.</p><h2>Contact</h2>")])).toBe(
      "<h2>Your privacy choices</h2><p>One.</p><p>Two.</p>[control]<h2>Contact</h2>",
    );
    expect(page([headline, leaf("b", "<p>One.</p>"), leaf("c", "<a>Email</a>", "cta_row")])).toBe(
      "<h2>Your privacy choices</h2><p>One.</p>[control]<a>Email</a>",
    );
  });

  it("does not move into text that has a hide time", () => {
    const timed = leaf("b", "<p>Until Friday.</p>");
    timed.block.hideAfter = "2027-01-01T04:59:00.000Z";
    expect(page([leaf("a", `${HEADING}<p>Ask.</p>`), timed])).toBe(
      `${HEADING}<p>Ask.</p>[control]<p>Until Friday.</p>`,
    );
  });

  it("does not move into a different column", () => {
    const column = (index: number) => ({ layout: { rowId: "row", column: index } });
    expect(page([leaf("a", HEADING, "prose", column(0)), leaf("b", "<p>Other.</p>", "prose", column(1))])).toBe(
      `${HEADING}[control]<p>Other.</p>`,
    );
  });

  it("ends the page and takes the footer link's anchor when the section is absent", () => {
    expect(page([leaf("a", "<h2>Contact</h2><p>Your privacy choices</p>")])).toBe(
      "<h2>Contact</h2><p>Your privacy choices</p>[control+anchor]",
    );
    expect(page([])).toBe("[control+anchor]");
  });
});
