import { readFileSync } from "node:fs";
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
  // The Admin before #730 called cmsListMediaFavorites; retiring it before the new Admin is live breaks staff actions.
  it("retires Functions only after functions-build, firebase, the CMS API and the Admin succeeded in the same run", () => {
    expect(missingInRun("functions-retirement", ["firebase", "cms-api", "admin-build", "admin-deploy"])).toEqual(["functions-build"]);
    expect(missingInRun("functions-retirement", ["functions-build", "firebase", "cms-api", "admin-build"])).toEqual(["admin-deploy"]);
    // admin-deploy alone uploads whatever dist is on disk, not this commit's Admin.
    expect(missingInRun("functions-retirement", ["functions-build", "firebase", "cms-api", "admin-deploy"])).toEqual(["admin-build"]);
    expect(missingInRun("functions-retirement", [])).toEqual(["functions-build", "firebase", "cms-api", "admin-build", "admin-deploy"]);
    expect(missingInRun("functions-retirement", ["install", "render", "functions-build", "seed", "firebase", "cms-api", "admin-build", "admin-deploy"])).toEqual([]);
    expect(blockedBy("functions-retirement", ["admin-deploy"], false)).toEqual(["admin-deploy"]);
    expect(missingInRun("cms-api", [])).toEqual([]);
  });
  // Media discovery reads answer 503 until the checkpoint is ready; the Admin must not go live before it.
  it("repairs media discovery after the Firebase deploy and before the production Admin", () => {
    expect(blockedBy("media-discovery", ["firebase"], false)).toEqual(["firebase"]);
    expect(blockedBy("admin-deploy", ["media-discovery"], false)).toEqual(["media-discovery"]);
  });
  it("holds the production Admin back until the Functions behind it answer", () => {
    expect(blockedBy("functions-smoke", ["cms-api"], false)).toEqual(["cms-api"]);
    expect(blockedBy("admin-deploy", ["functions-smoke"], false)).toEqual(["functions-smoke"]);
    const steps = [...readFileSync("scripts/deploy-cms.mjs", "utf8").matchAll(/^ {2}async "?([\w-]+)"?\(/gm)].map(([, name]) => name);
    expect(steps.indexOf("functions-smoke")).toBeGreaterThan(steps.indexOf("cms-api"));
    expect(steps.indexOf("functions-smoke")).toBeLessThan(steps.indexOf("admin-deploy"));
  });
  it.each(["admin-build", "admin-deploy"])("does not wait for the live Admin after a failed %s", (failed) => {
    for (const dev of [true, false]) expect(blockedBy("admin-shell", [failed], dev)).toEqual([failed]);
    expect(blockedBy("admin-shell", ["firebase", "renderer"], true)).toEqual([]);
  });
  it("always runs the smoke", () => {
    expect(blockedBy("smoke", ["firebase", "renderer"], false)).toEqual([]);
  });
});
