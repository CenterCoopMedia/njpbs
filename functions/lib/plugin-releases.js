"use strict";
// GitHub reads that turn a plugin link into one commit (#879, docs/cms/plugins.md "Install model").
// Every read goes to the fixed API origin through jsonGet: no redirect, a size cap and no provider
// body in any reply. Paths are built from checked segments only. A release's target_commitish is
// mutable and may name a branch, so it is never read: a release resolves through its tag ref, and an
// annotated tag through its tag objects, to the full commit SHA the review and the install then pin.
// The caller authorizes the staff member before any of these reads.
const { jsonGet } = require("./election-source-http");
const { PluginError } = require("./plugin-connections");
const { validGitRefName } = require("./plugins");

const API_HOST = "https://api.github.com";
const REPOSITORY = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;
const COMMIT = /^[0-9a-f]{40}$/;
// Releases list in creation order, not publication order, so every page is read before sorting.
// 500 releases is far past any plugin's; a repository at the bound is refused, never cut short.
const RELEASE_PAGE_SIZE = 100;
const MAX_RELEASE_PAGES = 5;
const MAX_RELEASES = RELEASE_PAGE_SIZE * MAX_RELEASE_PAGES;
// Release notes ride along with each release (at most 125,000 characters each on GitHub).
const RELEASE_PAGE_BYTES = 4 * 1024 * 1024;
const REF_BYTES = 64 * 1024;
const REPOSITORY_BYTES = 256 * 1024;
// A compare carries its file list; one commit per page keeps the rest small.
const COMPARE_BYTES = 8 * 1024 * 1024;
/** Annotated tags may point at other tags; a longer chain is refused. */
const MAX_TAG_DEPTH = 4;

const fail = (message, status = 409) => {
  throw new PluginError(message, status);
};
const segments = (value) => value.split("/").map(encodeURIComponent).join("/");

function repositoryUrl(repository) {
  const name = typeof repository === "string" ? repository.split("/")[1] : "";
  if (!REPOSITORY.test(repository) || name === "." || name === "..")
    fail("Use a GitHub repository as owner/name.", 400);
  return `${API_HOST}/repos/${segments(repository)}`;
}

/** One GitHub API read. A refusal becomes the given plain message; a 404 becomes `missing` when one is given. */
async function githubGet(url, { fetchImpl, limit = REF_BYTES, failure, missing = "" }) {
  try {
    return (await jsonGet(url, { fetchImpl, limit, headers: { Accept: "application/vnd.github+json" } })).data;
  } catch (error) {
    if (error.name !== "ElectionSourceError") throw error;
    if (missing && error.httpStatus === 404) fail(missing, 404);
    return fail(failure);
  }
}

/** The repository as GitHub names it, its numeric id and its default branch. */
async function readRepository({ repository, fetchImpl }) {
  const failure = "GitHub could not read this repository.";
  const repo = await githubGet(repositoryUrl(repository), { fetchImpl, limit: REPOSITORY_BYTES, failure });
  if (
    !Number.isSafeInteger(repo?.id) ||
    repo.id <= 0 ||
    typeof repo.full_name !== "string" ||
    !REPOSITORY.test(repo.full_name) ||
    repo.full_name.toLowerCase() !== repository.toLowerCase() ||
    !validGitRefName(repo.default_branch)
  )
    fail(failure);
  return { repository: repo.full_name, repositoryId: repo.id, defaultBranch: repo.default_branch };
}

/** A published release in the fields staff see; drafts and rows Boardwalk cannot read are left out. */
function releaseView(row) {
  if (!row || typeof row !== "object" || row.draft !== false || !validGitRefName(row.tag_name)) return null;
  const published = typeof row.published_at === "string" ? Date.parse(row.published_at) : Number.NaN;
  if (!Number.isFinite(published)) return null;
  const name =
    typeof row.name === "string"
      ? row.name
          .replace(/\p{Cc}/gu, " ")
          .trim()
          .slice(0, 120)
      : "";
  return {
    tag: row.tag_name,
    name: name || null,
    publishedAt: new Date(published).toISOString(),
    prerelease: row.prerelease === true,
  };
}

