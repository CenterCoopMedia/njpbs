import { build, type Plugin } from "esbuild";
import { Miniflare, Response } from "miniflare";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prose, video } from "../../site/tests/fixtures/shadow-posts/fixtures";
import { startReleasePostRenderer } from "../../scripts/lib/release-post-renderer.mjs";
import { unservedReason } from "../../site/scripts/release-post-serving";
import publicationTargets from "../../functions/lib/publication-target.js";

let release: string, commitSha: string;
beforeAll(async () => {
  release = await mkdtemp(path.join(tmpdir(), "release-post-check-"));
  // The release runner keeps the compiled renderer beside its prepared artifact and renders from that copy.
  await cp(fileURLToPath(new URL("../../site/.public-post-renderer", import.meta.url)), path.join(release, "renderer"), { recursive: true });
  // Another version of a package in a folder above that copy must not be used.
  await mkdir(path.join(release, "node_modules/parse5"), { recursive: true });
  await writeFile(path.join(release, "node_modules/parse5/index.js"), 'throw new Error("A package from outside the release");');
  commitSha = JSON.parse(await readFile(path.join(release, "renderer/renderer-release.json"), "utf8")).rendererSha;
});
afterAll(() => rm(release, { recursive: true, force: true }));

const start = (environment: string, plugins: Plugin[] = []) =>
  startReleasePostRenderer({ rendererDirectory: path.join(release, "renderer"), commitSha, environment, plugins,
    runtime: { Miniflare, Response, build } });

/** The decision that the content service gives the live release for this Post. */
function decision(post: { document: { id: string; published: { metadata: object; sourceVersion: number } } }, metadata: object = {}, blocks?: unknown[]) {
  const { document } = post;
  const published = { ...post, document: { ...document, published: { ...document.published,
    metadata: { ...document.published.metadata, ...metadata }, ...(blocks ? { blocks } : {}) } } };
  const { slug, spotlightNews } = published.document.published.metadata as { slug: string; spotlightNews?: boolean };
  return { kind: "post", published, receipt: { schemaVersion: 1, postId: document.id, operationId: "00000000000000000001",
    sourceVersion: document.published.sourceVersion, rendererSha: "a".repeat(40), generation: 5, admissionRevision: 1, slug,
    ownedSlugs: [slug, `${slug}-before`], visible: true, contextDigest: "b".repeat(64), ...(spotlightNews ? { spotlight: true } : {}) } };
}

describe.each(["production", "development"])("the public Worker of a release for %s", (environment) => {
  const target = publicationTargets.publicationTarget(environment);
  const story = () => decision(prose, { slug: "water-story", spotlightNews: true, categories: ["Water"], tags: ["Clean Rivers"] });

  it("serves a Post with bytes that agree with their digest, and names why another one cannot be shown", async () => {
    const renderer = await start(environment);
    const reason = (post: ReturnType<typeof decision>) => unservedReason({ decision: post, renderer, target, commitSha });
    try {
      expect(await reason(decision(prose))).toBeNull();
      if (environment === "production") expect(await reason(decision(video))).toBeNull();
      expect(await reason(story())).toBeNull();
      expect(await reason(decision(prose, { slug: "outside-report", contentLinkMode: "custom", contentLinkUrl: "https://example.org/report" }))).toBeNull();
      expect(await reason(decision(prose, { slug: "old-block" }, [{ id: "list", type: "coverage_list", visible: true, order: 0, data: {} }]))).toMatch(/coverage_list|block/i);
    } finally {
      await renderer.stop();
    }
  });

  it("refuses a Post whose bytes a later step of the Worker changes", async () => {
    const changed = await start(environment, [{ name: "changed-bytes", setup(plugin) {
      plugin.onResolve({ filter: /^\.\/public-no-build-entry$/ }, () => ({ path: "changed", namespace: "changed" }));
      plugin.onLoad({ filter: /.*/, namespace: "changed" }, () => ({ resolveDir: fileURLToPath(new URL("../../workers/src", import.meta.url)), loader: "ts",
        contents: `import worker from "./public-no-build-entry.ts";
          export default { async fetch(request, env, ctx) {
            return new HTMLRewriter().on("a", { element(link) { link.setAttribute("data-step", "late"); } }).transform(await worker.fetch(request, env, ctx));
          } };` }));
    } }]);
    try {
      expect(await unservedReason({ decision: story(), renderer: changed, target, commitSha })).toBe("Public Post bytes changed");
    } finally {
      await changed.stop();
    }
  });
});

it("refuses a retained renderer of another release", async () => {
  await expect(startReleasePostRenderer({ rendererDirectory: path.join(release, "renderer"), commitSha: "f".repeat(40),
    environment: "production", runtime: { Miniflare, Response, build } })).rejects.toThrow("belongs to another release");
});
