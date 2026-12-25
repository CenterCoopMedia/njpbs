import { expect, it } from "vitest";
import { storedWhereEmpty } from "../src/lib/record-seed";

it("takes only the fields that the server filled in on the first save", () => {
  const stored = { id: "story-1", title: "Flood", createdBy: "c", slug: "flood", blocks: [], summary: "", section: "news" };
  expect(storedWhereEmpty({ title: "Flood ", slug: "", blocks: [] }, stored))
    .toEqual({ id: "story-1", createdBy: "c", slug: "flood", section: "news" });
  expect(storedWhereEmpty({ id: "story-1", slug: "" }, stored)).toEqual({});
});
