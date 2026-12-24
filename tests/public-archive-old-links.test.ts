import { expect, it, vi } from "vitest";
import { oldStoryPath } from "../packages/content-core/src/spotlight-archive-paths";
import { oldStoryResponse } from "../workers/src/public-archive-old-links";

const missing = () => new Response("Not found", { status: 404 });
const get = (path: string, storyAt: (path: string) => Promise<string | null>, response = missing(), method = "GET") =>
  oldStoryResponse(new Request(`https://example.org${path}`, { method }), response, storyAt);

it("knows the address of each kind of story on the old site", () => {
  const paths = ["/2012/06/12-0614-0121/", "/stories/11/1102/0028/", "/stories/15/06/18/state-board/", "/video/caf%c3%a9",
    "/podcast/episode-5/", "/special-report/guide/", "/blog-post/note/"];
  expect(paths.map(oldStoryPath)).toEqual([...paths.slice(0, 3), "/video/caf%C3%A9/", ...paths.slice(4)]);
  const others = ["/", "/2012/06/", "/video/", "/video/a/b/", "/tag/water/", "/njspotlight/story/", "/video/a%2Fb/", undefined];
  expect(others.map(oldStoryPath)).toEqual(others.map(() => null));
});

it("leads an old address that finds nothing to its story", async () => {
  const storyAt = vi.fn(async () => "new-slug");
  const response = await get("/2012/06/old-slug?a=1", storyAt);
  expect(storyAt).toHaveBeenCalledWith("/2012/06/old-slug/");
  expect([response!.status, response!.headers.get("location")]).toEqual([301, "/njspotlight/new-slug/?a=1"]);
});

it("leaves every other request alone", async () => {
  const storyAt = vi.fn(async () => "new-slug");
  expect(await get("/2012/06/old-slug/", storyAt, new Response("A page here"))).toBeNull();
  expect(await get("/about/", storyAt)).toBeNull();
  expect(await get("/2012/06/old-slug/", storyAt, missing(), "POST")).toBeNull();
  expect(storyAt).not.toHaveBeenCalled();
  expect(await get("/2012/06/never-there/", async () => null)).toBeNull();
});

it("does not say that a story is missing when the database gives no answer", async () => {
  const response = await get("/2012/06/old-slug/", async () => { throw new Error("No answer"); });
  expect([response!.status, response!.headers.get("cache-control")]).toEqual([503, "no-store"]);
  expect(response!.headers.get("x-njpbs-unavailable-reason")).toBe("spotlight-archive-unavailable");
});
