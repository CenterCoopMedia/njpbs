import { afterEach, describe, expect, it } from "vitest";
import compiledRendererAdapter from "../scripts/compiled-renderer-adapter.mjs";

const sha = process.env.CMS_COMPILED_RENDERER_SHA;
afterEach(() => {
  if (sha === undefined) delete process.env.CMS_COMPILED_RENDERER_SHA;
  else process.env.CMS_COMPILED_RENDERER_SHA = sha;
});

function injectedPatterns(options: { publicPostsOnly?: boolean; publicPages?: boolean; publicRecords?: boolean }) {
  process.env.CMS_COMPILED_RENDERER_SHA = "a".repeat(40);
  const patterns: string[] = [];
  compiledRendererAdapter(options).hooks["astro:config:setup"]({
    updateConfig: () => {},
    injectRoute: ({ pattern }: { pattern: string }) => patterns.push(pattern),
  });
  return patterns;
}

describe("compiled renderer routes", () => {
  it.each<{ publicPostsOnly?: boolean; publicPages?: boolean; publicRecords?: boolean }>([
    {},
    { publicPostsOnly: true },
    { publicPages: true },
    { publicRecords: true },
  ])("registers both Post sections (%o)", (options) => {
    const patterns = injectedPatterns(options);
    expect(patterns).toContain("/posts/[...slug]");
    expect(patterns).toContain("/njspotlight/[...slug]");
  });

  it("renders author pages only in the public entry", () => {
    expect(injectedPatterns({ publicPostsOnly: true, publicPages: true, publicRecords: true })).toContain(
      "/authors/[...slug]",
    );
    for (const options of [{}, { publicPostsOnly: true }])
      expect(injectedPatterns(options)).not.toContain("/authors/[...slug]");
  });

  it("keeps the Post-only build limited to Post routes", () => {
    expect(injectedPatterns({ publicPostsOnly: true }).sort()).toEqual([
      "/es/posts/[...slug]",
      "/njspotlight/[...slug]",
      "/posts/[...slug]",
    ]);
  });
});
