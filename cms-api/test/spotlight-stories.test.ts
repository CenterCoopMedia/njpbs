import { env as workerEnv } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { expect, it } from "vitest";
import { createCmsApiHandler, type CmsApiEnv } from "../src/index";
import type { SpotlightStories } from "../src/spotlight-stories";

const SPOTLIGHT_STORIES = (workerEnv as unknown as { SPOTLIGHT_STORIES: DurableObjectNamespace<SpotlightStories> })
  .SPOTLIGHT_STORIES;
const row = (id: string, title: string, body = "") => ({
  id,
  guid: `urn:${id}`,
  slug: id,
  title,
  date: "2020-01-02",
  byline: "Ann Reed",
  summary: "",
  publishedAt: "2020-01-02T05:00:00Z",
  modifiedAt: "2020-01-02T05:00:00Z",
  video: false,
  image: null,
  categories: ["Education", "Education"],
  tags: ["Education", "Water"],
  body,
});
const post = (changes: unknown, headers: HeadersInit = { "x-njpbs-cms-edge": "fixture-edge" }, binding = true) =>
  createCmsApiHandler().fetch(
    new Request("https://api.example.org/_internal/spotlight-stories", {
      method: "POST",
      headers,
      body: JSON.stringify(changes),
    }),
    {
      ...workerEnv,
      CMS_EDGE_ORIGIN_SECRET: "fixture-edge",
      SPOTLIGHT_STORIES: binding ? SPOTLIGHT_STORIES : undefined,
    } as unknown as CmsApiEnv,
  );
const find = (words: string) =>
  runInDurableObject(SPOTLIGHT_STORIES.getByName("published"), (_: SpotlightStories, { storage }) =>
    [
      ...storage.sql.exec(
        "SELECT id FROM story_text JOIN story ON n = story_text.rowid WHERE story_text MATCH ? ORDER BY id",
        words,
      ),
    ].map(({ id }) => id),
  );

it("saves, replaces and removes stories, so the search finds only the present text", async () => {
  const first = await post([
    { id: "a", row: row("a", "Peña’s water plan", "The old text") },
    { id: "b", row: row("b", "Schools") },
  ]);
  expect([first.status, await first.json()]).toEqual([200, { total: 2 }]);
  expect(await find("pena water")).toEqual(["a"]);
  expect(await (await post([{ id: "a", row: row("a", "Rivers", "The new text") }])).json()).toEqual({ total: 2 });
  expect(await find("text")).toEqual(["a"]);
  expect(await find("old OR pena")).toEqual([]);
  expect(
    await (
      await post([
        { id: "a", row: null },
        { id: "never-there", row: null },
      ])
    ).json(),
  ).toEqual({ total: 1 });
  expect(await find("reed")).toEqual(["b"]);
  // One wrong story stops the whole group.
  await expect(
    post([
      { id: "b", row: null },
      { id: "c", row: { ...row("c", "C"), date: null } },
    ]),
  ).rejects.toThrow();
  expect(await find("reed")).toEqual(["b"]);
});

it("refuses a request without the server credential, and has no such address without the binding", async () => {
  expect((await post([], {})).status).toBe(403);
  expect((await post([], { "x-njpbs-cms-edge": "fixture-edge", origin: "https://admin.njpbs.org" })).status).toBe(403);
  expect((await post([], undefined, false)).status).toBe(404);
});
