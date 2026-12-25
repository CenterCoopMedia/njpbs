// @vitest-environment node

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

function read(relativePath: string): string {
  return readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");
}

describe("analytics consent deployment wiring", () => {
  it("disables analytics on the isolated dev surface", () => {
    expect(read("../src/layouts/PublicSiteLayout.astro")).toContain(
      "const ga4MeasurementId = isDevelopment ? undefined : process.env.PUBLIC_GA4_MEASUREMENT_ID?.trim()",
    );
  });
});

describe("video pages turn analytics off", () => {
  it("passes noAnalytics from every block-rendering route to the layout", () => {
    expect(read("../src/layouts/PublicSiteLayout.astro")).toContain("!noAnalytics &&");
    for (const route of [
      "../src/components/PublicPost.astro",
      "../src/pages/[...slug].astro",
      "../src/pages/schedule/[...schedule].astro",
      "../src/pages/staff/[...index].astro",
    ]) {
      expect(read(route), route).toMatch(/noAnalytics=\{containsVideo\(/);
    }
  });
});
