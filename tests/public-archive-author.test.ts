import { expect, it, vi } from "vitest";
import { archiveAuthorHtml, archiveAuthorResponse } from "../workers/src/public-archive-author";

const author = {
  name: "Ann <Reed>", path: "/authors/ann-reed/", total: 51, page: 1, pages: 2,
  stories: [{ title: "Rail & road", date: "2020-05-01", slug: "rail-road" }],
};
const shell = () => new Response('<title>x</title><meta name="robots" content="noindex"><main id="main">Not found</main>',
  { status: 404, headers: { "content-type": "text/html" } });
const request = (path = "/authors/ann-reed/") => new Request(`https://example.org${path}`);
const setup = (copy?: { json(): Promise<unknown>; uploaded: Date }) => {
  const tasks: Promise<unknown>[] = [];
  const store = { get: vi.fn(async () => copy ?? null), put: vi.fn(async () => null), delete: vi.fn(async () => undefined) };
  return { tasks, store, readAuthor: vi.fn(async (): Promise<unknown> => author), fetchAsset: async () => shell(),
    waitUntil: (task: Promise<unknown>) => void tasks.push(task) };
};
const answer = (response: Response, deps: ReturnType<typeof setup>, path?: string) =>
  archiveAuthorResponse(request(path), Promise.resolve(response), deps as never);

it("writes names and titles as text and links the next page", () => {
  const html = archiveAuthorHtml(author);
  expect(html).toContain("<h1>Ann &lt;Reed&gt;</h1>");
  expect(html).toContain('<a href="/njspotlight/rail-road/">Rail &amp; road</a>');
  expect(html).toContain('rel="next" href="/authors/ann-reed/2/"');
  expect(html).not.toContain('rel="prev"');
});

it("leaves a built page, another address and production as they are", async () => {
  const deps = setup();
  const built = new Response("staff");
  const missing = shell();
  expect(await (await answer(built, setup())).text()).toBe("staff");
  expect(await answer(missing, deps, "/posts/ann-reed/")).toBe(missing);
  expect(await answer(missing, { ...deps, readAuthor: undefined as never })).toBe(missing);
  expect(deps.readAuthor).not.toHaveBeenCalled();
});

it("answers from its own copy without a wait for the content service", async () => {
  const deps = setup({ json: async () => author, uploaded: new Date() });
  const response = await answer(new Response(null, { status: 503 }), deps);
  expect(response.status).toBe(200);
  expect(await response.text()).toContain("Rail &amp; road");
  expect(deps.readAuthor).not.toHaveBeenCalled();
  const old = setup({ json: async () => author, uploaded: new Date(0) });
  expect((await answer(shell(), old)).status).toBe(200);
  await Promise.all(old.tasks);
  expect(old.store.put).toHaveBeenCalledOnce();
});

it("keeps not found for an unknown author and does not say it when the read fails", async () => {
  const none = setup();
  none.readAuthor.mockResolvedValue(null);
  const missing = shell();
  expect(await answer(missing, none)).toBe(missing);
  expect(none.store.delete).toHaveBeenCalledOnce();
  const unwritable = setup();
  unwritable.store.put.mockRejectedValue(new Error("unavailable"));
  expect((await answer(shell(), unwritable)).status).toBe(200);
  const failed = setup();
  failed.readAuthor.mockRejectedValue(new Error("unavailable"));
  expect((await answer(shell(), failed)).status).toBe(503);
});

it("sends another address of a person to the right page", async () => {
  const deps = setup();
  deps.readAuthor.mockResolvedValue({ moved: "/authors/ann-reed/" });
  const response = await answer(shell(), deps, "/authors/ann-b-reed/");
  expect([response.status, response.headers.get("location")]).toEqual([301, "/authors/ann-reed/"]);
  // No staff page answers this address now, but it can come back.
  deps.readAuthor.mockResolvedValue({ moved: "/authors/ann-reed/njspotlight/", temporary: true });
  expect((await answer(shell(), deps)).status).toBe(302);
});

it("adds the archive line to a staff page from its own copy, and keeps the page without one", async () => {
  const page = () => new Response('<header class="author-work__head"></header><ul></ul>', { headers: { etag: "a" } });
  const list = { ...author, path: "/authors/ann-reed/njspotlight/", total: 1204 };
  const known = await answer(page(), setup({ json: async () => list, uploaded: new Date() }));
  expect(await known.text()).toContain('</header><p class="archive-author__line"><a href="/authors/ann-reed/njspotlight/">1,204 stories');
  expect(known.headers.get("etag")).toBeNull();
  const first = setup();
  first.readAuthor.mockResolvedValue(null);
  expect((await answer(page(), first)).headers.get("etag")).toBeNull();
  await Promise.all(first.tasks);
  expect(first.readAuthor).toHaveBeenCalledWith("/authors/ann-reed/njspotlight/");
  expect(first.store.put).toHaveBeenCalledWith(expect.stringContaining("/authors/ann-reed/njspotlight/"), "null");
});
