import { existsSync, readFileSync, globSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const source = resolve(import.meta.dirname, "../src");
const pages = join(source, "pages");
// functions/lib/settings-proof-scope.js proves a publish of these settings on Home and on Posts only.
// Each module here puts one of them on the page.
const readers = [
  "lib/story-ctas.ts",
  "lib/underwriting-source.ts",
  "components/PostPublication.astro",
  "components/HomeHero.astro",
  "components/HomeCompositionSections.astro",
  "components/HomepageAnnouncement.astro",
];
// Home, Posts and their lists, and author pages. Their consumers are proved separately.
const covered = /^(index\.astro|(es\/)?posts\/|njspotlight\/|authors\/)/;

function imports(file: string): string[] {
  return [...readFileSync(file, "utf8").matchAll(/(?:from|import)\s*\(?\s*["'](\.[^"']+)["']/g)].flatMap(([, path]) => {
    const target = resolve(dirname(file), path);
    return [target, `${target}.ts`, `${target}.astro`].filter((item) => /\.(ts|astro)$/.test(item) && existsSync(item));
  });
}

function reached(entry: string): Set<string> {
  const seen = new Set([entry]);
  for (const file of seen) for (const next of imports(file)) seen.add(next);
  return seen;
}

const routes = globSync("**/*.astro", { cwd: pages }).filter(
  (path) => !path.split("/").some((part) => /^_/.test(part)),
);
const readersOf = (route: string) => {
  const files = reached(join(pages, route));
  return readers.filter((path) => files.has(join(source, path)));
};

describe("the settings that a publish proves on Home and Posts only", () => {
  it("finds the readers on Home and on Posts", () => {
    expect(readersOf("index.astro")).toEqual(
      expect.arrayContaining(["lib/underwriting-source.ts", "components/HomepageAnnouncement.astro"]),
    );
    const posts = routes.filter((route) => route.startsWith("posts/"));
    expect(posts.flatMap(readersOf)).toEqual(
      expect.arrayContaining(["lib/story-ctas.ts", "components/PostPublication.astro"]),
    );
  });

  it.each(routes.filter((route) => !covered.test(route)))("%s shows none of them", (route) => {
    expect(readersOf(route)).toEqual([]);
  });

  it("knows every module that reads one of them", () => {
    const direct =
      /STORY_CTAS_SETTINGS_ID|COVERAGE_LABELS_SETTINGS_ID|PUBLIC_UNDERWRITING_SETTINGS_ID|isStoryCtasBuildData|isCoverageLabelsBuildData|isUnderwritingBuildData/;
    const found = globSync("components/**/*.astro", { cwd: source })
      .concat(globSync("layouts/**/*.astro", { cwd: source }), globSync("pages/**/*.astro", { cwd: source }))
      .filter((path) => direct.test(readFileSync(join(source, path), "utf8")))
      .map((path) => relative(source, join(source, path)));
    expect(found.filter((path) => !readers.includes(path))).toEqual([]);
  });
});
