// @vitest-environment node
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { buildSearchIndex } from "../scripts/build-with-production-sync.mjs";
import { decodePagefindFragment } from "../src/lib/pagefind-index";

it("indexes the public pages with their addresses, keeps neighboring elements apart, and leaves out the new tab notice", async () => {
  const site = await mkdtemp(path.join(tmpdir(), "search-index-"));
  try {
    const page = (mark: string, text: string) =>
      `<!doctype html><html lang="en"><head><title>T</title></head><body><main ${mark}><h1>Title</h1>${text}</main></body></html>`;
    await mkdir(path.join(site, "watch/x"), { recursive: true });
    await writeFile(
      path.join(site, "watch/x/index.html"),
      page(
        "data-pagefind-body",
        "<p><span>Maryland</span><span>Special</span><time>July 1</time>. <strong>Re</strong><em>check</em> it. <a href='/live/'>Live</a><a href='/watch/'>Watch</a></p><p>The federal government <a href='https://example.org/' target='_blank'>has denied<span class='sr-only'> (opens in new tab)</span></a> it, <a href='https://example.org/'><strong>again</strong><span class='sr-only'> (opens in new tab)</span></a>.</p>",
      ),
    );
    await writeFile(path.join(site, "private.html"), page("", "<p>Hidden</p>"));
    await buildSearchIndex(site);
    const directory = path.join(site, "pagefind/fragment");
    const fragments = await Promise.all(
      (await readdir(directory)).map(async (name) =>
        decodePagefindFragment(await readFile(path.join(directory, name))),
      ),
    );
    expect(fragments.map(({ url, content }) => [url, content])).toEqual([
      [
        "/watch/x/",
        "Title. Maryland Special July 1. Recheck it. Live Watch. The federal government has denied it, again.",
      ],
    ]);
  } finally {
    await rm(site, { recursive: true });
  }
});
