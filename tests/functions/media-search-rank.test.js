// Functions test group: unit
import { describe, expect, it } from "vitest";
import rank from "../../functions/lib/media-search-rank.js";
import mediaLibrary from "../../functions/lib/media-library.js";

const { candidateGrams, mediaSearchMatch, mediaSearchScore, mediaSearchTerms } = rank;
const { mediaIndexText, mediaSearchText, withSearchMatch } = mediaLibrary;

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
    expect(score("newsdesk", record)).toBeGreaterThan(0);
    expect(score("anchors desk", record)).toBe(0);
    expect(score("news room", asset({ tags: ["newsroom"] }))).toBeGreaterThan(0);
    const harbor = asset({ categories: ["c1"] });
    expect(mediaSearchScore(harbor, mediaSearchTerms("harbor"), mediaSearchText(harbor, { c1: "Harbor" }))).toBeGreaterThan(0);
    expect(mediaSearchTerms("Stories churches glass ties boxes menus").map(({ forms }) => forms)).toEqual([
      ["stories", "story", "storie"], ["churches", "church", "churche"], ["glass"], ["ties", "tie"],
      ["boxes", "box", "boxe"], ["menus", "menu"]]);
    for (const [q, record] of [["cities", { tags: ["city council"] }], ["movies", { name: "Movie night" }],
      ["ties", { tags: ["tie"] }], ["boxes", { name: "Box of tapes" }], ["menus", { description: "The menu" }]]) {
      expect(score(q, asset(record))).toBeGreaterThan(0);
    }
  });

  it("matches two neighbouring words of one value that spell the term, below the word itself", () => {
    for (const [q, record] of [["newsroom", { altText: "The news room" }], ["newsrooms", { tags: ["news room"] }],
      ["newsroom", { description: "Two news rooms." }], ["hdtv", { name: "HD TV rack" }], ["broll", { name: "B-roll of boats" }],
      ["townhall", { originalName: "town_hall_2.png" }]]) {
      expect(score(q, asset(record)), q).toBeGreaterThan(0);
    }
    for (const [q, record] of [["cart", { name: "Music arts" }], ["along", { name: "A long road" }],
      ["newsroom", { tags: ["news", "room"] }], ["newsroom", { name: "News", description: "Room" }],
      ["newsroom", { name: "news/room news1room news.room newsXroom" }],
      ["theme", { name: "The mental map" }], ["ant", { name: "An T" }]]) {
      expect(score(q, asset(record)), q).toBe(0);
    }
    const inDescription = { description: "Our newsroom" };
    expect(score("newsroom", asset({ ...inDescription, tags: ["news", "room"] }))).toBe(score("newsroom", asset(inDescription)));
    expect(score("newsroom", asset({ tags: ["newsroom"] }))).toBeGreaterThan(score("newsroom", asset({ tags: ["news room"] })));
    expect(score("newsroom", asset({ tags: ["news room"] }))).toBeGreaterThan(score("newsroom", asset({ altText: "newsroom" })));
  });

  it("holds a candidate gram in the index text of every match", () => {
    for (const q of ["newsroom", "hdtv", "cities", "ties", "movies", "boxes", "cries", "studios", "along", "b-roll", "abc"]) {
      const [term] = mediaSearchTerms(q);
      const texts = term.forms.flatMap((form) => [form, ...[" ", "-", "_"].flatMap((separator) =>
        Array.from({ length: form.length - 1 }, (_, i) => form.slice(0, i + 1) + separator + form.slice(i + 1)))]);
      const matched = texts.map((text) => asset({ name: text })).filter((record) => score(q, record) > 0);
      expect(matched.length).toBeGreaterThanOrEqual(term.forms.length);
      for (const record of matched) {
        expect(candidateGrams(term).some((gram) => mediaIndexText(record).includes(gram)), `${q}: ${record.name}`).toBe(true);
      }
      // Two kinds times these grams and the overflow term stay within Firestore's 30 disjunctions.
      expect(candidateGrams(term).length).toBeLessThanOrEqual(14);
    }
  });

  it("keeps the sign of a one-letter word and drops other edge punctuation", () => {
    const terms = (q) => mediaSearchTerms(q).map(({ term }) => term);
    expect(terms("(C++)/C#, A+ news+ #desk disney+ rock+roll 1+1")).toEqual(
      ["c++", "c#", "a+", "news", "desk", "disney", "rock", "roll", "1"]);
    const course = asset({ name: "Intro to C++ and C#" });
    for (const q of ["C++", "c#", "C# intro"]) expect(score(q, course), q).toBeGreaterThan(0);
    for (const q of ["C++", "C#"]) expect(score(q, asset({ name: "Camden council c" })), q).toBe(0);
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

  it("quotes the words that matched outside the name, from the best field, and nothing when the name matched", () => {
    const match = (q, record, labels) => withSearchMatch(asset(record), mediaSearchTerms(q), labels).match;
    const quote = (q, record, labels) => {
      const { field, excerpt } = match(q, record, labels);
      return [field, excerpt.map((part) => (part.match ? `[${part.text}]` : part.text)).join("")];
    };
    expect(match("studio", { name: "Studio portrait", tags: ["studio"] })).toBeUndefined();
    const filler = "and more words ".repeat(10);
    const [field, text] = quote("studio", { name: "Rob", description: `A long and full Studio interview ${filler}` });
    expect(field).toBe("description");
    expect(text).toMatch(/^…and full \[Studio\] interview .* and…$/u);
    expect(text.replace(/[[\]]/gu, "").length).toBeLessThanOrEqual(80);
    expect(quote("studios", { tags: ["news", "studio"], altText: "studios" })).toEqual(["tags", "news, [studio]"]);
    // A term the name holds needs no reason, and one field with every missing term beats a better field with one.
    expect(quote("rob desk lamp", { name: "Rob", tags: ["desk"], altText: "A lamp on a desk" })).toEqual(
      ["altText", "A [lamp] on a [desk]"]);
    expect(quote("newsroom", { altText: "The news room" })).toEqual(["altText", "The [news room]"]);
    // A line break never joins two words, so the quote names the field that ranked.
    expect(quote("newsroom", { altText: "The news\nroom", description: "Our\nnewsroom" })).toEqual(
      ["description", "Our [newsroom]"]);
    expect(quote("harbor", { categories: ["c1"] }, { c1: "Harbor" })).toEqual(["categories", "[Harbor]"]);
    expect(quote("a1", {})).toEqual(["id", "[a1]"]);
    // A word with no space before the match is cut, and a letter that lowercasing lengthens keeps its place.
    expect(quote("final", { originalName: "20261012-studio-interview-final.mp4" })[1]).toBe("…interview-[final].mp4");
    expect(quote("desk", { description: "\u0130\u0130 news desk" })[1]).toMatch(/\[desk\]$/u);
    expect(mediaSearchMatch("Harbor", mediaSearchTerms("ferry"), [["tags", ["dock"]]])).toBeNull();
  });
});
