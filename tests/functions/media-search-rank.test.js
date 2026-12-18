// Functions test group: unit
import { describe, expect, it } from "vitest";
import rank from "../../functions/lib/media-search-rank.js";
import mediaLibrary from "../../functions/lib/media-library.js";

const { mediaSearchScore, mediaSearchTerms } = rank;
const { mediaSearchText } = mediaLibrary;

function asset(overrides) {
  return { id: "a1", name: "", originalName: "file.png", tags: [], description: "", altText: "", license: "",
    credit: "", categories: [], mimeType: "image/png", ...overrides };
}
const score = (q, record) => mediaSearchScore(record, mediaSearchTerms(q), mediaSearchText(record));

describe("media keyword search", () => {
  it("requires every term in any order and matches singular stems", () => {
    const record = asset({ name: "Rob Nelson at the news desk", tags: ["studios"], altText: "A control room" });
    expect(score("desk news", record)).toBeGreaterThan(0);
    expect(score("studio", record)).toBeGreaterThan(0);
    expect(score("newsdesk", record)).toBe(0);
    expect(score("anchors desk", record)).toBe(0);
    expect(score("news room", asset({ tags: ["newsroom"] }))).toBeGreaterThan(0);
    const harbor = asset({ categories: ["c1"] });
    expect(mediaSearchScore(harbor, mediaSearchTerms("harbor"), mediaSearchText(harbor, { c1: "Harbor" }))).toBeGreaterThan(0);
    expect(mediaSearchTerms("Stories churches glass ties boxes menus").map(({ forms }) => forms)).toEqual([
      ["stories", "story", "storie"], ["churches", "church", "churche"], ["glass"], ["ties", "tie"],
      ["boxes", "box", "boxe"], ["menus", "menu"]]);
    expect(mediaSearchTerms("cities movies").map(({ root }) => root)).toEqual(["cit", "mov"]);
    for (const [q, record] of [["cities", { tags: ["city council"] }], ["movies", { name: "Movie night" }],
      ["ties", { tags: ["tie"] }], ["boxes", { name: "Box of tapes" }], ["menus", { description: "The menu" }]]) {
      expect(score(q, asset(record))).toBeGreaterThan(0);
    }
  });

  it("never turns a word that ends in s into a different word", () => {
    // Nearly every record says New Jersey; "news" must not match it as a plural of "new".
    expect(mediaSearchTerms("news gas bus yes").map(({ forms }) => forms)).toEqual([["news"], ["gas"], ["bus"], ["yes"]]);
    expect(score("news", asset({ name: "New Jersey portrait" }))).toBe(0);
    expect(score("news", asset({ name: "NJ PBS News desk" }))).toBeGreaterThan(0);
  });

  it("ranks name above tags above alt text above description, and word starts above inner matches", () => {
    const name = score("studio", asset({ name: "Studio portrait" }));
    const tag = score("studio", asset({ tags: ["studio"] }));
    const alt = score("studio", asset({ altText: "In the studio" }));
    const description = score("studio", asset({ description: "Taken in the studio" }));
    const filename = score("studio", asset({ originalName: "studio.png" }));
    expect([name, tag, alt, description, filename]).toEqual([...[name, tag, alt, description, filename]].sort((a, b) => b - a));
    expect(new Set([name, tag, alt, description, filename]).size).toBe(5);
    expect(score("dio", asset({ name: "Studio" }))).toBeLessThan(score("stu", asset({ name: "Studio" })));
    // The field decides the order; a word start only breaks ties inside a field.
    expect(score("studio", asset({ name: "Westudio" }))).toBeGreaterThan(score("studio", asset({ tags: ["studio"] })));
    expect(score("studio", asset({ tags: ["westudio"] }))).toBeGreaterThan(score("studio", asset({ altText: "studio" })));
    // The whole phrase breaks ties only; it never lifts a tag above a name.
    expect(score("news room", asset({ name: "News archive room" }))).toBeGreaterThan(score("news room", asset({ tags: ["news room"] })));
    expect(score("news room", asset({ tags: ["newsroom"] }))).toBeGreaterThan(score("news room", asset({ tags: ["news"], description: "a room" })));
  });
});
