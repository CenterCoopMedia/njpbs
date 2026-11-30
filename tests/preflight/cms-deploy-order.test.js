import { describe, expect, it } from "vitest";
import { blockedBy, missingInRun } from "../../scripts/lib/cms-deploy-order.mjs";

describe("CMS deploy step order", () => {
  // Nov. 25, 2026, production run 1: the Functions deploy failed and the renderer still went live,
  // so the new renderer served old Functions and previews answered 503 until run 2.
  it("holds the renderer and Studio connector back on production when the Functions deploy failed", () => {
    expect(blockedBy("renderer", ["firebase"], false)).toEqual(["firebase"]);
    expect(blockedBy("studio", ["firebase"], false)).toEqual(["firebase"]);
  });
  it("runs every step on development so one run shows every fault", () => {
    for (const name of ["renderer", "studio", "cms-api", "admin-deploy"]) expect(blockedBy(name, ["firebase"], true)).toEqual([]);
  });
  // #754: without functions-build a fresh clone's functions/index.js omits the cloud wake exports, and retirement would
  // plan to delete those live Functions. The run loop refuses the step before it reads or deletes anything.
  it("retires Functions only after functions-build and firebase succeeded in the same run", () => {
    expect(missingInRun("functions-retirement", ["firebase"])).toEqual(["functions-build"]);
    expect(missingInRun("functions-retirement", [])).toEqual(["functions-build", "firebase"]);
    expect(missingInRun("functions-retirement", ["install", "render", "functions-build", "seed", "firebase"])).toEqual([]);
    expect(missingInRun("cms-api", [])).toEqual([]);
  });
  it("always runs the smoke", () => {
    expect(blockedBy("smoke", ["firebase", "renderer"], false)).toEqual([]);
  });
});
