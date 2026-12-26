// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { publicationTarget } from "../../functions/lib/publication-target";
import { DIMENSIONS, MODEL_ID, MODEL_REVISION } from "../../packages/browser-search/contracts";
import { packVector } from "../../packages/browser-search/math";
import { checkLiveSearch } from "../scripts/check-release-posts";
import { checkSearchFile } from "../src/search/check-search-file";

const passage = (id: string, position: number) => ({
  id,
  url: `/${id}/`,
  title: id,
  text: "Text",
  vector: packVector(Array.from({ length: DIMENSIONS }, (_, index) => (index === position ? 1 : 0))),
});
const file = (passages: unknown[]) => ({ version: 1, model: MODEL_ID, revision: MODEL_REVISION, passages });
const good = file([passage("about", 0), passage("give", 1)]);

afterEach(() => vi.unstubAllGlobals());

describe("the check of a search file", () => {
  it.each([
    ["a good file", good, { leftOut: 0 }],
    ["a repeated id", file([...good.passages, passage("about", 0)]), { leftOut: 1 }],
    ["a bad first row", file([{ ...passage("bad", 2), vector: "AAAA" }, ...good.passages]), { leftOut: 1 }],
    ["a first row without an id", file([{ ...passage("bad", 2), id: "" }, ...good.passages]), { leftOut: 1 }],
    ["a null row", file([null, ...good.passages]), { leftOut: 1 }],
    [
      "a protected page only",
      file([{ ...passage("private", 2), url: "/admin/private/" }]),
      {
        fault: "The search file has no public passages",
      },
    ],
    [
      "no usable passage",
      file([{ ...passage("give", 1), vector: "AAAA" }]),
      { fault: "The search file does not load: invalid_documents" },
    ],
    ["no passages", file([]), { fault: "The search file has no passages" }],
    ["another model", { ...good, model: "another" }, { fault: "The search file has another version or model" }],
    ["no file", null, { fault: "The search file has another version or model" }],
  ])("reads %s", async (_name, value, result) => {
    expect(await checkSearchFile(value)).toEqual(result);
  });

  it("reads the live file of a release", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(good));
    vi.stubGlobal("fetch", fetch);
    const target = publicationTarget("production");
    expect(await checkLiveSearch(target)).toEqual({ leftOut: 0 });
    expect(String(fetch.mock.calls[0][0])).toBe("https://njpbs.org/search/meaning-index.json");
    fetch.mockResolvedValueOnce(new Response("", { status: 404 }));
    expect(await checkLiveSearch(target)).toEqual({ fault: "The search file answers 404" });
    fetch.mockResolvedValueOnce(new Response("<html>"));
    expect(await checkLiveSearch(target)).toEqual({ fault: "The search file was not read" });
  });
});
