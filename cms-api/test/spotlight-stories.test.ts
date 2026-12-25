import { env as workerEnv } from "cloudflare:workers";
import { createExecutionContext, runInDurableObject } from "cloudflare:test";
import { expect, it } from "vitest";
import { createCmsApiHandler, PublicContentEntrypoint, type CmsApiEnv } from "../src/index";
import type { SpotlightSearch, SpotlightStories } from "../src/spotlight-stories";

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
  oldPaths: [] as string[],
  body,
});
const post = (
  changes: unknown,
  headers: HeadersInit = { "x-njpbs-cms-edge": "fixture-edge" },
  binding = true,
  rows = "stories",
) =>
  createCmsApiHandler().fetch(
    new Request(`https://api.example.org/_internal/spotlight-${rows}`, {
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
      { id: "c", row: { ...row("c", "C"), title: null } },
    ]),
  ).rejects.toThrow();
  for (const date of [null, "", "2020-02-30", "2020-13-01", "2020-1-2", "January 2, 2020", "2020-01-02T05:00:00Z"]) {
    const refused = await post([
      { id: "b", row: null },
      { id: "c", row: { ...row("c", "C"), date } },
    ]);
    expect([refused.status, await refused.json()]).toEqual([
      422,
      { error: `The story c has no real date: ${JSON.stringify(date)}` },
    ]);
  }
  expect(await find("reed")).toEqual(["b"]);
});

it("refuses a request without the server credential, and has no such address without the binding", async () => {
  expect((await post([], {})).status).toBe(403);
  expect((await post([], { "x-njpbs-cms-edge": "fixture-edge", origin: "https://admin.njpbs.org" })).status).toBe(403);
  expect((await post([], undefined, false)).status).toBe(410);
});

const reader = (changes = {}) =>
  new PublicContentEntrypoint(createExecutionContext(), {
    ...workerEnv,
    SPOTLIGHT_STORIES,
    CMS_DEPLOYMENT_ENVIRONMENT: "development",
    FIREBASE_PROJECT_ID: "njpbs-site-dev",
    FUNCTIONS_ORIGIN: "https://us-central1-njpbs-site-dev.cloudfunctions.net",
    ADMIN_ORIGIN: "https://dev-admin.example.org",
    ...changes,
  } as unknown as CmsApiEnv);
const all: SpotlightSearch = { query: "", topic: "", year: "", sort: "newest", page: 1 };

it("finds stories by words, topic and year, best match or newest first", async () => {
  const story = (id: string, title: string, year: number, body: string, categories: string[]) => ({
    id,
    row: { ...row(id, title, body), date: `${year}-03-04`, publishedAt: `${year}-03-04T05:00:00Z`, categories },
  });
  await post([
    { id: "a", row: null },
    { id: "b", row: null },
    story("old", "School funding", 2012, "", ["Education"]),
    story("new", "The budget", 2024, "The funding of each school. A charter school’s lease.", ["Budget"]),
    ...Array.from({ length: 20 }, (_, n) => story(`more-${n}`, `Weather ${n}`, 2015, "", ["Weather"])),
  ]);
  const search = async (wanted: Partial<SpotlightSearch>) => {
    const found = await reader().searchSpotlight({ ...all, ...wanted }, "192.0.2.1");
    if (!found || !("stories" in found)) throw new Error("No answer");
    return found;
  };
  const slugs = async (wanted: Parameters<typeof search>[0]) => (await search(wanted)).stories.map(({ slug }) => slug);
  expect(await slugs({ query: "school funding", sort: "best" })).toEqual(["old", "new"]);
  expect(await slugs({ query: "school funding" })).toEqual(["new", "old"]);
  expect(await slugs({ query: "“school funding”" })).toEqual(["old"]);
  expect(await slugs({ query: "school’s lease" })).toEqual(["new"]);
  expect(await slugs({ query: 'title: "NEAR( OR *' })).toEqual([]);
  expect(await slugs({ query: "?!" })).toEqual([]);
  expect(await slugs({ topic: "Education", year: "2012" })).toEqual(["old"]);
  expect(await slugs({ query: "school", year: "2024" })).toEqual(["new"]);
  const second = await search({ page: 2 });
  expect([second.total, second.pages, second.stories.length]).toEqual([22, 2, 2]);
  expect([second.topics, second.years]).toEqual([
    ["Budget", "Education", "Weather"],
    ["2024", "2015", "2012"],
  ]);
});

