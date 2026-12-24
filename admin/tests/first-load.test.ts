import { describe, expect, it } from "vitest";
import { rulesInFirstLoad } from "../build/first-load";

const rules = { type: "chunk", imports: [], moduleIds: ["/repo/packages/content-core/src/editor-admin.ts"] };

describe("the first load of Boardwalk", () => {
  it("names the way to a content rule file behind the entry", () => {
    expect(
      rulesInFirstLoad({
        "index.js": {
          type: "chunk",
          isEntry: true,
          imports: ["shell.js", "outside"],
          moduleIds: ["/repo/admin/src/main.tsx"],
        },
        "shell.js": { type: "chunk", imports: ["rules.js", "index.js"], moduleIds: [] },
        "rules.js": rules,
        "index.css": { type: "asset" },
      }),
    ).toEqual(["editor-admin.ts (index.js > shell.js > rules.js)"]);
  });

  it("counts the staff home, which is the first page of most visits", () => {
    expect(
      rulesInFirstLoad({
        "index.js": { type: "chunk", isEntry: true, imports: [], moduleIds: ["/repo/admin/src/main.tsx"] },
        "home.js": { type: "chunk", imports: ["rules.js"], moduleIds: ["/repo/admin/src/routes/DashboardRoute.tsx"] },
        "rules.js": rules,
      }),
    ).toEqual(["editor-admin.ts (home.js > rules.js)"]);
  });

  it("finds a rule file inside the chunk of the staff home itself", () => {
    expect(
      rulesInFirstLoad({
        "index.js": { type: "chunk", isEntry: true, imports: [], moduleIds: ["/repo/admin/src/main.tsx"] },
        "home.js": { ...rules, moduleIds: ["/repo/admin/src/routes/DashboardRoute.tsx", ...rules.moduleIds] },
      }),
    ).toEqual(["editor-admin.ts (home.js)"]);
  });

  it("accepts the small files, and rules that only a page loads later", () => {
    expect(
      rulesInFirstLoad({
        "index.js": {
          type: "chunk",
          isEntry: true,
          imports: [],
          moduleIds: ["/repo/admin/src/main.tsx", "/repo/packages/content-core/src/record-kinds.ts"],
        },
        "page.js": { type: "chunk", imports: ["rules.js"], moduleIds: [] },
        "rules.js": rules,
      }),
    ).toEqual([]);
  });

  it("leaves a build without the Boardwalk entry alone, such as the gallery", () => {
    expect(
      rulesInFirstLoad({
        "gallery.js": { ...rules, isEntry: true },
        "home.js": { ...rules, moduleIds: ["/repo/admin/src/routes/DashboardRoute.tsx", ...rules.moduleIds] },
      }),
    ).toEqual([]);
  });
});
