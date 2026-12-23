import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import elections from "../../packages/content-core/data/nj-town-elections-v1.json";
import townsByCounty from "../src/data/nj-towns.json";
import { MAX_SHOOT_LOCATION_LENGTH, shootLocationMatches, shootLocationProblem } from "../src/lib/shoot-location";

const server = createRequire(import.meta.url)("../../functions/lib/shoot-location.js") as {
  MAX_SHOOT_LOCATION_LENGTH: number;
  shootLocationProblem(value: string): string | null;
};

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

  it("gives the same answer as the server for every kind of text", () => {
    expect(MAX_SHOOT_LOCATION_LENGTH).toBe(server.MAX_SHOOT_LOCATION_LENGTH);
    const refused = ["40.7357, -74.1724", "40.7357 N 74.1724 W", "40° 44' N", "40.73, -74.17", "(40.7, 74.1)", "Newark 40.73 -74.17", "40.7N, 74.2W", "Newark\nEssex", "x".repeat(201)];
    const kept = ["", "Newark City, Essex County", "Route 9, exit 38.5", "Mile 12.5 - 14.5", "Mile 12.5 -14.5", "Exits 38.5, 39.5", "Studio 12, 14", "Studio 2, 50 Park Place", "x".repeat(200)];
    for (const text of [...refused, ...kept]) {
      expect(shootLocationProblem(text)).toBe(server.shootLocationProblem(text));
    }
    for (const text of refused) expect(shootLocationProblem(text)).toMatch(/\.$/);
    for (const text of kept) expect(shootLocationProblem(text)).toBeNull();
  });
});