it("gives the ten newest stories without videos to the feed, sections before tags", async () => {
  const story = (n: number, changes = {}) => {
    const id = `feed-${n}`;
    return { id, row: { ...row(id, id), publishedAt: `2030-01-${n}T05:00:00Z`, ...changes } };
  };
  const image = { url: "https://media.example.org/a.jpg", mimeType: "image/jpeg", width: 900, height: 600 };
  await post([
    ...Array.from({ length: 11 }, (_, n) => story(n + 10)),
    story(21, { video: true }),
    story(22, { image, categories: ["Water", "Budget"], tags: ["Bridges", "Water"] }),
  ]);
  const feed = await reader().getSpotlightFeed("192.0.2.5");
  if (!Array.isArray(feed)) throw new Error("No answer");
  expect(feed.map(({ slug }) => slug)).toEqual([22, 20, 19, 18, 17, 16, 15, 14, 13, 12].map((n) => `feed-${n}`));
  expect(feed[0]).toMatchObject({ guid: "urn:feed-22", image, topics: ["Budget", "Water", "Bridges"] });
  expect(feed[1].image).toBeNull();
  expect(await reader({ SPOTLIGHT_STORIES: undefined }).getSpotlightFeed("192.0.2.5")).toBeNull();
});

it("gives the sitemap each year with its last change, and the stories of one year", async () => {
  const story = (id: string, date: string, modifiedAt: string) => ({
    id,
    row: { ...row(id, id), date, publishedAt: `${date}T05:00:00Z`, modifiedAt },
  });
  await post([
    story("map-1", "2031-01-01", "2031-03-01T00:00:00Z"),
    story("map-2", "2031-02-01", "2031-02-01T00:00:00Z"),
    story("map-3", "2032-01-01", "2032-01-01T00:00:00Z"),
  ]);
  const years = await reader().getSpotlightSitemapYears("192.0.2.6");
  expect(years).toEqual(expect.arrayContaining([{ year: "2031", modifiedAt: "2031-03-01T00:00:00Z" }]));
  expect(await reader().getSpotlightSitemapStories("2031", "192.0.2.6")).toEqual([
    { slug: "map-2", modifiedAt: "2031-02-01T00:00:00Z" },
    { slug: "map-1", modifiedAt: "2031-03-01T00:00:00Z" },
  ]);
  expect(await reader({ SPOTLIGHT_STORIES: undefined }).getSpotlightSitemapYears("192.0.2.6")).toBeNull();
});

it("finds the topic page for a tag of the old site", async () => {
  const names = ["N.J.", "Law & Order", "Chat Box", "Chatbox", "Title 9", "A & C", "AC"];
  await post(
    [...names, "Chatbox", "AC"].map((topic, n) => ({
      id: `tag-${n}`,
      row: { ...row(`tag-${n}`, `Tag ${n}`), tags: [topic] },
    })),
  );
  const of = (tag: string) => reader().getSpotlightTopicOfOldTag(tag);
  const tags = ["nj", "n-j", "n-j-2", "law-order", "chat-box", "chat-b-o-x", "title-9", "a-c", "never-there"];
  expect(await Promise.all(tags.map(of))).toEqual([
    "nj",
    "nj",
    "nj",
    "law-and-order",
    "chat-box",
    "chatbox",
    "title-9",
    "a-and-c",
    null,
  ]);
  expect(await reader({ SPOTLIGHT_STORIES: undefined }).getSpotlightTopicOfOldTag("nj")).toBeNull();
});

