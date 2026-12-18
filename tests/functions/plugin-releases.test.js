// Functions test group: unit
import { describe, expect, it } from "vitest";
import pluginReleases from "../../functions/lib/plugin-releases.js";

// A synthetic GitHub API: each URL answers a fixed JSON body or status. No network, no emulator.
const { readRepository, listReleases, resolveTag, resolveBranchHead, isAhead } = pluginReleases;
const REPOSITORY = "example-org/sample-plugin";
const API = `https://api.github.com/repos/${REPOSITORY}`;
const sha = character => character.repeat(40);

function github(routes) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, redirect: init.redirect });
    const route = routes[url];
    if (route === undefined) return new Response(JSON.stringify({ message: "Not Found: provider detail" }), { status: 404 });
    if (typeof route === "number") return new Response(JSON.stringify({ message: "provider detail" }), { status: route });
    return new Response(JSON.stringify(route), { status: 200 });
  };
  return { fetchImpl, calls };
}
const release = (tag, publishedAt, patch = {}) => ({ tag_name: tag, name: `Release ${tag}`, draft: false, prerelease: false,
  published_at: publishedAt, target_commitish: "main", body: "Notes", ...patch });
const refusal = async promise => {
  try { await promise; } catch (error) { return { message: error.message, status: error.status }; }
  throw new Error("expected a refusal");
};

describe("plugin repository read", () => {
  it("keeps GitHub's name, id and default branch and refuses a mismatched or unusable answer without its body", async () => {
    const { fetchImpl, calls } = github({ [API]: { id: 77, full_name: REPOSITORY, default_branch: "main" } });
    expect(await readRepository({ repository: "Example-Org/Sample-Plugin", fetchImpl }).catch(error => error.message))
      .toBe("GitHub could not read this repository.");
    expect(await readRepository({ repository: REPOSITORY, fetchImpl })).toEqual({ repository: REPOSITORY, repositoryId: 77, defaultBranch: "main" });
    expect(calls.every(call => call.redirect === "error")).toBe(true);
    for (const body of [{ id: 0, full_name: REPOSITORY, default_branch: "main" }, { id: 77, full_name: "example-org/other", default_branch: "main" },
      { id: 77, full_name: REPOSITORY, default_branch: "bad..branch" }]) {
      expect(await refusal(readRepository({ repository: REPOSITORY, fetchImpl: github({ [API]: body }).fetchImpl })))
        .toEqual({ message: "GitHub could not read this repository.", status: 409 });
    }
    expect(await refusal(readRepository({ repository: REPOSITORY, fetchImpl: github({ [API]: 500 }).fetchImpl })))
      .toEqual({ message: "GitHub could not read this repository.", status: 409 });
    expect((await refusal(readRepository({ repository: "example-org/..", fetchImpl }))).status).toBe(400);
  });
});

describe("plugin release list", () => {
  it("lists published releases across pages, newest publication first, with prereleases marked and drafts left out", async () => {
    // GitHub pages by creation; the newest publication is on the second page.
    const first = Array.from({ length: 100 }, (_, index) => release(`v0.${index}`, new Date(Date.UTC(2025, 0, 1, 0, index)).toISOString()));
    first[3] = release("draft-tag", null, { draft: true });
    const { fetchImpl, calls } = github({
      [`${API}/releases?per_page=100&page=1`]: first,
      [`${API}/releases?per_page=100&page=2`]: [release("v2.0.0-rc.1", "2026-11-02T00:00:00Z", { prerelease: true }),
        release("v1.9.0", "2026-11-01T00:00:00Z", { name: "" }), release("v1.9.0", "2020-01-01T00:00:00Z"), { tag_name: "../x", draft: false,
          published_at: "2026-12-01T00:00:00Z" }],
    });
    const releases = await listReleases({ repository: REPOSITORY, fetchImpl });
    expect(calls).toHaveLength(2);
    expect(releases.slice(0, 2)).toEqual([
      { tag: "v2.0.0-rc.1", name: "Release v2.0.0-rc.1", publishedAt: "2026-11-02T00:00:00.000Z", prerelease: true },
      { tag: "v1.9.0", name: null, publishedAt: "2026-11-01T00:00:00.000Z", prerelease: false },
    ]);
    expect(releases.map(item => item.tag)).not.toContain("draft-tag");
    expect(releases.map(item => item.tag)).not.toContain("../x");
    expect(releases).toHaveLength(101);
    expect(releases.at(-1).tag).toBe("v0.0");
    // No field of a release beyond these four reaches staff; target_commitish is never read.
    expect(Object.keys(releases[0]).sort()).toEqual(["name", "prerelease", "publishedAt", "tag"]);
  });

  it("refuses a repository at the release bound instead of listing part of it", async () => {
    const page = Array.from({ length: 100 }, (_, index) => release(`p${index}`, "2026-01-01T00:00:00Z"));
    const routes = Object.fromEntries(Array.from({ length: 5 }, (_, index) => [`${API}/releases?per_page=100&page=${index + 1}`,
      page.map(row => ({ ...row, tag_name: `${row.tag_name}-${index}` }))]));
    const { fetchImpl, calls } = github(routes);
    expect((await refusal(listReleases({ repository: REPOSITORY, fetchImpl }))).message).toMatch(/^This repository has 500 or more releases/);
    expect(calls).toHaveLength(5);
  });

  it("treats an empty list as no releases and a non-list as a failure", async () => {
    expect(await listReleases({ repository: REPOSITORY, fetchImpl: github({ [`${API}/releases?per_page=100&page=1`]: [] }).fetchImpl })).toEqual([]);
    expect(await refusal(listReleases({ repository: REPOSITORY, fetchImpl: github({ [`${API}/releases?per_page=100&page=1`]: { message: "x" } }).fetchImpl })))
      .toEqual({ message: "GitHub could not list this repository's releases.", status: 409 });
  });
});

