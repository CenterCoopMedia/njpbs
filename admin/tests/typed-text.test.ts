import { describe, expect, it } from "vitest";
import { typedText } from "../src/lib/typed-text";

describe("typedText", () => {
  it("keeps the text that the saved version does not have, one item on a line", () => {
    const saved = { name: "Clean water", rules: [{ id: "a", label: "Old label", enabled: true }], credit: "Station" };
    const draft = {
      name: "Clean air",
      rules: [
        { id: "a", label: "New label", enabled: false },
        { id: "b-new", type: "newsletter", label: "  Second rule  ", enabled: true },
      ],
      credit: "Station",
      note: " ",
    };
    expect(typedText(draft, saved)).toBe("Clean air\nNew label\nSecond rule");
  });

  it("reads a rich text paragraph as one line with the address of its link", () => {
    const body = (text: string) => ({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "The first paragraph stays." }] },
        {
          type: "paragraph",
          attrs: { textAlign: "left" },
          content: [
            { type: "text", text },
            { type: "text", text: "budget", marks: [{ type: "link", attrs: { href: "https://example.org/budget" } }] },
            { type: "text", text: " today.", marks: [{ type: "bold" }] },
          ],
        },
      ],
    });
    expect(typedText([{ id: "1", type: "rich_text", body: body("Read the new ") }], [{ body: body("Read the ") }])).toBe(
      "Read the new budget (https://example.org/budget) today.",
    );
  });

  it("compares fields by name, so a text that another field had is still typed text", () => {
    expect(typedText({ title: "NJ PBS", credit: "NJ PBS" }, { title: "Studio", credit: "NJ PBS" })).toBe("NJ PBS");
  });

  it("finds a typed address inside a link target, and leaves out dates, sizes and other choices", () => {
    const link = (href: string) => ({ links: [{ id: "a", label: "Guide", target: { type: "href", href } }] });
    expect(typedText(link("https://example.org/new/"), link("https://example.org/old/"))).toBe("https://example.org/new/");
    const booking = { advertiser: "Acme", spots: ["rail"], sites: ["njpbs"], startsAt: "2026-12-01T00:00:00Z", inArticleSize: "rectangle" };
    expect(typedText(
      { ...booking, spots: ["rail", "in-article"], sites: ["spotlight"], startsAt: "2027-01-01T00:00:00Z", inArticleSize: "mobile" }, booking,
    )).toBe("");
  });

  it("returns nothing when only a choice changed", () => {
    expect(typedText({ on: true, rightsStatus: "complete", photoId: "x" }, { on: false, rightsStatus: "open" })).toBe("");
    expect(typedText(undefined, null)).toBe("");
  });
});