it("lists the stories of a topic, and the topics with at least ten stories", async () => {
  const story = (n: number, categories: string[], tags: string[] = []) => {
    const id = `topic-${n}`;
    return { id, row: { ...row(id, id), publishedAt: `2033-01-${n}T05:00:00Z`, categories, tags } };
  };
  await post([
    ...Array.from({ length: 9 }, (_, n) => story(n + 10, ["Arts & Sound"], ["arts and sound", "Drums"])),
    story(19, [], ["arts and sound"]),
  ]);
  // A new fill corrects an address that an earlier rule gave.
  const stories = SPOTLIGHT_STORIES.getByName("published");
  await runInDurableObject(stories, (_, { storage }) => {
    storage.sql.exec("UPDATE topic_name SET slug = 'old-address' WHERE topic = 'Drums'");
  });
  await post([story(10, ["Arts & Sound"], ["arts and sound", "Drums"])]);
  expect(await reader().getSpotlightTopic("old-address", 1, "192.0.2.7")).toMatchObject({ total: 0 });
  const topic = (slug: string, page = 1) => reader().getSpotlightTopic(slug, page, "192.0.2.7");
  expect(await topic("arts-and-sound")).toMatchObject({ name: "Arts & Sound", total: 10, pages: 1, listed: true });
  const drums = await topic("drums");
  expect(drums).toMatchObject({ name: "Drums", total: 9, listed: false });
  expect((drums as { stories: { slug: string }[] }).stories[0].slug).toBe("topic-18");
  expect(await topic("drums", 2)).toMatchObject({ total: 9, stories: [] });
  // The feed has the ten newest stories of the topic and no videos.
  await post([
    { id: "topic-20", row: { ...story(20, ["Arts & Sound"]).row, video: true } },
    story(21, ["Another topic"]),
    { id: "topic-22", row: { ...story(22, ["Only videos"]).row, video: true } },
  ]);
  const feed = (slug: string) => reader().getSpotlightTopicFeed(slug, "192.0.2.7");
  const sound = await feed("arts-and-sound");
  if (!sound || !("name" in sound)) throw new Error("No answer");
  expect(sound.name).toBe("Arts & Sound");
  expect(sound.stories.map(({ slug }) => slug)).toEqual(Array.from({ length: 10 }, (_, n) => `topic-${19 - n}`));
  expect(await feed("only-videos")).toEqual({ name: "Only videos", stories: [] });
  expect(await feed("never-there")).toEqual({ name: "", stories: [] });
  expect(await reader({ SPOTLIGHT_STORIES: undefined }).getSpotlightTopicFeed("drums", "192.0.2.7")).toBeNull();
  await post([20, 21, 22].map((n) => ({ id: `topic-${n}`, row: null })));
  const slugs = await reader().getSpotlightTopicSlugs("192.0.2.7");
  expect(slugs).toContain("arts-and-sound");
  expect(slugs).not.toContain("drums");
  const section = { slug: "arts-and-sound", name: "Arts & Sound", total: 10 };
  expect(await reader().getSpotlightTopicSections("192.0.2.7")).toContainEqual(section);
  await post(Array.from({ length: 9 }, (_, n) => ({ id: `topic-${n + 10}`, row: null })));
  expect(await topic("drums")).toMatchObject({ total: 0, stories: [] });
  expect(await reader({ SPOTLIGHT_STORIES: undefined }).getSpotlightTopic("drums", 1, "192.0.2.7")).toBeNull();
});