describe("plugin tag and branch resolution", () => {
  it("resolves a lightweight tag and an annotated tag with a slash in its name to the full commit", async () => {
    const light = github({ [`${API}/git/ref/tags/v1.0.0`]: { ref: "refs/tags/v1.0.0", object: { type: "commit", sha: sha("a") } } });
    expect(await resolveTag({ repository: REPOSITORY, tag: "v1.0.0", fetchImpl: light.fetchImpl })).toBe(sha("a"));
    const annotated = github({
      [`${API}/git/ref/tags/release/v1.2%2B1`]: { ref: "refs/tags/release/v1.2+1", object: { type: "tag", sha: sha("1") } },
      [`${API}/git/tags/${sha("1")}`]: { sha: sha("1"), object: { type: "tag", sha: sha("2") } },
      [`${API}/git/tags/${sha("2")}`]: { sha: sha("2"), object: { type: "commit", sha: sha("b") } },
    });
    expect(await resolveTag({ repository: REPOSITORY, tag: "release/v1.2+1", fetchImpl: annotated.fetchImpl })).toBe(sha("b"));
    expect(annotated.calls.map(call => new URL(call.url).origin)).toEqual(Array(3).fill("https://api.github.com"));
  });

  it("refuses a missing tag, another ref, a prefix list, a tree object and a long tag chain", async () => {
    const ref = `${API}/git/ref/tags/v1`;
    expect(await refusal(resolveTag({ repository: REPOSITORY, tag: "v1", fetchImpl: github({}).fetchImpl })))
      .toEqual({ message: "This repository has no tag named v1.", status: 404 });
    for (const body of [{ ref: "refs/tags/v1.0", object: { type: "commit", sha: sha("a") } },
      [{ ref: "refs/tags/v1", object: { type: "commit", sha: sha("a") } }]]) {
      expect((await refusal(resolveTag({ repository: REPOSITORY, tag: "v1", fetchImpl: github({ [ref]: body }).fetchImpl }))).status).toBe(404);
    }
    for (const object of [{ type: "tree", sha: sha("a") }, { type: "commit", sha: "abc" }, { type: "commit", sha: sha("A") }]) {
      expect((await refusal(resolveTag({ repository: REPOSITORY, tag: "v1", fetchImpl: github({ [ref]: { ref: "refs/tags/v1", object } }).fetchImpl })))
        .message).toBe("The tag v1 does not lead to a commit.");
    }
    const chain = { [ref]: { ref: "refs/tags/v1", object: { type: "tag", sha: sha("0") } } };
    for (let index = 0; index < 6; index += 1) {
      chain[`${API}/git/tags/${sha(String(index))}`] = { sha: sha(String(index)), object: { type: "tag", sha: sha(String(index + 1)) } };
    }
    const long = github(chain);
    expect((await refusal(resolveTag({ repository: REPOSITORY, tag: "v1", fetchImpl: long.fetchImpl }))).message).toBe("The tag v1 does not lead to a commit.");
    expect(long.calls).toHaveLength(5);
    // A tag object answered for another SHA is not this tag.
    const swapped = github({ [ref]: { ref: "refs/tags/v1", object: { type: "tag", sha: sha("1") } },
      [`${API}/git/tags/${sha("1")}`]: { sha: sha("2"), object: { type: "commit", sha: sha("b") } } });
    expect((await refusal(resolveTag({ repository: REPOSITORY, tag: "v1", fetchImpl: swapped.fetchImpl }))).message).toBe("The tag v1 does not lead to a commit.");
    expect((await refusal(resolveTag({ repository: REPOSITORY, tag: "../v1", fetchImpl: github({}).fetchImpl }))).status).toBe(400);
  });

  it("reads the default branch head through its exact ref", async () => {
    const { fetchImpl } = github({ [`${API}/git/ref/heads/main`]: { ref: "refs/heads/main", object: { type: "commit", sha: sha("c") } } });
    expect(await resolveBranchHead({ repository: REPOSITORY, branch: "main", fetchImpl })).toBe(sha("c"));
    expect((await refusal(resolveBranchHead({ repository: REPOSITORY, branch: "trunk", fetchImpl }))).message)
      .toBe("GitHub could not read the head of the trunk branch.");
  });
});

describe("plugin update order", () => {
  const compare = (status, patch = {}) => github({ [`${API}/compare/${sha("a")}...${sha("b")}?per_page=1`]: { status, ahead_by: 2, behind_by: 0,
    base_commit: { sha: sha("a") }, merge_base_commit: { sha: sha("a") }, ...patch } }).fetchImpl;
  it("offers only a release strictly ahead of the active commit", async () => {
    const ask = fetchImpl => isAhead({ repository: REPOSITORY, base: sha("a"), head: sha("b"), fetchImpl });
    expect(await ask(compare("ahead"))).toBe(true);
    expect(await ask(compare("behind", { ahead_by: 0, behind_by: 2 }))).toBe(false);
    expect(await ask(compare("diverged", { behind_by: 1, merge_base_commit: { sha: sha("9") } }))).toBe(false);
    expect(await ask(compare("identical", { ahead_by: 0 }))).toBe(false);
    expect(await ask(compare("ahead", { merge_base_commit: { sha: sha("9") } }))).toBe(false);
    expect((await refusal(ask(compare("ahead", { base_commit: { sha: sha("9") } })))).message)
      .toBe("GitHub could not compare the release with the installed version.");
  });
});
