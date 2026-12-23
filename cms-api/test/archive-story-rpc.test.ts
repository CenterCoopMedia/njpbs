import { createExecutionContext, env as workerEnv } from "cloudflare:test";
import { afterEach, expect, it, vi } from "vitest";
import { PublicContentEntrypoint, type CmsApiEnv } from "../src/index";

const path = "/njspotlight/example/";
const development: CmsApiEnv = {
  ...workerEnv,
  PREVIEW_RENDERER: undefined,
  CMS_EDGE_ORIGIN_SECRET: "fixture-edge",
  CMS_DEPLOYMENT_ENVIRONMENT: "development",
  FIREBASE_PROJECT_ID: "njpbs-site-dev",
  FUNCTIONS_ORIGIN: "https://us-central1-njpbs-site-dev.cloudfunctions.net",
  ADMIN_ORIGIN: "https://dev-admin.example.org",
};
const entry = (changes = {}) => new PublicContentEntrypoint(createExecutionContext(), { ...development, ...changes });
afterEach(() => vi.unstubAllGlobals());

it("reads one archive story on development", async () => {
  let reply = () => Response.json({ story: { id: "one" } });
  vi.stubGlobal("fetch", async (_url: string, options: RequestInit) => {
    expect(JSON.parse(String(options.body))).toEqual({ mode: "archive-story-v1", path });
    return reply();
  });
  expect(await entry().getArchiveStory(path)).toEqual({ id: "one" });
  reply = () => Response.json({ story: null });
  expect(await entry().getArchiveStory(path)).toBeNull();
  reply = () => new Response(null, { status: 503 });
  await expect(entry().getArchiveStory(path)).rejects.toThrow("unavailable");
  await expect(entry().getArchiveStory("/posts/example/")).rejects.toThrow("refused");
});

it("reads one page of an archive author on development", async () => {
  const author = "/authors/ann-reed/2/";
  vi.stubGlobal("fetch", async (_url: string, options: RequestInit) => {
    expect(JSON.parse(String(options.body))).toEqual({ mode: "archive-author-v1", path: author });
    return Response.json({ author: { page: 2 } });
  });
  expect(await entry().getArchiveAuthor(author)).toEqual({ page: 2 });
  await expect(entry().getArchiveAuthor("/njspotlight/example/")).rejects.toThrow("refused");
});

it("answers null in production without a network request", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const production = {
    CMS_DEPLOYMENT_ENVIRONMENT: "production",
    FIREBASE_PROJECT_ID: "njpbs-site",
    FUNCTIONS_ORIGIN: "https://us-central1-njpbs-site.cloudfunctions.net",
    ADMIN_ORIGIN: "https://admin.njpbs.org",
  };
  expect(await entry(production).getArchiveStory(path)).toBeNull();
  expect(await entry(production).getArchiveAuthor("/authors/ann-reed/")).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});
