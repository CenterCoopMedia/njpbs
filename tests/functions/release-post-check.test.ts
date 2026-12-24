import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { Timestamp } from "firebase-admin/firestore";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearEmulatorFirestore, isolatedFirestore } from "../helpers/emulator-firestore.js";
import { checkReleasePosts, forkReleasePostRenderer } from "../../site/scripts/release-post-check";
import { checkPostsBeforeLease } from "../../site/scripts/activate-public-worker-candidate";
import { checkLiveReleasePosts, failedPostText } from "../../site/scripts/check-release-posts";

const require = createRequire(import.meta.url);
const { listNoBuildPostOwners, OWNER_COLLECTION, CAPABILITY_PATH } = require("../../functions/lib/no-build-post-ownership.js");
const { selectReleasePosts } = require("../../functions/lib/release-post-selection.js");
const { initialPublicDeploymentPointer } = require("../../functions/lib/public-deployment.js");
const { publicationTarget } = require("../../functions/lib/publication-target.js");

const db = isolatedFirestore("release-post-check.test.ts");
const active = "a".repeat(40);
const next = "b".repeat(40);
const target = publicationTarget("production");
const prose = { id: "p", type: "prose", order: 0, visible: true, data: { html: "<p>Text</p>" } };

type PostFixture = { day?: number; blocks?: unknown[]; visible?: boolean; slug?: string; [field: string]: unknown };
async function post(id: string, { day = 1, blocks = [prose], visible = true, ...metadata }: PostFixture = {}) {
  const slug = metadata.slug ?? id;
  await db.doc(`cmsPosts/${id}`).set({
    id,
    type: "post",
    version: 1,
    status: visible ? "published" : "approved",
    publiclyVisible: visible,
    published: {
      sourceVersion: 1,
      publishedAt: `2026-12-${String(day).padStart(2, "0")}T12:00:00.000Z`,
      blocks,
      metadata: { type: "post", title: id, date: "2026-12-01", previousSlugs: [], tags: [], locale: "en", ...metadata, slug },
    },
  });
  await db.doc(`${OWNER_COLLECTION}/${id}`).set({
    schemaVersion: 1, postId: id, operationId: "A".repeat(20), sourceVersion: 1, visible, slug, ownedSlugs: [slug],
    mode: "dynamic", servingEnabled: true, generation: 1, rendererSha: active,
  });
}
/** The active release was reserved now: Posts written before this call are not changed Posts. */
async function releaseNow() {
  await new Promise((resolve) => setTimeout(resolve, 5));
  await db.doc("system/publicDeployment/buildBatches/baseline").set({ generation: 1, reservedAt: Timestamp.now() });
  await new Promise((resolve) => setTimeout(resolve, 5));
}
const select = async () => selectReleasePosts({ firestore: db, owners: await listNoBuildPostOwners({ firestore: db }) });