it("opens the section with the newest articles, and lists every other story on its pages", async () => {
  const image = {
    url: "https://media.example.org/a.jpg",
    mimeType: "image/jpeg",
    width: 900,
    height: 600,
    thumbnails: [{ url: "https://media.example.org/a-480.webp", width: 480, height: 320 }],
  };
  const story = (n: number, changes = {}) => {
    const id = `news-${n}`;
    return { id, row: { ...row(id, id), publishedAt: `2040-01-${n}T05:00:00Z`, ...changes } };
  };
  await post([
    ...Array.from({ length: 14 }, (_, n) => story(n + 10)),
    story(24, { image, categories: ["En Español"] }),
    story(25, { video: true }),
  ]);
  const news = async (page: number) => {
    const found = await reader().getSpotlightNews(page, "192.0.2.9");
    if (!found || !("lead" in found)) throw new Error("No answer");
    return found;
  };
  const first = await news(1);
  expect(first.lead.map(({ slug }) => slug)).toEqual(["news-24", "news-23", "news-22", "news-21"]);
  expect([first.lead[0].image, first.lead[1].image]).toEqual([image, null]);
  expect(first.lead.map(({ spanish }) => spanish)).toEqual([true, false, false, false]);
  expect(first.stories.slice(0, 2)).toMatchObject([
    { slug: "news-25", video: true, spanish: false },
    { slug: "news-20", video: false, spanish: false },
  ]);
  const pages = [first, ...(await Promise.all(Array.from({ length: first.pages - 1 }, (_, n) => news(n + 2))))];
  expect(pages.slice(1).every(({ lead }) => !lead.length)).toBe(true);
  const slugs = [...first.lead, ...pages.flatMap(({ stories }) => stories)].map(({ slug }) => slug);
  expect([slugs.length, new Set(slugs).size]).toEqual([first.total, first.total]);
  expect(await news(first.pages + 1)).toMatchObject({ lead: [], stories: [] });
  expect(await reader({ SPOTLIGHT_STORIES: undefined }).getSpotlightNews(1, "192.0.2.9")).toBeNull();
  await post(Array.from({ length: 16 }, (_, n) => ({ id: `news-${n + 10}`, row: null })));
});

const DEVELOPMENT = {
  CMS_DEPLOYMENT_ENVIRONMENT: "development",
  FIREBASE_PROJECT_ID: "njpbs-site-dev",
  FUNCTIONS_ORIGIN: "https://us-central1-njpbs-site-dev.cloudfunctions.net",
  ADMIN_ORIGIN: "https://dev-admin.example.org",
  ALLOW_LOCAL_ORIGINS: "false",
};
it("gives the Data Hub stories by topic or ID, and topics by name", async () => {
  const id = (n: number) => `wp-njspotlight-news-${n}`;
  await post([
    { id: id(901), row: { ...row(id(901), "First"), publishedAt: "2041-01-01T05:00:00Z", tags: ["Minimum-Wage Law"] } },
    {
      id: id(902),
      row: { ...row(id(902), "Second"), publishedAt: "2041-01-02T05:00:00Z", categories: ["Tide pools"] },
    },
    { id: id(903), row: { ...row(id(903), "Third"), publishedAt: "2041-01-03T05:00:00Z", tags: ["Tide pools"] } },
  ]);
  const get = async (path: string, changes = {}) =>
    createCmsApiHandler().fetch(
      new Request(`https://api.example.org/spotlight/${path}`, { headers: { "cf-connecting-ip": "192.0.2.30" } }),
      { ...workerEnv, SPOTLIGHT_STORIES, ...DEVELOPMENT, ...changes } as unknown as CmsApiEnv,
    );
  const topics = "stories?topic=Minimum%20wage%20law&topic=Tide%20pools";
  const found = async (path: string) =>
    ((await (await get(path)).json()) as { slug: string }[]).map(({ slug }) => slug);
  expect(await found(topics)).toEqual([id(903), id(902), id(901)]);
  expect(await found(`${topics}&hidden=903`)).toEqual([id(902), id(901)]);
  expect(await found("stories?pin=901&pin=999999")).toEqual([id(901)]);
  // A pin of a story from Boardwalk stays when staff change the address.
  const written = { ...row("written", "Written here"), publishedAt: "2041-01-04T05:00:00Z", tags: ["Tide pools"] };
  await post([{ id: "written", row: written }]);
  const [{ number }] = (await (await get(topics)).json()) as { number: number }[];
  await post([{ id: "written", row: { ...written, slug: "new-address" } }]);
  expect(await found(`stories?pin=${number}`)).toEqual(["new-address"]);
  expect(await found(`${topics}&hidden=${number}`)).toEqual([id(903), id(902), id(901)]);
  await post([{ id: "written", row: null }]);
  expect(await (await get(topics)).json()).toMatchObject([
    { number: 903, labels: ["Tide pools"], slug: id(903) },
    {},
    { labels: ["Minimum wage law"] },
  ]);
  expect(await (await get("topics?search=tide")).json()).toEqual([
    { number: expect.any(Number), slug: "tide-pools", name: "Tide pools" },
  ]);
  expect(await (await get("topics?search=%3F")).json()).toEqual([]);
  expect((await (await get("newest")).json()) as object[]).toHaveLength(10);
  expect((await get("other")).status).toBe(404);
  expect(
    (await get("newest", { CMS_DEPLOYMENT_ENVIRONMENT: "production", FIREBASE_PROJECT_ID: "njpbs-site" })).status,
  ).toBe(410);
  await post([901, 902, 903].map((n) => ({ id: id(n), row: null })));
});