/** Every published release, prereleases included and marked, newest publication first. */
async function listReleases({ repository, fetchImpl }) {
  const byTag = new Map();
  for (let page = 1; page <= MAX_RELEASE_PAGES; page += 1) {
    const rows = await githubGet(`${repositoryUrl(repository)}/releases?per_page=${RELEASE_PAGE_SIZE}&page=${page}`, {
      fetchImpl,
      limit: RELEASE_PAGE_BYTES,
      failure: "GitHub could not list this repository's releases.",
    });
    if (!Array.isArray(rows)) fail("GitHub could not list this repository's releases.");
    for (const release of rows.map(releaseView))
      if (release && !byTag.has(release.tag)) byTag.set(release.tag, release);
    if (rows.length < RELEASE_PAGE_SIZE) {
      return [...byTag.values()].sort(
        (a, b) => b.publishedAt.localeCompare(a.publishedAt) || (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0),
      );
    }
  }
  return fail(`This repository has ${MAX_RELEASES} or more releases, more than Boardwalk can list.`);
}

/** The object one exact ref names, after checking GitHub answered for that ref and no other. */
async function readRef({ repository, ref, fetchImpl, failure, missing }) {
  const row = await githubGet(`${repositoryUrl(repository)}/git/ref/${segments(ref)}`, { fetchImpl, failure, missing });
  // The single-ref endpoint answers one ref; a list (prefix matches) or another name is not this ref.
  if (Array.isArray(row) || row?.ref !== `refs/${ref}` || !row.object || typeof row.object !== "object")
    fail(missing, 404);
  return row.object;
}

/** The commit a tag names, through at most MAX_TAG_DEPTH annotated tag objects. */
async function resolveTag({ repository, tag, fetchImpl }) {
  if (!validGitRefName(tag)) fail("Choose a release or tag of this repository.", 400);
  const failure = "GitHub could not read this repository's tags.";
  const notCommit = `The tag ${tag} does not lead to a commit.`;
  let object = await readRef({
    repository,
    ref: `tags/${tag}`,
    fetchImpl,
    failure,
    missing: `This repository has no tag named ${tag}.`,
  });
  for (let depth = 0; object?.type === "tag"; depth += 1) {
    const sha = object.sha;
    if (depth === MAX_TAG_DEPTH || typeof sha !== "string" || !COMMIT.test(sha)) fail(notCommit);
    const row = await githubGet(`${repositoryUrl(repository)}/git/tags/${sha}`, { fetchImpl, failure });
    if (row?.sha !== sha || !row.object || typeof row.object !== "object") fail(notCommit);
    object = row.object;
  }
  if (object?.type !== "commit" || typeof object.sha !== "string" || !COMMIT.test(object.sha)) fail(notCommit);
  return object.sha;
}

/** The current head commit of a branch; used only for the default branch of a repository with no release. */
async function resolveBranchHead({ repository, branch, fetchImpl }) {
  if (!validGitRefName(branch)) fail("GitHub could not read this repository.");
  const missing = `GitHub could not read the head of the ${branch} branch.`;
  const object = await readRef({ repository, ref: `heads/${branch}`, fetchImpl, failure: missing, missing });
  if (object?.type !== "commit" || typeof object.sha !== "string" || !COMMIT.test(object.sha)) fail(missing);
  return object.sha;
}

/** Whether `head` strictly follows `base`: base is its ancestor and head adds at least one commit. */
async function isAhead({ repository, base, head, fetchImpl }) {
  if (!COMMIT.test(base) || !COMMIT.test(head))
    fail("GitHub could not compare the release with the installed version.");
  const row = await githubGet(`${repositoryUrl(repository)}/compare/${base}...${head}?per_page=1`, {
    fetchImpl,
    limit: COMPARE_BYTES,
    failure: "GitHub could not compare the release with the installed version.",
  });
  if (row?.base_commit?.sha !== base) fail("GitHub could not compare the release with the installed version.");
  return (
    row.status === "ahead" &&
    row.behind_by === 0 &&
    Number.isSafeInteger(row.ahead_by) &&
    row.ahead_by > 0 &&
    row.merge_base_commit?.sha === base
  );
}

module.exports = { MAX_RELEASES, MAX_TAG_DEPTH, readRepository, listReleases, resolveTag, resolveBranchHead, isAhead };