beforeEach(async () => {
  await clearEmulatorFirestore(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${db.projectId}/databases/(default)/documents`, { method: "DELETE" }, db);
  await db.doc("system/noBuildPostAdmission").set({ schemaVersion: 2, revision: 1, enabled: true, families: { posts: { mode: "all" } }, backgroundBucket: "fixture-bucket" });
  await db.doc("system/publicDeployment").set({ ...initialPublicDeploymentPointer(), activeGeneration: 1, 
    activeDeploymentId: "11111111-1111-4111-8111-111111111111", activeCommitSha: active,
    lastReservedGeneration: 1, newestEligibleGeneration: 1, newestEligibleBuildBatchId: "baseline", mediaLifecycleReady: true });
  await db.doc(CAPABILITY_PATH).set({ schemaVersion: 2, rendererSha: active, servingEnabled: true, generation: 1 });
  await db.doc("system/publicDeployment/contexts/public").set({ schemaVersion: 1, revision: 1 });
});

describe("the Posts that a release reads", () => {
  it("takes the Posts changed since the last release and the newest Post of each kind", async () => {
    await db.doc("media_assets/11111111-1111-4111-8111-111111111111").set({ url: "https://media.example.org/a.jpg" });
    const divider = { ...prose, type: "divider" };
    const image = { ...prose, type: "image", data: { assetId: "11111111-1111-4111-8111-111111111111", alt: "" } };
    const row = { ...prose, type: "row", data: { columns: [{ blocks: [{ ...prose, type: "embed" }] }] } };
    await post("older-text", { day: 1 });
    await post("newer-text", { day: 2 });
    await post("photo", { day: 3, blocks: [prose, image] });
    await post("columns", { day: 4, blocks: [row] });
    await post("spanish", { day: 5, slug: "es/noticia" });
    await post("link", { day: 6, blocks: [], contentLinkMode: "custom", contentLinkUrl: "https://example.org/" });
    await post("withdrawn", { day: 7, visible: false, blocks: [divider] });
    await post("hidden", { day: 8, blocks: [{ ...prose, id: "r", type: "row", visible: false, data: { columns: [12] } },
      { ...divider, layout: { rowId: "r", column: 0 } }, { ...image, visible: false }] });
    await releaseNow();
    await post("changed", { day: 1 });

    const { reasons, summary } = await select();
    expect(Object.fromEntries(reasons)).toEqual({
      changed: ["changed since the last release"],
      spanish: ["newest with block prose", "newest with Spanish"],
      photo: ["newest with block image", "newest with photo host media.example.org"],
      columns: ["newest with block row", "newest with block embed"],
      link: ["newest with custom link"],
    });
    expect(summary).toMatchObject({ changed: 1, examples: 4, examplesFrom: "the newest 500 Posts" });
    // Only a withdrawn Post and a hidden row have a divider, so no Post proves it. The photo example is an older Post.
    expect(summary.notChecked).toEqual(expect.arrayContaining(["block divider", "live blog", "NJ Spotlight News"]));
    expect(summary.notChecked).not.toContain("block embed");
  });

  it("takes every Post when no earlier release time is known", async () => {
    await post("one", { day: 1 });
    await post("two", { day: 2 });
    expect([...(await select()).reasons.keys()].sort()).toEqual(["one", "two"]);
  });
});

describe("the check before the lease", () => {
  const live = (answers: Record<string, () => Response>) =>
    vi.fn(async (url: string) => answers[new URL(url).pathname]()) as never;
  const shown = () => new Response("page", { headers: { "x-njpbs-content-source": "cms-no-build" } });
  const failed = () => new Response("", { status: 503, headers: { "x-njpbs-unavailable-reason": "post-reader-failed" } });
  // The answers of the new release's public Worker. The runtime suite runs the real one.
  const run = (fetchPublic: never, refuse: string[], meanwhile = async () => {}) => {
    const stop = vi.fn(async () => {});
    const page = new TextEncoder().encode("<!doctype html><html></html>");
    const serve = vi.fn(async (url: string, replies: Record<string, unknown>) => {
      const { receipt } = replies[new URL(url).pathname] as { receipt: Record<string, string | number> };
      if (refuse.includes(String(receipt.slug))) return { status: 503, headers: [["cache-control", "no-store"]] as [string, string][], body: new Uint8Array() };
      return { status: 200, body: page, headers: Object.entries({ "cache-control": "no-store", "x-njpbs-content-source": "cms-no-build",
        "x-njpbs-publication-operation": receipt.operationId, "x-njpbs-source-version": receipt.sourceVersion, "x-njpbs-renderer-sha": receipt.rendererSha,
        "x-njpbs-admission-revision": receipt.admissionRevision, "x-njpbs-html-sha256": createHash("sha256").update(page).digest("hex"),
      }).map(([name, value]): [string, string] => [name, String(value)]) };
    });
    const explain = async () => "Unknown block type";
    return { stop, serve, result: checkReleasePosts({ firestore: db, target, commitSha: next, activeCommitSha: active,
      rendererDirectory: "/unused", fetchPublic, startRenderer: async () => (await meanwhile(), { serve, explain, stop }), wait: async () => {}, settleMs: 0 }) };
  };

  it("separates a Post that readers would lose from one that they do not see now", async () => {
    for (const id of ["fine", "lost", "dark"]) await post(id, { blocks: [] });
    const fetchPublic = live({ "/posts/lost/": shown, "/posts/dark/": failed });
    const { result, serve, stop } = run(fetchPublic, ["lost", "dark"]);
    const { broken, alreadyBroken, summary } = await result;
    expect(broken).toEqual([{ postId: "lost", operationId: "A".repeat(20), path: "/posts/lost/", reason: "Unknown block type", selected: expect.any(Array) }]);
    expect(alreadyBroken).toEqual([{ postId: "dark", operationId: "A".repeat(20), path: "/posts/dark/", reason: "Unknown block type", selected: expect.any(Array) }]);
    expect(summary).toMatchObject({ rendered: 3, changed: 3 });
    expect(serve).toHaveBeenCalledTimes(3);
    expect(stop).toHaveBeenCalledOnce();
  });

  it("asks the live site again after no answer, a pending answer and one failed answer", async () => {
    await post("lost", { blocks: [] });
    const answers = [() => { throw new TypeError("fetch failed"); },
      () => new Response("", { status: 503, headers: { "x-njpbs-publication-refresh": "pending" } }), failed, shown];
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { result } = run(live({ "/posts/lost/": () => answers.shift()!() }), ["lost"]);
    expect((await result).broken).toHaveLength(1);
    expect(answers).toHaveLength(0);
  });

  it("stops when a sign-in page answers in place of the site", async () => {
    await post("lost", { blocks: [] });
    const { result, stop } = run(live({ "/posts/lost/": () => new Response(null, { status: 302, headers: { location: "https://login.example.org/" } }) }), ["lost"]);
    await expect(result).rejects.toThrow("was not answered by the public Worker");
    expect(stop).toHaveBeenCalledOnce();
  });

  it("names a Post that the content service refuses, and goes on", async () => {
    await post("mismatch", { blocks: [] });
    await db.doc("cmsPosts/mismatch").update({ "published.sourceVersion": 9 });
    // Staff publish it again after the owners were read: the later publication is the one that was refused.
    const { result, serve } = run(live({ "/posts/mismatch/": failed }), [], async () => {
      await db.doc(`${OWNER_COLLECTION}/mismatch`).update({ operationId: "B".repeat(20) });
    });
    expect(await result).toMatchObject({ broken: [], alreadyBroken: [{ postId: "mismatch", operationId: "B".repeat(20), reason: expect.stringContaining("The content service refuses") }] });
    expect(serve).not.toHaveBeenCalled();
  });
});

describe("the renderer process", () => {
  it("renders with the program that a release keeps, in a process of its own", async () => {
    await post("fine", { blocks: [] });
    await post("lost", { blocks: [] });
    const rendererDirectory = await mkdtemp(path.join(tmpdir(), "release-renderer-"));
    try {
      await mkdir(path.join(rendererDirectory, "server"));
      await writeFile(path.join(rendererDirectory, "renderer-release.json"), JSON.stringify({ rendererSha: next }));
      await writeFile(path.join(rendererDirectory, "server/entry.mjs"), `export const rendererSha = ${JSON.stringify(next)};
        export async function renderPublishedPost(content) {
          if (content.posts[0].slug === "lost") throw new Error("This template fails");
          return "<!doctype html><html></html>";
        }
        ${["PostIndex", "Page", "RecordFamily"].map((name) => `export const renderPublished${name} = null;`).join("")}
        export const renderPublicPageContext = null;`);
      const options = { firestore: db, target, commitSha: next, activeCommitSha: active, rendererDirectory, wait: async () => {}, settleMs: 0,
        fetchPublic: vi.fn(async () => new Response("page", { headers: { "x-njpbs-content-source": "cms-no-build" } })) as never };
      expect(await checkReleasePosts(options)).toMatchObject({
        broken: [{ postId: "lost", reason: "This template fails" }], alreadyBroken: [], summary: { rendered: 2 } });
      await expect(forkReleasePostRenderer({ rendererDirectory, commitSha: active, environment: "production" }))
        .rejects.toThrow("The release renderer ended with code 1");
    } finally {
      await rm(rendererDirectory, { recursive: true, force: true });
    }
  });
});

describe("the activation command", () => {
  const prepared = { buildBatchId: "next", generation: 2, commitSha: next } as never;
  const answer = (broken: string[], alreadyBroken: string[]) => vi.fn(async () => {
    const unshown = (id: string) => ({ postId: id, operationId: `op-${id}`, path: `/posts/${id}/`, reason: "Unknown block type", selected: [] });
    return { posts: ["fine", ...broken, ...alreadyBroken], broken: broken.map(unshown), alreadyBroken: alreadyBroken.map(unshown), summary: {} };
  });
  let release: string;
  const before = (check: ReturnType<typeof answer>) =>
    checkPostsBeforeLease({ firestore: db, prepared, preparedArtifactPath: path.join(release, "prepared-worker.json"), target, check });
  afterEach(() => rm(release, { recursive: true, force: true }));
  beforeEach(async () => {
    release = await mkdtemp(path.join(tmpdir(), "release-"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  });

  it("refuses a release that would take a Post from readers, and leases nothing", async () => {
    const pointer = (await db.doc("system/publicDeployment").get()).data();
    await expect(before(answer(["lost"], ["dark"]))).rejects.toThrow("- /posts/lost/ (lost): Unknown block type");
    expect((await db.doc("system/publicDeployment").get()).data()).toEqual(pointer);
  });

  it("names five Posts and counts the others", async () => {
    const lost = Array.from({ length: 53 }, (_, index) => `lost-${index}`);
    await expect(before(answer(lost, []))).rejects.toThrow(/53 Post\(s\)[^]*\(lost-4\): Unknown block type\n- and 48 more\n/);
  });

  it("goes on past a Post that readers do not see now, and passes it to the proof after the switch", async () => {
    const check = answer([], ["dark"]);
    expect(await before(check)).toEqual(new Map([["dark", "op-dark"]]));
    expect(check).toHaveBeenCalledWith(expect.objectContaining({ commitSha: next, activeCommitSha: active, rendererDirectory: path.join(release, "renderer") }));
  });

  it.each([
    ["has the lease", { candidateBuildBatchId: "next" }],
    ["has the traffic", { activeGeneration: 2 }],
  ])("renders nothing when this release %s", async (_state, pointer) => {
    await db.doc("system/publicDeployment").update(pointer);
    const check = answer(["lost"], []);
    expect(await before(check)).toEqual(new Map());
    expect(check).not.toHaveBeenCalled();
  });

  it("keeps the Posts that readers did not see before when the command runs again with the lease", async () => {
    await before(answer([], ["dark"]));
    await db.doc("system/publicDeployment").update({ candidateBuildBatchId: "next" });
    expect(await before(answer(["lost"], []))).toEqual(new Map([["dark", "op-dark"]]));
  });

  describe("the reads at the end of the release run", () => {
    const candidate = { commitSha: next, workerVersionId: "fixture" };
    const verify = vi.fn().mockResolvedValue([{ postId: "fine", slug: "fine", reason: "status expected 200, found 503" }]);
    const after = () => checkLiveReleasePosts({ firestore: db, prepared, preparedArtifactPath: path.join(release, "prepared-worker.json"), target, verify });
    const live = async () => {
      await db.doc("system/publicDeployment").update({ activeCommitSha: next });
      await db.doc("system/publicDeployment/buildBatches/next/candidates/worker").set(candidate);
    };

    it("reads the chosen Posts and the Posts changed since then, without those that readers did not see before", async () => {
      await post("older");
      await new Promise((resolve) => setTimeout(resolve, 5));
      await before(answer([], ["dark"]));
      await post("published-since");
      await live();
      expect(await after()).toEqual([expect.objectContaining({ postId: "fine" })]);
      expect(verify).toHaveBeenCalledWith(expect.objectContaining({ candidate,
        posts: new Set(["fine", "dark", "published-since"]), knownFailures: new Map([["dark", "op-dark"]]), nameWrongAnswers: true }));
    });

    it("names a withdrawn Post that is public again, also after more than five other Posts", () => {
      const wrong = Array.from({ length: 7 }, (_, index) => ({ postId: `p${index}`, slug: `story-${index}`, reason: "found 503" }));
      const text = failedPostText([...wrong, { postId: "gone", slug: "gone-story", reason: "status expected 410, found 200", withdrawnServed: true }]);
      expect(text).toContain("The live release gives a wrong answer for 7 Post(s):\n- story-0 (p0): found 503");
      expect(text).toContain("- and 2 more");
      expect(text.endsWith("The live release shows 1 withdrawn Post(s) again:\n- gone-story (gone): status expected 410, found 200")).toBe(true);
      expect(failedPostText(wrong.slice(0, 1))).not.toContain("withdrawn");
    });

    it("refuses without a list, and when another release has the traffic", async () => {
      await live();
      await expect(after()).rejects.toThrow("has no list of Posts");
      await db.doc("system/publicDeployment").update({ activeCommitSha: active });
      await before(answer([], []));
      await expect(after()).rejects.toThrow("Another release has the traffic");
    });
  });
});
