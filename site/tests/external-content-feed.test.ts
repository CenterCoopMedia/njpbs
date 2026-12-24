import { describe, expect, it } from "vitest";
import type { CmsPostBuildData } from "../src/lib/cms-posts-loader";
import type { CmsProgramBuildData } from "../src/lib/cms-programs-loader";
import { projectCmsPost } from "../src/lib/cms-posts-projection";
import publishedPost from "./fixtures/shadow-posts/post.json";
import { createExternalRssCatalog } from "../src/lib/external-rss-catalog";
import { createRssIndex, renderJsonFeed, renderRssChannel } from "../../packages/content-core/src/rss-feed-packet";
import {
  EXTERNAL_CONTENT_PAGE_SIZE,
  EXTERNAL_NEWS_FEED_ITEM_LIMIT,
  createExternalContentManifest,
  createExternalContentStaticFeed,
  renderExternalContentRss,
} from "../src/lib/external-content-feed";

const post: CmsPostBuildData = {
  postId: "post-1",
  slug: "safe-story",
  previousSlugs: [],
  locale: "en",
  path: "/posts/safe-story/",
  title: "Safe & useful <story>",
  summary: "A public summary.",
  excerpt: "",
  categories: ["Station news"],
  tags: ["News & public affairs"],
  credits: [{ name: "Pat Reporter", slug: "pat-reporter", authorId: "au_pat" }],
  authorIds: ["au_pat"],
  displayDate: "2026-09-01",
  sortInstant: Date.parse("2026-09-01T14:00:00.000Z"),
  updateShown: true,
  updatedAt: "2026-09-01T15:00:00.000Z",
  updatedDate: "2026-09-01",
  heroImage: {
    assetId: "image-1",
    url: "https://media.njpbs.org/cms-media/image-1/photo.webp",
    mimeType: "image/webp",
    width: 1200,
    height: 675,
  },
  heroImageAlt: "A reporter at work",
  heroImageDecorative: false,
  blocks: [
    {
      id: "block-1",
      type: "prose",
      order: 0,
      visible: true,
      data: {
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "Body <script>alert(1)</script>" }],
            },
          ],
        },
      },
    },
  ],
  assets: {},
  noindex: false,
  sourceVersion: 4,
  firstPublishedAt: "2026-09-01T14:00:00.000Z",
  publishedAt: "2026-09-01T14:00:00.000Z",
};

const program: CmsProgramBuildData = {
  programId: "program-1",
  slug: "garden-state-weekly",
  previousSlugs: [],
  locale: "en",
  path: "/programs/garden-state-weekly/",
  title: "Garden State Weekly",
  genre: "Public affairs",
  description: {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: "A weekly New Jersey program." }],
      },
    ],
  },
  memberOnly: false,
  keyArt: null,
  keyArtAlt: "",
  keyArtDecorative: false,
  watchUrl: null,
  assets: {},
  sourceVersion: 2,
  publishedAt: "2026-08-31T14:00:00.000Z",
};

const publicAuthors = [{ authorId: "au_pat", displayName: "Pat Reporter Current", slug: "pat-reporter-current" }];

