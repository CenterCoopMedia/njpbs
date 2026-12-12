import { describe, expect, it } from "vitest";
import { measureCmsLoader } from "../scripts/measure-cms-loader";
import { PUBLIC_PAGE_IDS } from "../../packages/content-core/src/public-pages";

describe("CMS loader measurement harness", () => {
  it("times every loader phase over the committed canonical compositions", async () => {
    const result = await measureCmsLoader({ runs: 3, inflate: 1 });
    // Pinned to the registry, not merely non-zero: a canonical page that lost its
    // composition seed would otherwise shrink the corpus silently and make the
    // loader look cheaper than it is.
    expect(result.pages).toBe(PUBLIC_PAGE_IDS.length);
    expect(result.blocks).toBeGreaterThan(result.pages);
    for (const phase of Object.values(result.phases)) {
      expect(phase).toBeGreaterThanOrEqual(0);
    }
    expect(result.skippable).toBe(result.phases.validate + result.phases.storeWrite);
    expect(result.digestCost).toBe(result.phases.serialize + result.phases.hash);
    // The net is paired within each run, so it lies inside the observed per-run
    // range. Deriving it by subtracting independent medians would not have to.
    expect(result.netSaving).toBeGreaterThanOrEqual(result.netSavingRange.worst);
    expect(result.netSaving).toBeLessThanOrEqual(result.netSavingRange.best);
    expect(result.runsWhereDigestWins).toBeLessThanOrEqual(result.runs);
  });

  it("reports every canonical page as projectable, so no page is silently unmeasured", async () => {
    const withoutInflation = await measureCmsLoader({ runs: 1, inflate: 1 });
    const inflated = await measureCmsLoader({ runs: 1, inflate: 4 });
    expect(inflated.pages).toBe(withoutInflation.pages);
    expect(inflated.blocks).toBe(withoutInflation.blocks);
  });
});
