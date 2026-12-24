// @vitest-environment node
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { buildSearchIndex } from "../scripts/build-with-production-sync.mjs";
import { decodePagefindFragment } from "../src/lib/pagefind-index";

it("keeps the labels of the share buttons out of the search text of a story", async () => {
  const source = await readFile(new URL("../src/components/PostShareControls.astro", import.meta.url), "utf8");
  const share = source.slice(source.indexOf("<section"));
  expect(share).toContain("Share on LinkedIn");

  const directory = await mkdtemp(path.join(tmpdir(), "share-search-text-"));
  try {
    await writeFile(
      path.join(directory, "index.html"),
      `<html lang="en"><body><main data-pagefind-body><h1>School budgets</h1>${share}<p>The council voted.</p></main></body></html>`,
    );
    await buildSearchIndex(directory);
    const fragments = path.join(directory, "pagefind", "fragment");
    const [file] = await readdir(fragments);
    const { content } = decodePagefindFragment(await readFile(path.join(fragments, file!)));
    expect(content).toBe("School budgets. The council voted.");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