describe("external released-content feeds", () => {
  it("exports a post containing only a resolved record card", () => {
    const cardPost: CmsPostBuildData = {
      ...post,
      heroImage: null,
      blocks: [
        {
          id: "card-1",
          type: "record_card",
          order: 0,
          visible: true,
          data: { recordKind: "program", recordId: "program-1" },
        },
      ],
    };
    const manifest = createExternalContentManifest({
      site: "https://njpbs.org/",
      posts: [cardPost],
      programs: [],
      authors: [],
      recordCards: [{ kind: "program", id: "program-1", title: "Garden & State", href: "/programs/garden-state/" }],
    });
    expect(manifest.items[0]?.contentHtml).toBe(
      '<p><a href="https://njpbs.org/programs/garden-state/">Garden &amp; State</a></p>',
    );
    expect(renderExternalContentRss(manifest)).toContain("Garden &amp; State");
  });

  it("projects only explicit public fields in deterministic release order", () => {
    const privateFields = {
      ...post,
      publishedBy: "private-staff-uid",
      email: "private@example.org",
      status: "draft",
      workflow: { assignedTo: "private-staff-uid" },
    } as CmsPostBuildData;
    const manifest = createExternalContentManifest({
      site: "https://njpbs.org/",
      posts: [privateFields],
      programs: [program],
      authors: publicAuthors,
    });

    expect(manifest.items.map((item) => item.id)).toEqual([
      "urn:njpbs:content:post:post-1",
      "urn:njpbs:content:program:program-1",
    ]);
    expect(manifest.items[0]).toMatchObject({
      sourceVersion: 4,
      url: "https://njpbs.org/posts/safe-story/",
      publishedAt: "2026-09-01T14:00:00.000Z",
      modifiedAt: "2026-09-01T14:00:00.000Z",
      categories: ["Station news"],
      tags: ["News & public affairs"],
      authors: [
        {
          name: "Pat Reporter Current",
          url: "https://njpbs.org/authors/pat-reporter-current/",
        },
      ],
    });
    expect(manifest.items[0]?.contentHtml).toContain("Body &lt;script&gt;alert(1)&lt;/script&gt;");
    expect(JSON.stringify(manifest)).not.toContain("private-staff-uid");
    expect(JSON.stringify(manifest)).not.toContain("private@example.org");
    expect(JSON.stringify(manifest)).not.toContain('"workflow"');
  });

  it("keeps first publication separate from the current revision", () => {
    const republishedAt = "2026-09-02T16:00:00.000Z";
    const manifest = createExternalContentManifest({
      site: "https://njpbs.org/",
      posts: [{ ...post, publishedAt: republishedAt }],
      programs: [],
      authors: publicAuthors,
    });
    expect(manifest.items[0]).toMatchObject({
      publishedAt: post.firstPublishedAt,
      modifiedAt: republishedAt,
    });

    const legacyManifest = createExternalContentManifest({
      site: "https://njpbs.org/",
      posts: [{ ...post, firstPublishedAt: null, publishedAt: republishedAt }],
      programs: [],
      authors: publicAuthors,
    });
    expect(legacyManifest.items[0]).toMatchObject({
      publishedAt: republishedAt,
      modifiedAt: republishedAt,
    });
  });

  it("emits bounded linked JSON pages and a bounded recent RSS feed", () => {
    const posts = Array.from({ length: EXTERNAL_NEWS_FEED_ITEM_LIMIT + 1 }, (_, index) => ({
      ...post,
      postId: `post-${index + 1}`,
      slug: `story-${index + 1}`,
      path: `/posts/story-${index + 1}/`,
      firstPublishedAt: new Date(Date.parse("2026-09-01T14:00:00.000Z") - index * 60_000).toISOString(),
    }));
    const manifest = createExternalContentManifest({
      site: "https://njpbs.org/",
      posts,
      programs: [],
      authors: publicAuthors,
    });
    const feed = createExternalContentStaticFeed(manifest);

    expect(feed.index).toMatchObject({
      feedUrl: "https://njpbs.org/api/v1/content.json",
      pageSize: EXTERNAL_CONTENT_PAGE_SIZE,
      totalItems: EXTERNAL_NEWS_FEED_ITEM_LIMIT + 1,
      pages: [
        {
          page: 1,
          url: "https://njpbs.org/api/v1/content/1.json",
          itemCount: EXTERNAL_CONTENT_PAGE_SIZE,
        },
        {
          page: 2,
          url: "https://njpbs.org/api/v1/content/2.json",
          itemCount: EXTERNAL_CONTENT_PAGE_SIZE,
        },
        {
          page: 3,
          url: "https://njpbs.org/api/v1/content/3.json",
          itemCount: EXTERNAL_NEWS_FEED_ITEM_LIMIT + 1 - 2 * EXTERNAL_CONTENT_PAGE_SIZE,
        },
      ],
    });
    expect(feed.pages[0]).toMatchObject({
      previousUrl: null,
      nextUrl: "https://njpbs.org/api/v1/content/2.json",
    });
    expect(feed.pages[1]).toMatchObject({
      previousUrl: "https://njpbs.org/api/v1/content/1.json",
      nextUrl: "https://njpbs.org/api/v1/content/3.json",
    });
    expect(feed.pages[2]).toMatchObject({
      previousUrl: "https://njpbs.org/api/v1/content/2.json",
      nextUrl: null,
    });

    const rss = renderExternalContentRss(manifest);
    expect(rss.match(/<item>/g)).toHaveLength(EXTERNAL_NEWS_FEED_ITEM_LIMIT);
    expect(rss).not.toContain(`urn:njpbs:content:post:post-${posts.length}`);
  });

  it("keeps noindex posts out of both external formats", () => {
    const manifest = createExternalContentManifest({
      site: new URL("https://njpbs.org/"),
      posts: [{ ...post, noindex: true }],
      programs: [program],
      authors: publicAuthors,
    });
    expect(manifest.items.map((item) => item.type)).toEqual(["program"]);
    expect(renderExternalContentRss(manifest)).not.toContain("safe-story");
  });

  it("makes relative content links portable for external consumers", () => {
    const linkedPost = {
      ...post,
      blocks: [
        {
          id: "block-1",
          type: "prose",
          order: 0,
          visible: true,
          data: {
            content: {
              type: "doc",
              content: [
                {
                  type: "paragraph",
                  content: [
                    {
                      type: "text",
                      text: "Related story",
                      marks: [
                        {
                          type: "link",
                          attrs: { href: "../related/?a=1$&b=2" },
                        },
                      ],
                    },
                    { type: "text", text: " " },
                    {
                      type: "text",
                      text: "External",
                      marks: [
                        {
                          type: "link",
                          attrs: { href: "https://example.org/story?a=1&b=2" },
                        },
                      ],
                    },
                    { type: "text", text: " " },
                    {
                      type: "text",
                      text: "Email",
                      marks: [
                        {
                          type: "link",
                          attrs: { href: "mailto:user-a367188106@example.org" },
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          },
        },
      ],
    } as CmsPostBuildData;
    const manifest = createExternalContentManifest({
      site: "https://njpbs.org/",
      posts: [linkedPost],
      programs: [],
      authors: publicAuthors,
    });
    const rss = renderExternalContentRss(manifest);

    expect(manifest.items[0]?.contentHtml).toContain('href="https://njpbs.org/posts/related/?a=1$&amp;b=2"');
    expect(manifest.items[0]?.contentHtml).toContain('href="https://example.org/story?a=1&amp;b=2"');
    expect(manifest.items[0]?.contentHtml).toContain('href="mailto:user-a367188106@example.org"');
    expect(rss).toContain('href="https://njpbs.org/posts/related/?a=1$&amp;b=2"');
    expect(rss).toContain('href="https://example.org/story?a=1&amp;b=2"');
    expect(rss).toContain('href="mailto:user-a367188106@example.org"');
  });

  it("renders escaped RSS with stable ids and HTML", () => {
    const manifest = createExternalContentManifest({
      site: "https://njpbs.org/",
      posts: [post],
      programs: [],
      authors: publicAuthors,
    });
    const rss = renderExternalContentRss(manifest);

    expect(rss).toContain("<title>Safe &amp; useful &lt;story&gt;</title>");
    expect(rss).toContain('<guid isPermaLink="false">urn:njpbs:content:post:post-1</guid>');
    expect(rss).toContain("<category>Station news</category><category>News &amp; public affairs</category>");
    expect(rss).toContain("<p>Body &lt;script&gt;alert(1)&lt;/script&gt;</p>]]>");
  });

  it("states the run time of a published library video, in the lead or in the story (#1197)", () => {
    const file = `https://media.njpbs.org/cms-media/video/clip-1/${"a".repeat(64)}`;
    const data = (durationSeconds?: number) => ({
      sourceId: "video-library" as const,
      assetId: "clip-1",
      title: "Clip",
      public: {
        url: `${file}.mp4`,
        posterUrl: `${file}.jpg`,
        width: 1920,
        height: 1080,
        mimeType: "video/mp4" as const,
        ...(durationSeconds ? { durationSeconds } : {}),
      },
    });
    const rss = (change: Partial<CmsPostBuildData>) =>
      renderExternalContentRss(
        createExternalContentManifest({
          site: "https://njpbs.org/",
          posts: [{ ...post, blocks: [], ...change }],
          programs: [],
          authors: [],
        }),
      );
    const block = (durationSeconds?: number): CmsPostBuildData["blocks"][number] => ({
      id: "clip",
      type: "video",
      order: 0,
      visible: true,
      data: data(durationSeconds),
    });
    const media = `<media:content url="${file}.mp4" type="video/mp4" medium="video" width="1920" height="1080"`;
    expect(rss({ leadMedia: { kind: "library-video", data: data(95) } })).toContain(`${media} duration="95">`);
    expect(rss({ blocks: [block(95)] })).toContain(`${media} duration="95">`);
    expect(rss({ blocks: [block()] })).toContain(`${media}>`);
  });

  it("renders a golden RSS item from a published Post with a private working copy", () => {
    const projected = projectCmsPost(publishedPost.document, {
      now: new Date("2026-12-03T22:30:00Z"),
      assets: new Map(),
    });
    expect(projected).toBeTruthy();
    const manifest = createExternalContentManifest({
      site: "https://njpbs.org/",
      posts: [projected!],
      programs: [],
      authors: [],
    });
    const rss = renderExternalContentRss(manifest);
    expect(rss.match(/<item>.*?<\/item>/)?.[0]).toMatchInlineSnapshot(
      `"<item><title>A published fixture</title><link>https://njpbs.org/posts/shadow-fixture/</link><guid isPermaLink="false">urn:njpbs:content:post:shadow-fixture</guid><description>Published fixture summary.</description><content:encoded><![CDATA[<p>Published body with <a href="https://njpbs.org/about/">a link</a>.</p>]]></content:encoded><pubDate>Wed, 07 Oct 2026 12:00:00 GMT</pubDate></item>"`,
    );
    expect(rss).not.toContain("Private working title");
  });

  it("names a JPEG of the Post image, also as the thumbnail of its video (#1184)", () => {
    const file = `news-photos/asset-1/${"a".repeat(64)}`;
    const rss = (extension: string, width: number, height: number, blocks: CmsPostBuildData["blocks"] = []) =>
      renderExternalContentRss(
        createExternalContentManifest({
          site: "https://njpbs.org/",
          posts: [
            {
              ...post,
              heroImage: {
                assetId: "asset-1",
                url: `https://media.njpbs.org/cms-media/${file}.${extension}`,
                mimeType: extension === "webp" ? "image/webp" : "image/jpeg",
                width,
                height,
              },
              blocks,
            },
          ],
          programs: [],
          authors: [],
        }),
      );
    const jpeg = `https://njpbs.org/feeds/images/${file}.webp.jpg`;
    const embed: CmsPostBuildData["blocks"] = [
      {
        id: "video",
        type: "embed",
        order: 0,
        visible: true,
        data: { url: "https://www.youtube.com/watch?v=R1y3n7rpgSM", caption: "Evening newscast" },
      },
    ];
    const large = rss("webp", 6000, 4000, embed);
    expect(large).toContain(
      `<media:content url="${jpeg}" type="image/jpeg" medium="image" width="1200" height="800"><media:description type="plain">A reporter at work</media:description></media:content>`,
    );
    expect(large).toContain(`<media:thumbnail url="${jpeg}"/>`);
    expect(rss("jpg", 1000, 600)).toContain(
      `<media:content url="https://media.njpbs.org/cms-media/${file}.jpg" type="image/jpeg" medium="image" width="1000" height="600">`,
    );
  });

  it("uses the episode opening, keeps article captions and reader topics, and links the video", () => {
    const episode: CmsPostBuildData = {
      ...post,
      title: "  Evening newscast  ",
      summary: "NJ PBS News with Rob Nelson | Dec. 3, 2026",
      categories: ["programming"],
      tags: [" Programming ", "Local news", "local news", "format:multimedia"],
      heroImageCaption: "Inside the NJ PBS studio",
      blocks: [
        {
          id: "video",
          type: "embed",
          order: 0,
          visible: true,
          data: { url: "https://www.youtube.com/watch?v=R1y3n7rpgSM&t=4m18s", caption: "Evening newscast" },
        },
        {
          id: "summary",
          type: "prose",
          order: 1,
          visible: true,
          data: {
            content: {
              type: "doc",
              content: [
                { type: "paragraph", content: [{ type: "text", text: "A roundup of tonight's news." }] },
                { type: "paragraph", content: [{ type: "text", text: "The rest of the published story." }] },
              ],
            },
          },
        },
      ],
    };
    const rss = renderExternalContentRss(
      createExternalContentManifest({
        site: "https://njpbs.org/",
        posts: [episode],
        programs: [],
        authors: [],
      }),
    );
    expect(rss).toContain("<title>Evening newscast</title>");
    expect(rss).toContain("<description>A roundup of tonight&apos;s news.</description>");
    expect(rss).toContain("The rest of the published story.");
    expect(rss).toContain("Inside the NJ PBS studio</figcaption>");
    expect(rss.match(/<category>[^<]*<\/category>/g)).toEqual([
      "<category>programming</category>",
      "<category>Local news</category>",
    ]);
    expect(rss).toContain('<media:player url="https://www.youtube.com/watch?v=R1y3n7rpgSM&amp;t=258s"/>');
    expect(rss).toContain('<a href="https://www.youtube.com/watch?v=R1y3n7rpgSM&amp;t=258s">');
    expect(rss).toContain('<media:thumbnail url="https://media.njpbs.org/cms-media/image-1/photo.webp"/>');
    expect(rss).not.toContain("i.ytimg.com");
  });

  it("gives an older newscast Post the PBS episode of its date with its run time (#1197)", () => {
    const window = { start: null, end: null };
    const episode = (date: string, durationSeconds?: number) => ({
      slug: `episode-${durationSeconds ?? "none"}`,
      title: `NJ PBS News with Rob Nelson | ${date}`,
      description: "A public episode.",
      kind: "episode" as const,
      seasonTitle: null,
      seasonNumber: null,
      episodeNumber: null,
      // PBS states the day of the upload here, so only the title has the air date.
      premieredOn: "2026-12-23",
      playerSrc: `https://player.pbs.org/partnerplayer/${durationSeconds ?? "none"}/`,
      image: "https://image.pbs.org/video-assets/example.jpg",
      durationSeconds,
      hasCaptions: false,
      captionLanguages: [],
      window,
    });
    const rss = (summary: string) =>
      renderExternalContentRss(
        createExternalContentManifest({
          site: "https://njpbs.org/",
          posts: [
            {
              ...post,
              summary,
              blocks: [
                {
                  id: "video",
                  type: "embed",
                  order: 0,
                  visible: true,
                  data: { url: "https://www.youtube.com/watch?v=R1y3n7rpgSM", caption: "Evening newscast" },
                },
              ],
            },
          ],
          programs: [],
          authors: [],
          rssProvider: {
            newscast: null,
            videoCatalog: {
              checkedAt: "2026-12-23T12:00:00.000Z",
              programs: [
                {
                  slug: "nj-pbs-news-with-rob-nelson",
                  title: "NJ PBS News with Rob Nelson",
                  description: "The newscast.",
                  genre: null,
                  episodes: [episode("December 17, 2026", 1606), episode("December 16, 2026")],
                },
              ],
            },
          },
        }),
      );
    const timed = rss("NJ PBS News with Rob Nelson | Dec. 17, 2026");
    expect(timed).toContain(
      '<media:content medium="video" duration="1606"><media:player url="https://player.pbs.org/partnerplayer/1606/"/>',
    );
    expect(timed).not.toContain('<media:player url="https://www.youtube.com');
    const untimed = rss("NJ PBS News with Rob Nelson | Dec. 16, 2026");
    expect(untimed).toContain('<media:player url="https://player.pbs.org/partnerplayer/none/"/>');
    expect(untimed).not.toContain("duration=");
    for (const summary of ["NJ PBS News with Rob Nelson | Dec. 15, 2026", "A story of Dec. 17, 2026"])
      expect(rss(summary)).toContain('<media:player url="https://www.youtube.com/watch?v=R1y3n7rpgSM"/>');
  });

  it("derives subscription feeds only from released Posts and the admitted program roster", () => {
    const catalog = (posts: CmsPostBuildData[]) =>
      createExternalRssCatalog(
        createExternalContentManifest({
          site: "https://njpbs.org/",
          posts,
          programs: [program],
          authors: [],
          rssProvider: {
            newscast: null,
            videoCatalog: {
              checkedAt: "2026-09-02T12:00:00.000Z",
              programs: [
                {
                  slug: program.slug,
                  title: program.title,
                  description: "A public program.",
                  genre: null,
                  episodes: [
                    {
                      slug: "fall-episode",
                      title: "Fall episode",
                      description: "A public episode.",
                      kind: "episode",
                      seasonTitle: null,
                      seasonNumber: null,
                      episodeNumber: null,
                      premieredOn: "2026-09-01",
                      playerSrc: "https://player.pbs.org/partnerplayer/example/",
                      image: "https://image.pbs.org/video-assets/example.jpg",
                      durationSeconds: 1800,
                      hasCaptions: false,
                      captionLanguages: [],
                      window: { start: null, end: null },
                    },
                  ],
                },
              ],
            },
          },
        }),
      );
    const active = catalog([{ ...post, tags: [program.title, program.title.toLowerCase()] }]);
    expect(active.feeds.map((feed) => feed.path)).toEqual([
      "/feeds/programs/garden-state-weekly.xml",
      "/feeds/topics/garden-state-weekly.xml",
      "/feeds/station-news.xml",
    ]);
    expect(createRssIndex(active).feeds).toEqual(
      active.feeds.map(({ kind, label, path, title }) => ({ kind, label, path, title })),
    );
    const show = active.feeds.find((feed) => feed.kind === "program")!;
    const rss = renderRssChannel(
      show,
      active.origin,
      show.entries.map((index) => active.entries[index]),
    );
    expect(rss).toContain('href="https://njpbs.org/feeds/programs/garden-state-weekly.xml" rel="self"');
    expect(rss).toContain('<media:content medium="video" duration="1800">');
    expect(rss).toContain("https://njpbs.org/watch/programs/garden-state-weekly/fall-episode/");
    const json = renderJsonFeed(
      show,
      active.origin,
      show.entries.map((index) => active.entries[index]),
    );
    expect(json.selfUrl).toBe("https://njpbs.org/api/v1/feeds/programs/garden-state-weekly.json");
    expect(json.items.map((item) => item.id)).toEqual(
      [...rss.matchAll(/<guid isPermaLink="false">([^<]+)<\/guid>/g)].map((match) => match[1]),
    );
    expect(json.items.map((item) => item.type)).toEqual(["post", "video", "program"]);
    const story = active.entries.find((entry) => entry.url.endsWith("/safe-story/"))!;
    expect(Object.keys(story.item).sort()).toEqual([
      "categories",
      "id",
      "modifiedAt",
      "publishedAt",
      "summary",
      "tags",
      "title",
      "type",
      "url",
    ]);
    expect(story.item).toMatchObject({ type: "post", url: story.url, modifiedAt: story.modifiedAt });
    const withdrawn = catalog([{ ...post, noindex: true }]);
    expect(withdrawn.feeds.map((feed) => feed.kind)).toEqual(["program"]);
    expect(withdrawn.entries.some((entry) => entry.url.endsWith("/safe-story/"))).toBe(false);
  });

  it("refuses an unsafe site origin or invalid publication instant", () => {
    expect(() =>
      createExternalContentManifest({
        site: "http://njpbs.org/",
        posts: [post],
        programs: [],
        authors: publicAuthors,
      }),
    ).toThrow("must use HTTPS");
    expect(() =>
      createExternalContentManifest({
        site: "https://njpbs.org/",
        posts: [{ ...post, publishedAt: "not-a-date" }],
        programs: [],
        authors: publicAuthors,
      }),
    ).toThrow("invalid publication instant");
  });

  it("omits links for withdrawn authors and replaces XML-invalid text", () => {
    const manifest = createExternalContentManifest({
      site: "https://njpbs.org/",
      posts: [
        {
          ...post,
          title: "Safe\u0001 title",
          blocks: [
            {
              id: "block-1",
              type: "prose",
              order: 0,
              visible: true,
              data: {
                content: {
                  type: "doc",
                  content: [
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: "Safe\u000b body" }],
                    },
                  ],
                },
              },
            },
          ],
        },
      ],
      programs: [],
      authors: [],
    });
    const rss = renderExternalContentRss(manifest);

    expect(manifest.items[0]?.authors).toEqual([{ name: "Pat Reporter" }]);
    expect(rss).not.toMatch(/[\u0001\u000b]/);
    expect(rss).toContain("Safe� title");
    expect(rss).toContain("Safe� body");
  });
});