it("finds a story by each address of the old site", async () => {
  const at = (path: string) => reader().getSpotlightStoryAtOldPath(path);
  const oldPaths = ["/2012/06/12-0614-0121/", "/stories/12/0614/0121/", "/video/caf%c3%a9", "/", "/about/"];
  await post([{ id: "moved", row: { ...row("moved", "Moved"), oldPaths } }]);
  const paths = ["/2012/06/12-0614-0121/", "/stories/12/0614/0121/", "/video/caf%C3%A9/", "/", "/about/"];
  expect(await Promise.all(paths.map(at))).toEqual(["moved", "moved", "moved", null, null]);
  await post([{ id: "both", row: { ...row("both", "Both"), oldPaths: ["/stories/12/0614/0122/", "/2012/06/both/"] } }]);
  const old = (slug: string) => reader().getSpotlightOldPath(slug);
  expect(await Promise.all(["both", "none"].map(old))).toEqual(["/2012/06/both/", null]);
  await post([{ id: "both", row: null }]);
  // The address follows the story to a new slug, and ends with it.
  await post([{ id: "moved", row: { ...row("moved", "Moved"), slug: "new-slug", oldPaths: oldPaths.slice(0, 1) } }]);
  expect(await Promise.all(paths.slice(0, 2).map(at))).toEqual(["new-slug", null]);
  await post([{ id: "moved", row: null }]);
  expect(await at(paths[0])).toBeNull();
  expect(await reader({ SPOTLIGHT_STORIES: undefined }).getSpotlightStoryAtOldPath(paths[0])).toBeNull();
});

