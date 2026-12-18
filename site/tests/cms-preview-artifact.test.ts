// @vitest-environment node
import { describe, expect, it } from "vitest";
import { checkProductionContent } from "../scripts/public-contract-mode.mjs";

describe("CMS preview configuration", () => {
  it("keeps global public checks while exempting only the requested draft route", () => {
    const draft = {
      CMS_CONTENT_MODE: "draft",
      CMS_PREVIEW_PAGE_ID: "contact",
    };

    expect(checkProductionContent("contact", draft)).toBe(false);
    expect(checkProductionContent("watch", draft)).toBe(true);
    expect(
      checkProductionContent("home", {
        CMS_CONTENT_MODE: "draft",
        CMS_PREVIEW_PAGE_ID: "home",
      }),
    ).toBe(false);
    expect(checkProductionContent("contact", { CMS_CONTENT_MODE: "published" })).toBe(true);
  });
});
