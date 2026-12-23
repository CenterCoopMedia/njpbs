import { describe, expect, it } from "vitest";
import elections from "../../packages/content-core/data/nj-town-elections-v1.json";
import townsByCounty from "../src/data/nj-towns.json";
import { shootLocationProblem } from "../../packages/content-core/src/shoot-location";
import { looksLikeAddress, shootLocationMatches } from "../src/lib/shoot-location";

describe("where a photo or video was shot (#832)", () => {
  it("lists every New Jersey municipality of the town lookup once, under its county", () => {
    const listed = Object.entries(townsByCounty).flatMap(([county, towns]) => towns.map((town) => `${town}|${county}`));
    expect([...listed].sort()).toEqual(elections.towns.map((town) => `${town.name}|${town.county}`).sort());
    expect(listed).toHaveLength(564);
  });

  it("finds a town by the start of its words, and keeps same-named towns apart by county", () => {
    expect(shootLocationMatches("")).toEqual([]);
    expect(shootLocationMatches("newark")).toEqual(["Newark City, Essex County", "East Newark Borough, Hudson County"]);
    expect(shootLocationMatches("essex")[0]).toBe("Essex County");
    expect(shootLocationMatches("hopewell township")).toEqual([
      "Hopewell Township, Cumberland County",
      "Hopewell Township, Mercer County",
    ]);
    expect(shootLocationMatches("hopewell mercer")).toContain("Hopewell Township, Mercer County");
    expect(shootLocationMatches("Philadelphia")).toEqual([]);
    expect(shootLocationMatches("township")).toHaveLength(8);
  });

  it("refuses coordinates in every form, a second line and long text, and keeps places", () => {
    const refused = ["40.7357, -74.1724", "40.7357 N 74.1724 W", "40° 44' N", "40.73, -74.17", "(40.7, 74.1)", "Newark 40.73 -74.17", "40.7N, 74.2W", "Newark 40.73, 74.17", "N40.73, W74.17", "40 44 9 N 74 10 20 W", "40 44 9.5 N, 74 10 20.1 W", "40-44-09N 074-10-20W", "40 44 N 74 10 W", "N 40 44 9 W 74 10 20", "Newark\nEssex", "x".repeat(201)];
    const kept = ["", "Newark City, Essex County", "Route 9, exit 38.5", "Mile 12.5 - 14.5", "Mile 12.5 -14.5", "Exits 38.5, 39.5", "Studio 12, 14", "Studio 2, 50 Park Place", "Routes 1 9 N", "12 Main Street, Newark", "Pier 40 44 West Street", "Exits 38.25 and 40.10", "x".repeat(200)];
    for (const text of refused) expect(shootLocationProblem(text)).toMatch(/\.$/);
    for (const text of kept) expect(shootLocationProblem(text)).toBeNull();
  });

  it("knows a house number at the start from a place name", () => {
    for (const text of ["12 Main Street", " 12b Main Street, Newark", "195 Broadway"]) expect(looksLikeAddress(text)).toBe(true);
    for (const text of ["", "Newark City, Essex County", "9th Avenue", "Route 9", "Pier 40"]) expect(looksLikeAddress(text)).toBe(false);
  });
});
