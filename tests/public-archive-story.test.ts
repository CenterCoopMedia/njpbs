import { expect, it, vi } from "vitest";
import { archiveStoryResponse } from "../workers/src/public-archive-story";

const missing = () => new Response("not found", { status: 404 });
const request = (path = "/njspotlight/example/", method = "GET") => new Request(`https://example.org${path}`, { method });
const deps = { rendererSha: "a".repeat(40), render: async () => "<p>story</p>" };

it("leaves every response as it is when there is no archive reader, as in production", async () => {
  const response = missing();
  expect(await archiveStoryResponse(request(), response, deps)).toBe(response);
});

it("reads the archive only for a missing Spotlight page", async () => {
  const readStory = vi.fn(async () => null);
  const found = new Response("post");
  const other = missing();
  const posted = missing();
  expect(await archiveStoryResponse(request(), found, { ...deps, readStory })).toBe(found);
  expect(await archiveStoryResponse(request("/posts/example/"), other, { ...deps, readStory })).toBe(other);
  expect(await archiveStoryResponse(request(undefined, "POST"), posted, { ...deps, readStory })).toBe(posted);
  expect(readStory).not.toHaveBeenCalled();
  const none = missing();
  expect(await archiveStoryResponse(request(), none, { ...deps, readStory })).toBe(none);
  expect(readStory).toHaveBeenCalledWith("/njspotlight/example/");
});

it("asks the archive when the Post reader stops waiting, and keeps that answer without a story", async () => {
  const pending = (reason: string) =>
    new Response(null, { status: 503, headers: { "x-njpbs-unavailable-reason": reason } });
  const moved = async () => ({ kind: "moved-story", slug: "short-example" });
  const late = pending("post-decision-pending");
  expect((await archiveStoryResponse(request(), late, { ...deps, readStory: moved })).status).toBe(301);
  expect(await archiveStoryResponse(request(), late, { ...deps, readStory: async () => null })).toBe(late);
  expect(await archiveStoryResponse(request(), late, deps)).toBe(late);
  const withdrawn = pending("post-withdrawal-unknown");
  expect(await archiveStoryResponse(request(), withdrawn, { ...deps, readStory: moved })).toBe(withdrawn);
});

it("does not answer not found when the archive cannot be read", async () => {
  const readStory = async () => { throw new Error("unavailable"); };
  const response = await archiveStoryResponse(request(), missing(), { ...deps, readStory });
  expect([response.status, response.headers.get("cache-control")]).toEqual([503, "no-store"]);
});

it("redirects a story that a Post at another address replaced", async () => {
  const readStory = async () => ({ kind: "moved-story", slug: "short-example" });
  const response = await archiveStoryResponse(request(), missing(), { ...deps, readStory });
  expect([response.status, response.headers.get("location")]).toEqual([301, "/njspotlight/short-example/"]);
});