it("lists one of two equal stories, and names its address for the other one", async () => {
  const story = (id: string, hour: number, title: string, changes = {}) => ({
    id,
    row: { ...row(id, title), date: "2034-01-02", publishedAt: `2034-01-02T0${hour}:00:00Z`, ...changes },
  });
  await post([
    story("wp-1000", 6, "double – Story ", { categories: ["Only the second"] }),
    story("wp-999", 7, "Double Story"),
    story("post", 5, "Copied ", { date: "2034-01-03" }),
    story("later-post", 5, "Copied", { date: "2034-01-04" }),
    story("later-post-again", 5, "Copied", { date: "2034-01-04" }),
    story("wp-copied", 9, "Copied"),
    story("wp-other-day", 6, "Double Story", { date: "2034-01-03" }),
    ...Array.from({ length: 6 }, (_, n) => story(`wp-single-${n}`, 1, `Single ${n}`)),
  ]);
  const listed = ["later-post", "wp-999", "wp-copied", "wp-other-day"];
  const slugs = (found: unknown) =>
    (found as { slug: string }[]).map(({ slug }) => slug).filter((slug) => !slug.startsWith("wp-single"));
  const stories = (found: unknown) => slugs((found as { stories: { slug: string }[] }).stories).sort();
  const address = "192.0.2.8";
  expect(stories(await reader().searchSpotlight({ ...all, query: "double" }, address))).toEqual([
    "wp-999",
    "wp-other-day",
  ]);
  expect(stories(await reader().searchSpotlight({ ...all, year: "2034" }, address))).toEqual(listed);
  expect(stories(await reader().getSpotlightTopic("water", 1, address))).toEqual(expect.arrayContaining(listed));
  expect(stories(await reader().getSpotlightTopic("water", 1, address))).not.toContain("wp-1000");
  expect(slugs(await reader().getSpotlightFeed(address))).not.toContain("wp-1000");
  expect(slugs(await reader().getSpotlightSitemapStories("2034", address)).sort()).toEqual(listed);
  expect(await reader().searchSpotlight(all, address)).toMatchObject({
    topics: expect.not.arrayContaining(["Only the second"]),
  });
  const main = (slug: string) => reader().getSpotlightMainStory(slug);
  expect(
    await Promise.all(["wp-1000", "post", "later-post-again", "wp-999", "wp-other-day", "none"].map(main)),
  ).toEqual(["wp-999", "wp-copied", "later-post", null, null, null]);
  // One story with a wrong date, saved before the check, stays in the lists and does not stop them.
  const setDate = (date: string) =>
    runInDurableObject(SPOTLIGHT_STORIES.getByName("published"), (_: SpotlightStories, { storage }) => {
      storage.sql.exec("UPDATE story SET date = ? WHERE id = 'post'", date);
    });
  await setDate("");
  await post([{ id: "none", row: null }]);
  expect(await Promise.all(["post", "wp-1000"].map(main))).toEqual([null, "wp-999"]);
  expect(stories(await reader().searchSpotlight({ ...all, query: "copied" }, address))).toContain("post");
  await setDate("2034-01-03");
  // Without the first one, the lists show the other.
  await post([{ id: "wp-999", row: null }]);
  expect(await main("wp-1000")).toBeNull();
  expect(slugs(await reader().getSpotlightSitemapStories("2034", address))).toContain("wp-1000");
  expect(await reader({ SPOTLIGHT_STORIES: undefined }).getSpotlightMainStory("post")).toBeNull();
});

it("limits the searches of one connection, and has no answer outside development", async () => {
  const replies = await Promise.all(Array.from({ length: 70 }, () => reader().searchSpotlight(all, "192.0.2.2")));
  expect(replies.filter((reply) => reply && "retryAfterSeconds" in reply).length).toBeGreaterThan(5);
  expect(await reader({ SPOTLIGHT_STORIES: undefined }).searchSpotlight(all, "192.0.2.3")).toBeNull();
  const production = {
    CMS_DEPLOYMENT_ENVIRONMENT: "production",
    FIREBASE_PROJECT_ID: "njpbs-site",
    FUNCTIONS_ORIGIN: "https://us-central1-njpbs-site.cloudfunctions.net",
    ADMIN_ORIGIN: "https://admin.njpbs.org",
  };
  expect(await reader(production).searchSpotlight(all, "192.0.2.4")).toBeNull();
});

