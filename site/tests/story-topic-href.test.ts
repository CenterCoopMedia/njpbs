import { afterEach, expect, it, vi } from "vitest";

afterEach(() => vi.unstubAllEnvs());

const hrefs = async (environment: string, spotlightNews?: boolean) => {
  vi.stubEnv("CMS_DEPLOYMENT_ENVIRONMENT", environment);
  vi.resetModules();
  const { storyTopicHref } = await import("../src/lib/story-topic-href");
  return [
    storyTopicHref({ spotlightNews }, "category", "NJ Decides 2026"),
    storyTopicHref({ spotlightNews }, "tag", "2026 MIDTERMS"),
    storyTopicHref({ spotlightNews }, "tag", "!"),
  ];
};

it("opens the topic page of the NJ Spotlight section from a labeled story, where the section is on", async () => {
  const posts = ["/posts/?category=NJ+Decides+2026", "/posts/?tag=2026+MIDTERMS", "/posts/?tag=%21"];
  expect(await hrefs("development", true)).toEqual([
    "/njspotlight/topics/nj-decides-2026/",
    "/njspotlight/topics/2026-midterms/",
    posts[2],
  ]);
  expect(await hrefs("development")).toEqual(posts);
  expect(await hrefs("production", true)).toEqual(posts);
});
