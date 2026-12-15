import { expect, it } from "vitest";
import { createNoBuildPostWorker } from "../workers/src/no-build-post-worker";

// The Worker completes a Post address with its trailing slash only when the
// shared Post address rule (post-slugs.ts) names a Post, in every section.
it.each([
  ["/posts/a-b", "/posts/a-b/"],
  ["/njspotlight/a-b", "/njspotlight/a-b/"],
  ["/es/posts/a-b", "/es/posts/a-b/"],
  ["/posts/A-b", "/posts/A-b"],
  ["/njspotlight/a_b", "/njspotlight/a_b"],
])("asks for %s as %s", async (pathname, decided) => {
  const asked: string[] = [];
  const worker = createNoBuildPostWorker({
    rendererSha: "a".repeat(40),
    cache: { async match() {}, async put() {} },
    render: async () => "",
    fetchAsset: async () => new Response(null, { status: 404 }),
    getDecision: async (path) => {
      asked.push(path);
      return { kind: "pass" } as never;
    },
  });
  expect(await worker.fetch(new Request(`https://njpbs.org${pathname}`))).toBeNull();
  expect(asked).toEqual([decided]);
});
