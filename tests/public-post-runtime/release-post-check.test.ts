import { build } from "esbuild";
import { Miniflare } from "miniflare";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { prose, video } from "../../site/tests/fixtures/shadow-posts/fixtures";
import { startReleasePostRenderer } from "../../scripts/lib/release-post-renderer.mjs";

// The release runner keeps the compiled renderer beside its prepared artifact and renders from that copy.
it("renders a Post with the retained renderer of a release and names why another one cannot be shown", async () => {
  const release = await mkdtemp(path.join(tmpdir(), "release-post-check-"));
  const rendererDirectory = path.join(release, "renderer");
  try {
    await cp(fileURLToPath(new URL("../../site/.public-post-renderer", import.meta.url)), rendererDirectory, { recursive: true });
    const { rendererSha, environment = "production" } = JSON.parse(await readFile(path.join(rendererDirectory, "renderer-release.json"), "utf8"));
    const options = { rendererDirectory, environment, runtime: { Miniflare, build } };
    await expect(startReleasePostRenderer({ ...options, commitSha: "f".repeat(40) })).rejects.toThrow("belongs to another release");
    const renderer = await startReleasePostRenderer({ ...options, commitSha: rendererSha });
    try {
      for (const post of [prose, video])
        expect(await renderer.render(post, post.document.published.metadata.slug)).toBeNull();
      const { slug } = prose.document.published.metadata;
      const published = { ...prose.document.published, blocks: [{ id: "list", type: "coverage_list", visible: true, order: 0, data: {} }] };
      expect(await renderer.render({ ...prose, document: { ...prose.document, published } }, slug)).toMatch(/coverage_list|block/i);
      expect(await renderer.render({ kind: "gone" }, slug)).toBe("Expected a published Post read");
    } finally {
      await renderer.stop();
    }
  } finally {
    await rm(release, { recursive: true, force: true });
  }
});