it("knows where the files and the short addresses of the old site are now", async () => {
  const save = async (body: unknown, headers?: HeadersInit) => {
    const response = await post(body, headers, true, "files");
    return response.ok ? ((await response.json()) as { total: number }).total : response.status;
  };
  const file = (name: string) => ({ key: `2020/05/${name}`, url: `https://media.example.org/${name}` });
  expect(await save({ run: "1", files: [file("old.pdf")], last: true })).toBe(1);
  expect(await save({ run: "2", files: [file("rail.jpg")], last: false })).toBe(2);
  const legacy = { key: "/assets/12/0614/0121", url: "https://media.example.org/legacy.jpg" };
  expect(await save({ run: "2", files: [file("bus-scaled.jpg"), legacy], last: true })).toBe(3);
  expect(await save({ run: "3", files: [], last: true }, {})).toBe(403);
  const at = (path: string) => reader().getSpotlightFileAtOldPath(path);
  const uploads = "/wp-content/uploads/sites/123/2020/05";
  const paths = [
    `${uploads}/rail-300x200.jpg`,
    `${uploads}/bus.jpg`,
    "/assets/12/0614/0121/",
    `${uploads}/old.pdf`,
    "/2020/05/rail.jpg",
  ];
  expect(await Promise.all(paths.map(at))).toEqual([
    "https://media.example.org/rail.jpg",
    "https://media.example.org/bus-scaled.jpg",
    "https://media.example.org/legacy.jpg",
    null,
    null,
  ]);
  await post([{ id: "wp-njspotlight-news-62", row: { ...row("wp-njspotlight-news-62", "Short"), slug: "short" } }]);
  const short = (number: number) => reader().getSpotlightStoryWithOldNumber(number);
  expect(await Promise.all([62, 63].map(short))).toEqual(["short", null]);
  await post([{ id: "wp-njspotlight-news-62", row: null }]);
});

it("replaces the episodes of one show, and lists them with their stories", async () => {
  const send = (body: unknown, headers: HeadersInit = { "x-njpbs-cms-edge": "fixture-edge" }) =>
    createCmsApiHandler().fetch(
      new Request("https://api.example.org/_internal/spotlight-podcasts", {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      }),
      { ...workerEnv, CMS_EDGE_ORIGIN_SECRET: "fixture-edge", SPOTLIGHT_STORIES } as unknown as CmsApiEnv,
    );
  const episode = (n: number) => ({
    id: `e${n}`,
    feedItem: n > 1 ? { guid: `old-${n}`, bytes: 430 } : null,
    title: `Episode ${n}`,
    date: "2025-05-02",
    publishedAt: `2025-05-02T04:${String(n).padStart(2, "0")}:00.000Z`,
    seconds: 1790,
    audio: `https://audio.example.org/${n}.mp3`,
    notes: "",
    storyPath: n === 22 ? "/podcast/rail/" : null,
  });
  await post([{ id: "rail", row: { ...row("rail", "Rail"), oldPaths: ["/podcast/rail/"] } }]);
  const episodes = Array.from({ length: 22 }, (_, index) => episode(index + 1));
  expect((await send({ show: "hey-nj", episodes }, {})).status).toBe(403);
  expect(await (await send({ show: "hey-nj", episodes: [episode(30), ...episodes] })).json()).toEqual({ total: 23 });
  expect(await (await send({ show: "hey-nj", episodes })).json()).toEqual({ total: 22 });
  // None of these may remove the saved episodes.
  for (const body of [
    { show: "hey-nj", episodes: [] },
    { show: "other", episodes },
    { show: "hey-nj", episodes: [{ ...episode(1), date: "2025-02-30" }] },
  ])
    expect((await send(body)).status).toBe(422);
  const stories = SPOTLIGHT_STORIES.getByName("published");
  expect(await stories.podcastTotals()).toEqual([{ show: "hey-nj", total: 22 }]);
  const first = await stories.podcast("hey-nj", 1);
  expect(first).toMatchObject({ total: 22, page: 1, pages: 2 });
  expect(first.episodes.map(({ id, story }) => [id, story]).slice(0, 2)).toEqual([
    ["e22", "rail"],
    ["e21", null],
  ]);
  expect((await stories.podcast("hey-nj", 2)).episodes.map(({ id }) => id)).toEqual(["e2", "e1"]);
  const feed = await stories.podcastFeed("hey-nj");
  expect([feed.length, feed[0].guid, feed.at(-1)?.guid]).toEqual([21, "old-22", "old-2"]);
});
