import { build } from "esbuild";
import { Miniflare, Response as WorkerResponse } from "miniflare";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { prose } from "../../site/tests/fixtures/shadow-posts/fixtures";

// The production entry, run for the development target, and its compiled graph use service/Assets boundary fixtures.
// The real Firestore suite separately proves the exact candidate lease gate.
it("attests a leased dev baseline through the actual Worker entry and refuses an unknown candidate", async () => {
  const repo = fileURLToPath(new URL("../../", import.meta.url));
  const { rendererSha } = JSON.parse(await readFile(new URL("../../site/.public-post-renderer/renderer-release.json", import.meta.url), "utf8"));
  const bundle = await build({ entryPoints: [fileURLToPath(new URL("../../workers/src/public-no-build-entry.ts", import.meta.url))],
    absWorkingDir: repo, bundle: true, write: false, platform: "browser", format: "esm" });
  const body = JSON.stringify({ buildBatchId: "cms-fixture", generation: 7, commitSha: rendererSha });
  const read = (slug: string) => ({ ...prose, document: { ...prose.document, id: slug, published: { ...prose.document.published,
    metadata: { ...prose.document.published.metadata, slug, spotlightNews: true, categories: ["Water"], tags: ["Clean Rivers"] } } } });
  const published = read("post-2");
  const post = { kind: "post", published, receipt: { schemaVersion: 1, postId: "post-2", operationId: "00000000000000000001",
    sourceVersion: published.document.published.sourceVersion, rendererSha, generation: 5, admissionRevision: 1, slug: "post-2", spotlight: true,
    ownedSlugs: ["post-2"], visible: true, contextDigest: "b".repeat(64) } };
  const authority = `import { WorkerEntrypoint } from 'cloudflare:workers';
    const calls = [];
    const newsReads = {};
    export class PublicContentEntrypoint extends WorkerEntrypoint {
      getSpotlightMainStory(slug) { return slug.endsWith('-2') ? slug.slice(0, -2) : null; }
      getSpotlightStoryAtOldPath(path) { return path === '/2012/06/old-rail/' ? 'rail-2' : null; }
      getSpotlightTopicOfOldTag(tag) { return tag === 'n-j' ? 'nj' : null; }
      getArchiveAuthor(path) { return path === '/authors/first-person/' ? { name: 'First Person' } : null; }
      // The archive lets each visitor read 60 pages at once.
      getSpotlightNews(page, address) {
        newsReads[address] = (newsReads[address] ?? 0) + 1;
        if (newsReads[address] > 60) return { retryAfterSeconds: 1 };
        return { total: 1, page, pages: 1, lead: [], stories: [{ slug: 'rail', title: 'Rail', byline: '', date: '2024-01-02T00:00:00.000Z', spanish: false }] };
      }
      getArchiveStory(path) { return path === '/njspotlight/rail-2/' ? ${JSON.stringify(read("rail-2"))} : null; }
      getNoBuildPost(path, sha, method, probe) {
        if (path === '/njspotlight/post-2/') return ${JSON.stringify(post)};
        if (path.startsWith('/njspotlight/')) return { kind: 'pass' };
        calls.push({ path, sha, method, candidate: probe?.buildBatchId, version: probe?.versionId });
        if (path !== '/_publication.json' || sha !== ${JSON.stringify(rendererSha)} ||
            probe?.buildBatchId !== 'cms-fixture' || probe?.versionId !== 'fixture-version') throw new Error('Unknown candidate');
        return { kind: 'baseline-probe' };
      }
    }
    export default { fetch(request) { return Response.json(request.url.endsWith('/news-reads') ? newsReads : calls); } };`;
  const runtime = new Miniflare({ workers: [
    { config: { name: "dev-public-entry", type: "worker", compatibilityDate: "2026-07-09",
      manifest: { mainModule: "index.js", modules: { "index.js": { type: "esm", contents: bundle.outputFiles[0].text } } },
      env: { NO_BUILD_POST_RENDERER_SHA: { type: "text", value: rendererSha }, PUBLICATION_ENVIRONMENT: { type: "text", value: "development" },
        CMS_API: { type: "worker", worker: "authority", exportName: "PublicContentEntrypoint" },
        ASSETS: { type: "fetcher", handler: (request: { url: string }) => new URL(request.url).pathname === "/404/"
          ? new WorkerResponse('<title></title><main id="main"></main>', { headers: { "content-type": "text/html" } })
          : new URL(request.url).pathname.match(/^\/(njspotlight|2012|tag|author|politics|sponsorship|most-read|about\/[^/]+)\//)
          ? new WorkerResponse(null, { status: 404 })
          : new WorkerResponse(body, { headers: { "content-type": "application/json" } }) } } } },
    { config: { name: "authority", type: "worker", compatibilityDate: "2026-07-09",
      manifest: { mainModule: "index.js", modules: { "index.js": { type: "esm", contents: authority } } } } },
  ] });
  try {
    await runtime.ready;
    const valid = await runtime.dispatchFetch("https://dev-public.example.org/_publication.json?candidate=cms-fixture&version=fixture-version");
    expect(valid.status).toBe(200);
    expect(valid.headers.get("x-njpbs-publication-origin")).toBe("template-dev-public");
    expect(valid.headers.get("cache-control")).toBe("no-store");
    expect(await valid.text()).toBe(body);
    const unknown = await runtime.dispatchFetch("https://dev-public.example.org/_publication.json?candidate=foreign&version=fixture-version");
    expect(unknown.status).toBe(503);
    expect(await unknown.text()).not.toBe(body);
    const production = await runtime.dispatchFetch("https://njpbs.org/_publication.json?candidate=cms-fixture&version=fixture-version");
    expect(production.status).toBe(404);
    const authorityWorker = await runtime.getWorker("authority");
    const calls = await (await authorityWorker.fetch("https://fixture.example.org/calls")).json();
    expect(calls).toEqual([
      { path: "/_publication.json", sha: rendererSha, method: "GET", candidate: "cms-fixture", version: "fixture-version" },
      { path: "/_publication.json", sha: rendererSha, method: "GET", candidate: "foreign", version: "fixture-version" },
    ]);
    // A story from the archive opens its topic pages, and its second address names the first one.
    const story = await runtime.dispatchFetch("https://dev-public.example.org/njspotlight/rail-2/");
    const html = await story.text();
    expect([story.status, story.headers.has("x-njpbs-html-sha256")]).toEqual([200, false]);
    expect(html).toMatch(/<link rel="canonical" href="[^"]*\/njspotlight\/rail\/"/);
    expect(html).toContain('href="/njspotlight/topics/water/"');
    expect(html).toContain('href="/njspotlight/topics/clean-rivers/"');
    // An address of the old site opens the story here, and an unknown one finds nothing.
    const old = await runtime.dispatchFetch("https://dev-public.example.org/2012/06/old-rail?from=mail", { redirect: "manual" });
    expect([old.status, old.headers.get("location")]).toEqual([301, "/njspotlight/rail-2/?from=mail"]);
    expect((await runtime.dispatchFetch("https://dev-public.example.org/2012/06/never-there/")).status).toBe(404);
    for (const [path, target] of [["politics", "njspotlight/topics/politics"], ["tag/n-j", "njspotlight/topics/nj"], ["author/first-person", "authors/first-person"],
      // Staff exists here. Sponsorship finds nothing, so its readers get the page in the code.
      ["about/team", "staff"], ["about/business-and-advertising", "contact"]]) {
      const list = await runtime.dispatchFetch(`https://dev-public.example.org/${path}/`, { redirect: "manual" });
      expect([list.status, list.headers.get("location")]).toEqual([301, `/${target}/`]);
    }
    // On the day of the move, many visitors open old links at once. Each has a count of their own.
    const visitors = Array.from({ length: 200 }, (_, index) => `192.0.2.${index + 1}`);
    const moved = await Promise.all(visitors.map(async (address) => {
      const answer = await runtime.dispatchFetch("https://dev-public.example.org/most-read/", { redirect: "manual", headers: { "cf-connecting-ip": address } });
      return `${answer.status} ${answer.headers.get("location")}`;
    }));
    expect([...new Set(moved)]).toEqual(["301 /njspotlight/"]);
    expect(await (await authorityWorker.fetch("https://fixture.example.org/news-reads")).json()).toEqual(
      Object.fromEntries(visitors.map((address) => [address, 1])));
    // A Post keeps the exact bytes that its header proves, or its release stops.
    const own = await runtime.dispatchFetch("https://dev-public.example.org/njspotlight/post-2/");
    const bytes = Buffer.from(await own.arrayBuffer());
    expect(own.status).toBe(200);
    expect(bytes.toString()).toContain("post-topics");
    expect(own.headers.get("x-njpbs-html-sha256")).toBe(createHash("sha256").update(bytes).digest("hex"));
  } finally { await runtime.dispose(); }
});
