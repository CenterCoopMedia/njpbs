import { createHash } from "node:crypto";
import { DurableObject } from "cloudflare:workers";
import { archiveTitleKey } from "../../packages/content-core/src/archive-authors";
import { archiveTopicSlug } from "../../packages/content-core/src/archive-topics";
import { oldStoryPath } from "../../packages/content-core/src/spotlight-archive-paths";
import { oldFileKeys } from "../../packages/content-core/src/spotlight-old-files";
import { podcastShow } from "../../packages/content-core/src/spotlight-podcasts";
import { hasServerCredential } from "./record-code";

/** One published NJ Spotlight story or video. `body` is its plain text, for the search. */
export type SpotlightStoryRow = {
  id: string;
  /** The ID in the feed. A story of the old site keeps its old one, so feed readers do not show it again. */
  guid: string;
  slug: string;
  title: string;
  /** The calendar day that readers see. */
  date: string;
  byline: string;
  summary: string;
  /** ISO times. */
  publishedAt: string;
  modifiedAt: string;
  video: boolean;
  /** The opening picture. */
  image: {
    url: string;
    mimeType: string;
    width: number;
    height: number;
    /** The recorded small files. */
    thumbnails?: { url: string; width: number; height: number }[];
  } | null;
  categories: string[];
  tags: string[];
  /** The paths that the story had on the old site. */
  oldPaths: string[];
  body: string;
};
/** The old addresses of files, by the key that `oldFileKeys` makes. The last part of a run removes the rows of other runs. */
export type SpotlightFileChanges = { run: string; files: { key: string; url: string }[]; last: boolean };
/** Without a row, readers no longer see the story. */
export type SpotlightStoryChange = { id: string; row: SpotlightStoryRow | null };

export type SpotlightSearch = {
  query: string;
  topic: string;
  /** Four digits, or empty. */
  year: string;
  sort: "best" | "newest";
  page: number;
};
export type SpotlightSearchReply = {
  total: number;
  pages: number;
  stories: Pick<SpotlightStoryRow, "slug" | "title" | "date" | "byline" | "summary">[];
  /** The choices of the two filters. */
  topics: string[];
  years: string[];
};

/** One story as the feed shows it. */
export type SpotlightFeedStory = Pick<
  SpotlightStoryRow,
  "guid" | "slug" | "title" | "byline" | "summary" | "publishedAt" | "modifiedAt" | "image"
> & { topics: string[] };

const PAGE_SIZE = 20;
/** The years with stories, newest first, and the last change in each. */
/** The feed of one topic. A topic without stories has no name. */
export type SpotlightTopicFeed = { name: string; stories: SpotlightFeedStory[] };

export type SpotlightSitemapYears = { year: string; modifiedAt: string }[];
export type SpotlightSitemapStories = Pick<SpotlightStoryRow, "slug" | "modifiedAt">[];

/** One page of the stories of a section or tag, newest first. */
export type SpotlightTopicPage = {
  name: string;
  total: number;
  page: number;
  pages: number;
  /** True when the topic has enough stories for the sitemap and for search engines. */
  listed: boolean;
  stories: Pick<SpotlightStoryRow, "title" | "date" | "slug">[];
};
export type SpotlightTopicSection = { slug: string; name: string; total: number };

/** One page of all stories, newest first. The first page opens with the newest articles, and no page repeats them. */
export type SpotlightNewsPage = {
  total: number;
  page: number;
  pages: number;
  lead: (Pick<SpotlightStoryRow, "title" | "date" | "slug" | "byline" | "summary" | "image"> & { spanish: boolean })[];
  stories: (Pick<SpotlightStoryRow, "title" | "date" | "slug" | "byline" | "video"> & { spanish: boolean })[];
};
/** One episode as scripts/import-spotlight-podcasts.mjs saves it. */
export type PodcastEpisodeRow = {
  /** The ID of the podcast host. */
  id: string;
  /** The ID and the file size in the feed of the host. Null for an episode that this feed no longer lists. */
  feedItem: { guid: string; bytes: number } | null;
  title: string;
  /** The calendar day in New Jersey. */
  date: string;
  /** ISO time. */
  publishedAt: string;
  seconds: number;
  audio: string;
  /** Plain text. */
  notes: string;
  /** The path of the episode's story on the old site. */
  storyPath: string | null;
};
export type PodcastPage = {
  total: number;
  page: number;
  pages: number;
  /** `story` is the address name of the story about the episode. */
  episodes: (Omit<PodcastEpisodeRow, "feedItem" | "storyPath"> & { story: string | null })[];
};
export type PodcastFeedEpisode = Omit<PodcastEpisodeRow, "feedItem" | "storyPath"> & { guid: string; bytes: number };
const PODCAST_PAGE_SIZE = 20;

/** A story as the Data Hub reads it. `labels` holds the requested topics that the story has. */
export type SpotlightReportingStory = Pick<SpotlightStoryRow, "slug" | "title" | "publishedAt"> & {
  number: number;
  labels: string[];
};

/** The Data Hub names a story with the number that WordPress gave it. A newer story gets a number from its ID. */
const ARCHIVE_ID = "wp-njspotlight-news-";
const numberFor = (text: string) =>
  Number.parseInt(createHash("sha256").update(text).digest("hex").slice(0, 12), 16) + 1;
const storyNumber = (id: string) => (id.startsWith(ARCHIVE_ID) ? Number(id.slice(ARCHIVE_ID.length)) : numberFor(id));

/** The archive has 71,000 topics. Most have one or two stories. */
const LISTED_TOPIC = 10;
const TOPIC_PAGE_SIZE = 50;

/** The section page opens with this many articles. Videos have no picture to lead with. */
const LEAD_SIZE = 4;
const NEWS_PAGE_SIZE = 40;
/** The newsroom puts each story in Spanish in this section, and no other story. */
const SPANISH = "n IN (SELECT n FROM topic WHERE is_category AND topic = 'En Español') AS spanish";

/** Takes the address name of a topic. */
const IN_TOPIC = "n IN (SELECT n FROM topic JOIN topic_name USING (topic) WHERE topic_name.slug = ?)";

/** The old feed had this many stories, and no videos. */
const FEED_SIZE = 10;

/** The Data Hub shows a few stories for each figure and lets staff pick from this many. */
const REPORTING_SIZE = 25;
const FOUND_TOPICS = 20;

/** Every word must be in the story. Words in quotation marks must follow each other. */
function matchExpression(query: string): string {
  const parts = query.match(/["“”][^"“”]*["“”]|[^\s"“”]+/g) ?? [];
  return parts
    .filter((part) => /[\p{L}\p{N}]/u.test(part))
    .map((part) => `"${part.replace(/["“”]/g, "")}"`)
    .join(" ");
}

/** The address name of a topic without hyphens and "and". */
const LETTERS = "replace(replace(slug, '-and-', '-'), '-', '')";

/**
 * The published NJ Spotlight stories in one small database, for the search, the feed and the
 * sitemap. Firestore keeps the stories themselves: scripts/fill-spotlight-stories.mjs can fill an
 * empty database again. Development only until the move is approved (#1395).
 */
export class SpotlightStories extends DurableObject<Env> {
  #filters: Pick<SpotlightSearchReply, "topics" | "years"> | null = null;
  #doubles: { listed: string; main: Map<string, string> } | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS story (
        n INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, slug TEXT NOT NULL, title TEXT NOT NULL, date TEXT NOT NULL,
        byline TEXT NOT NULL, summary TEXT NOT NULL, published_at TEXT NOT NULL, modified_at TEXT NOT NULL,
        video INTEGER NOT NULL, guid TEXT NOT NULL, image TEXT
      );
      CREATE INDEX IF NOT EXISTS story_published ON story (published_at);
      CREATE TABLE IF NOT EXISTS topic (
        topic TEXT NOT NULL, is_category INTEGER NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (topic, is_category, n)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS topic_story ON topic (n);
      -- The address of each spelling. A name can stay after its last story.
      CREATE TABLE IF NOT EXISTS topic_name (topic TEXT PRIMARY KEY, slug TEXT NOT NULL) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS topic_name_slug ON topic_name (slug);
      CREATE INDEX IF NOT EXISTS topic_name_letters ON topic_name (${LETTERS});
      CREATE TABLE IF NOT EXISTS old_path (path TEXT PRIMARY KEY, n INTEGER NOT NULL) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS old_path_story ON old_path (n);
      CREATE TABLE IF NOT EXISTS old_file (key TEXT PRIMARY KEY, url TEXT NOT NULL, run TEXT NOT NULL) WITHOUT ROWID;
      CREATE VIRTUAL TABLE IF NOT EXISTS story_text USING fts5(
        title, byline, summary, body, content='', contentless_delete=1, tokenize='unicode61 remove_diacritics 2'
      );
      CREATE TABLE IF NOT EXISTS podcast_episode (
        show TEXT NOT NULL, id TEXT NOT NULL, guid TEXT, bytes INTEGER, title TEXT NOT NULL, date TEXT NOT NULL,
        published_at TEXT NOT NULL, seconds INTEGER NOT NULL, audio TEXT NOT NULL, notes TEXT NOT NULL,
        story_path TEXT, PRIMARY KEY (show, id)
      ) WITHOUT ROWID;
    `);
  }

  /** Saves all changes or none, and returns the number of stories. */
  save(changes: SpotlightStoryChange[]): number {
    const { sql } = this.ctx.storage;
    this.#filters = null;
    this.#doubles = null;
    this.ctx.storage.transactionSync(() => {
      for (const { id, row } of changes) {
        const [old] = sql.exec<{ n: number }>("SELECT n FROM story WHERE id = ?", id);
        if (old) {
          sql.exec("DELETE FROM story_text WHERE rowid = ?", old.n);
          sql.exec("DELETE FROM topic WHERE n = ?", old.n);
          sql.exec("DELETE FROM old_path WHERE n = ?", old.n);
          sql.exec("DELETE FROM story WHERE n = ?", old.n);
        }
        if (!row) continue;
        const { slug, title, date, byline, summary, publishedAt, modifiedAt, video, guid, image, body } = row;
        const oldPaths = new Set(row.oldPaths.map(oldStoryPath).filter((path) => path !== null));
        const { n } = sql
          .exec<{ n: number }>(
            "INSERT INTO story VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING n",
            ...[
              old?.n ?? null,
              id,
              slug,
              title,
              date,
              byline,
              summary,
              publishedAt,
              modifiedAt,
              Number(video),
              guid,
              image && JSON.stringify(image),
            ],
          )
          .one();
        for (const [topics, isCategory] of [
          [row.categories, 1],
          [row.tags, 0],
        ] as const)
          for (const topic of new Set(topics)) {
            sql.exec("INSERT INTO topic VALUES (?, ?, ?)", topic, isCategory, n);
            sql.exec("INSERT OR REPLACE INTO topic_name VALUES (?, ?)", topic, archiveTopicSlug(topic));
          }
        for (const path of oldPaths) sql.exec("INSERT OR REPLACE INTO old_path VALUES (?, ?)", path, n);
        sql.exec(
          "INSERT INTO story_text (rowid, title, byline, summary, body) VALUES (?, ?, ?, ?, ?)",
          ...[n, title, byline, summary, body],
        );
      }
    });
    return sql.exec<{ total: number }>("SELECT count(*) AS total FROM story").one().total;
  }

  /**
   * Some stories are in the archive two times: with one title on one day, or as a Post that staff
   * published within a day of the copy from the old site. Both keep their address, and the lists show
   * one: the copy from the old site with the lowest number, which is the full story, or the first Post.
   * A story without a real date has no copy, so it cannot stop a list.
   */
  #double() {
    if (this.#doubles) return this.#doubles;
    const first = new Map<string, string>();
    const nextDay = new Map<string, string>();
    const main = new Map<string, string>();
    const others: number[] = [];
    const rows = this.ctx.storage.sql.exec<{ n: number; old: number; slug: string; title: string; date: string }>(
      "SELECT n, id LIKE 'wp-%' AS old, slug, title, date FROM story WHERE date(date) = date ORDER BY old DESC, length(id), id",
    );
    for (const { n, old, slug, title, date } of rows) {
      const key = (shift = 0) =>
        `${new Date(Date.parse(date) + shift * 86_400_000).toISOString().slice(0, 10)} ${archiveTitleKey(title)}`;
      const copy = first.get(key()) ?? (old ? undefined : nextDay.get(key()));
      if (copy) {
        others.push(n);
        main.set(slug, copy);
        continue;
      }
      first.set(key(), slug);
      if (old) for (const shift of [-1, 1]) nextDay.set(key(shift), slug);
    }
    return (this.#doubles = { listed: `n NOT IN (${others.join(",")})`, main });
  }

  /** The address that the lists show for this story, when they show another one. */
  mainStory(slug: string): string | null {
    return this.#double().main.get(slug) ?? null;
  }

  /** The path of this story on the old site, or null for a story that never was there. */
  oldPath(slug: string): string | null {
    // Before 2020 a story had a path under /stories/. That path leads to the later one.
    const [old] = this.ctx.storage.sql.exec<{ path: string }>(
      "SELECT path FROM old_path JOIN story USING (n) WHERE slug = ? ORDER BY path GLOB '/stories/*', path LIMIT 1",
      this.mainStory(slug) ?? slug,
    );
    return old?.path ?? null;
  }

  /** The story that had this path on the old site. */
  storyAtOldPath(path: string): string | null {
    const [story] = this.ctx.storage.sql.exec<{ slug: string }>(
      "SELECT slug FROM old_path JOIN story USING (n) WHERE path = ?",
      path,
    );
    return story?.slug ?? null;
  }

  /** The story with this number in WordPress, as its short address names it. */
  storyWithOldNumber(number: number): string | null {
    const [story] = this.ctx.storage.sql.exec<{ slug: string }>(
      "SELECT slug FROM story WHERE id = ?",
      ARCHIVE_ID + number,
    );
    return story?.slug ?? null;
  }

  /** The present address of the file that had this path on the old site. */
  fileAtOldPath(pathname: string): string | null {
    for (const key of oldFileKeys(pathname)) {
      const [file] = this.ctx.storage.sql.exec<{ url: string }>("SELECT url FROM old_file WHERE key = ?", key);
      if (file) return file.url;
    }
    return null;
  }

  /** Saves one part of the old file addresses, and returns the number of files. */
  saveFiles({ run, files, last }: SpotlightFileChanges): number {
    const { sql } = this.ctx.storage;
    this.ctx.storage.transactionSync(() => {
      for (const { key, url } of files) sql.exec("INSERT OR REPLACE INTO old_file VALUES (?, ?, ?)", key, url, run);
      if (last) sql.exec("DELETE FROM old_file WHERE run != ?", run);
    });
    return sql.exec<{ total: number }>("SELECT count(*) AS total FROM old_file").one().total;
  }

  /**
   * The topic page for a tag of the old site. WordPress made "n-j" from "N.J.", left "&" out, and put
   * a number behind a name that it had already.
   */
  topicOfOldTag(tag: string): string | null {
    for (const name of new Set([tag, tag.replace(/-\d$/, "")])) {
      const [found] = this.ctx.storage.sql.exec<{ slug: string }>(
        `SELECT slug FROM topic_name JOIN topic USING (topic)
          WHERE ${LETTERS} = replace(replace(?, '-and-', '-'), '-', '') AND ${this.#double().listed}
          GROUP BY slug ORDER BY slug = ? DESC, replace(slug, '-and-', '-') = ? DESC, count(*) DESC, slug LIMIT 1`,
        ...[name, name, name],
      );
      if (found) return found.slug;
    }
    return null;
  }

  search({ query, topic, year, sort, page }: SpotlightSearch): SpotlightSearchReply {
    const { sql } = this.ctx.storage;
    this.#filters ??= {
      topics: [
        ...sql.exec<{ topic: string }>(
          `SELECT DISTINCT topic FROM topic WHERE is_category AND ${this.#double().listed} ORDER BY topic`,
        ),
      ].map((row) => row.topic),
      years: [
        ...sql.exec<{ year: string }>("SELECT DISTINCT substr(date, 1, 4) AS year FROM story ORDER BY year DESC"),
      ].map((row) => row.year),
    };
    const words = matchExpression(query);
    const tests = [
      ...(query ? [["story_text MATCH ?", words || '""']] : []),
      ...(topic ? [["story.n IN (SELECT n FROM topic WHERE topic = ?)", topic]] : []),
      ...(year ? [["substr(date, 1, 4) = ?", year]] : []),
    ];
    const from = `FROM story ${query ? "JOIN story_text ON story_text.rowid = story.n" : ""}
      WHERE ${[this.#double().listed, ...tests.map(([test]) => test)].join(" AND ")}`;
    const values = tests.map(([, value]) => value);
    const { total } = sql.exec<{ total: number }>(`SELECT count(*) AS total ${from}`, ...values).one();
    // A word in the title counts most, then the byline and the summary.
    const order = query && sort === "best" ? "bm25(story_text, 10, 5, 4, 1), " : "";
    const stories = sql
      .exec<SpotlightSearchReply["stories"][number]>(
        `SELECT slug, story.title, date, story.byline, story.summary ${from} ORDER BY ${order}published_at DESC, id LIMIT ? OFFSET ?`,
        ...[...values, PAGE_SIZE, (page - 1) * PAGE_SIZE],
      )
      .toArray();
    return { total, pages: Math.ceil(total / PAGE_SIZE), stories, ...this.#filters };
  }

  /** The newest stories, without videos: of the whole site, or of one topic. */
  feed(slug?: string): SpotlightFeedStory[] {
    const { sql } = this.ctx.storage;
    const inTopic = slug === undefined ? "" : `AND ${IN_TOPIC}`;
    const rows = sql.exec<Omit<SpotlightFeedStory, "topics" | "image"> & { n: number; image: string | null }>(
      `SELECT n, guid, slug, title, byline, summary, published_at AS publishedAt, modified_at AS modifiedAt, image
        FROM story WHERE NOT video AND ${this.#double().listed} ${inTopic} ORDER BY published_at DESC, id LIMIT ?`,
      ...(slug === undefined ? [] : [slug]),
      FEED_SIZE,
    );
    return [...rows].map(({ n, image, ...story }) => {
      const topics = sql.exec<{ topic: string }>(
        "SELECT topic FROM topic WHERE n = ? GROUP BY topic ORDER BY max(is_category) DESC, topic",
        n,
      );
      return { ...story, image: image && JSON.parse(image), topics: [...topics].map(({ topic }) => topic) };
    });
  }

  news(page: number): SpotlightNewsPage {
    const { sql } = this.ctx.storage;
    const { listed } = this.#double();
    const lead = sql
      .exec<
        Omit<SpotlightNewsPage["lead"][number], "image" | "spanish"> & {
          n: number;
          image: string | null;
          spanish: number;
        }
      >(
        `SELECT n, title, date, slug, byline, summary, image, ${SPANISH} FROM story
          WHERE NOT video AND ${listed} ORDER BY published_at DESC, id LIMIT ?`,
        LEAD_SIZE,
      )
      .toArray();
    const from = `FROM story WHERE ${listed} AND n NOT IN (${lead.map(({ n }) => n).join(",")})`;
    const { rest } = sql.exec<{ rest: number }>(`SELECT count(*) AS rest ${from}`).one();
    const stories = sql.exec<
      Omit<SpotlightNewsPage["stories"][number], "video" | "spanish"> & { video: number; spanish: number }
    >(
      `SELECT title, date, slug, byline, video, ${SPANISH} ${from} ORDER BY published_at DESC, id LIMIT ? OFFSET ?`,
      ...[NEWS_PAGE_SIZE, (page - 1) * NEWS_PAGE_SIZE],
    );
    return {
      total: rest + lead.length,
      page,
      pages: Math.max(1, Math.ceil(rest / NEWS_PAGE_SIZE)),
      lead:
        page > 1
          ? []
          : lead.map(({ title, date, slug, byline, summary, image, spanish }) => ({
              title,
              date,
              slug,
              byline,
              summary,
              image: image && JSON.parse(image),
              spanish: Boolean(spanish),
            })),
      stories: [...stories].map((story) => ({
        ...story,
        video: Boolean(story.video),
        spanish: Boolean(story.spanish),
      })),
    };
  }

  /** A section and a tag with the same name are one topic. */
  topic(slug: string, page: number): SpotlightTopicPage {
    const { sql } = this.ctx.storage;
    const from = `FROM story WHERE ${this.#double().listed} AND ${IN_TOPIC}`;
    const { total } = sql.exec<{ total: number }>(`SELECT count(*) AS total ${from}`, slug).one();
    const stories = sql
      .exec<SpotlightTopicPage["stories"][number]>(
        `SELECT title, date, slug ${from} ORDER BY published_at DESC, id LIMIT ? OFFSET ?`,
        ...[slug, TOPIC_PAGE_SIZE, (page - 1) * TOPIC_PAGE_SIZE],
      )
      .toArray();
    const pages = Math.ceil(total / TOPIC_PAGE_SIZE);
    return { name: this.#topicName(slug), total, page, pages, listed: total >= LISTED_TOPIC, stories };
  }

  /** The newest stories with one of the topics, or the stories with these numbers. */
  reporting(topics: string[], pins: string[], hidden: string[]): SpotlightReportingStory[] {
    const { sql } = this.ctx.storage;
    const slugs = topics.map(archiveTopicSlug);
    const list = JSON.stringify;
    // A story from Boardwalk keeps its number when staff change its address.
    const newer =
      pins.length + hidden.length
        ? [...sql.exec<{ id: string }>("SELECT id FROM story WHERE id NOT GLOB ?", `${ARCHIVE_ID}*`)]
        : [];
    const ids = (numbers: string[]) => [
      ...numbers.map((number) => ARCHIVE_ID + number),
      ...newer.map(({ id }) => id).filter((id) => numbers.includes(String(storyNumber(id)))),
    ];
    const stories = sql.exec<Pick<SpotlightStoryRow, "id" | "slug" | "title" | "publishedAt"> & { n: number }>(
      pins.length
        ? "SELECT n, id, slug, title, published_at AS publishedAt FROM story WHERE id IN (SELECT value FROM json_each(?))"
        : `SELECT n, id, slug, title, published_at AS publishedAt FROM story
            WHERE ${this.#double().listed} AND id NOT IN (SELECT value FROM json_each(?)) AND n IN (
              SELECT n FROM topic JOIN topic_name USING (topic)
                WHERE topic_name.slug IN (SELECT value FROM json_each(?)))
            ORDER BY published_at DESC, id LIMIT ${REPORTING_SIZE}`,
      ...(pins.length ? [list(ids(pins))] : [list(ids(hidden)), list(slugs)]),
    );
    return [...stories].map(({ n, id, ...story }) => {
      const own = new Set(
        [
          ...sql.exec<{ slug: string }>(
            "SELECT topic_name.slug FROM topic JOIN topic_name USING (topic) WHERE topic.n = ?",
            n,
          ),
        ].map(({ slug }) => slug),
      );
      return { number: storyNumber(id), ...story, labels: topics.filter((_label, index) => own.has(slugs[index])) };
    });
  }

  /** The topics with this text in their name, the most used first. */
  findTopics(text: string): { number: number; slug: string; name: string }[] {
    const slug = archiveTopicSlug(text);
    if (!slug) return [];
    return this.ctx.storage.sql
      .exec<{ slug: string }>(
        `SELECT topic_name.slug FROM topic_name JOIN topic USING (topic) WHERE instr(topic_name.slug, ?)
          GROUP BY topic_name.slug ORDER BY topic_name.slug = ? DESC, count(DISTINCT n) DESC, topic_name.slug LIMIT ?`,
        ...[slug, slug, FOUND_TOPICS],
      )
      .toArray()
      .map((topic) => ({ number: numberFor(topic.slug), slug: topic.slug, name: this.#topicName(topic.slug) }));
  }

  /** A topic has a feed when it has a page. A topic with only videos has an empty feed. */
  topicFeed(slug: string): SpotlightTopicFeed {
    const { name, total } = this.topic(slug, 1);
    return total ? { name, stories: this.feed(slug) } : { name: "", stories: [] };
  }

  /** The spelling of the section, or the most used spelling. */
  #topicName(slug: string): string {
    const [name] = this.ctx.storage.sql.exec<{ topic: string }>(
      `SELECT topic FROM topic JOIN topic_name USING (topic) WHERE topic_name.slug = ?
        GROUP BY topic ORDER BY max(is_category) DESC, count(*) DESC, topic LIMIT 1`,
      slug,
    );
    return name?.topic ?? "";
  }

  /** The topics with enough stories, by address. */
  topicSlugs(): string[] {
    return [...this.#listedTopics()].map(({ slug }) => slug);
  }

  /** The sections with enough stories, by name. */
  topicSections(): SpotlightTopicSection[] {
    return [...this.#listedTopics()]
      .filter(({ section }) => section)
      .map(({ slug, total }) => ({ slug, name: this.#topicName(slug), total }))
      .sort((a, b) => a.name.localeCompare(b.name, "en"));
  }

  #listedTopics() {
    return this.ctx.storage.sql.exec<{ slug: string; total: number; section: number }>(
      `SELECT slug, count(DISTINCT n) AS total, max(is_category) AS section FROM topic JOIN topic_name USING (topic)
        WHERE slug != '' AND ${this.#double().listed} GROUP BY slug HAVING total >= ? ORDER BY slug`,
      LISTED_TOPIC,
    );
  }

  sitemapYears(): SpotlightSitemapYears {
    return this.ctx.storage.sql
      .exec<SpotlightSitemapYears[number]>(
        "SELECT substr(date, 1, 4) AS year, max(modified_at) AS modifiedAt FROM story GROUP BY year ORDER BY year DESC",
      )
      .toArray();
  }

  sitemapStories(year: string): SpotlightSitemapStories {
    return this.ctx.storage.sql
      .exec<SpotlightSitemapStories[number]>(
        `SELECT slug, modified_at AS modifiedAt FROM story WHERE substr(date, 1, 4) = ? AND ${this.#double().listed}
          ORDER BY published_at DESC, id`,
        year,
      )
      .toArray();
  }

  /** Replaces the episodes of one show, and returns their number. */
  savePodcast(show: string, episodes: PodcastEpisodeRow[]): number {
    const { sql } = this.ctx.storage;
    this.ctx.storage.transactionSync(() => {
      sql.exec("DELETE FROM podcast_episode WHERE show = ?", show);
      for (const { id, feedItem, title, date, publishedAt, seconds, audio, notes, storyPath } of episodes)
        sql.exec(
          "INSERT INTO podcast_episode VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          ...[show, id, feedItem?.guid ?? null, feedItem?.bytes ?? null, title, date, publishedAt],
          ...[seconds, audio, notes, oldStoryPath(storyPath)],
        );
    });
    return episodes.length;
  }

  /** The number of episodes of each show. */
  podcastTotals(): { show: string; total: number }[] {
    return this.ctx.storage.sql
      .exec<{ show: string; total: number }>("SELECT show, count(*) AS total FROM podcast_episode GROUP BY show")
      .toArray();
  }

  /** One page of a show, newest episode first. */
  podcast(show: string, page: number): PodcastPage {
    const { sql } = this.ctx.storage;
    const { total } = sql
      .exec<{ total: number }>("SELECT count(*) AS total FROM podcast_episode WHERE show = ?", show)
      .one();
    const episodes = sql
      .exec<PodcastPage["episodes"][number]>(
        `SELECT e.id, e.title, e.date, e.published_at AS publishedAt, seconds, audio, notes, story.slug AS story
          FROM podcast_episode AS e LEFT JOIN old_path ON path = story_path LEFT JOIN story USING (n)
          WHERE show = ? ORDER BY e.published_at DESC, e.id LIMIT ? OFFSET ?`,
        ...[show, PODCAST_PAGE_SIZE, (page - 1) * PODCAST_PAGE_SIZE],
      )
      .toArray();
    return { total, page, pages: Math.ceil(total / PODCAST_PAGE_SIZE), episodes };
  }

  /** The episodes that the feed of the host lists, newest first. */
  podcastFeed(show: string): PodcastFeedEpisode[] {
    return this.ctx.storage.sql
      .exec<PodcastFeedEpisode>(
        `SELECT id, guid, bytes, title, date, published_at AS publishedAt, seconds, audio, notes
          FROM podcast_episode WHERE show = ? AND guid IS NOT NULL ORDER BY published_at DESC, id`,
        show,
      )
      .toArray();
  }
}

/** Our own servers save the published stories here. */
/** True for a day of the calendar, such as 2020-02-29. */
function isDay(date: unknown): boolean {
  const time = typeof date === "string" ? Date.parse(`${date}T00:00:00Z`) : NaN;
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === date;
}

export async function handleSpotlightStories(
  request: Request,
  secret: string,
  stories: DurableObjectNamespace<SpotlightStories>,
): Promise<Response> {
  if (request.method !== "POST" || !hasServerCredential(request, secret)) return new Response(null, { status: 403 });
  const changes = (await request.json()) as SpotlightStoryChange[];
  // The search, the sitemap and the pairs of equal stories count on a real day.
  const wrong = changes.find(({ row }) => row && !isDay(row.date));
  if (wrong)
    return Response.json(
      { error: `The story ${wrong.id} has no real date: ${JSON.stringify(wrong.row?.date)}` },
      { status: 422, headers: { "cache-control": "no-store" } },
    );
  const total = await stories.getByName("published").save(changes);
  return Response.json({ total }, { headers: { "cache-control": "no-store" } });
}

/** Saves the old addresses of the files, from scripts/fill-spotlight-files.mjs. */
export async function handleSpotlightFiles(
  request: Request,
  secret: string,
  stories: DurableObjectNamespace<SpotlightStories>,
): Promise<Response> {
  if (request.method !== "POST" || !hasServerCredential(request, secret)) return new Response(null, { status: 403 });
  const total = await stories.getByName("published").saveFiles((await request.json()) as SpotlightFileChanges);
  return Response.json({ total }, { headers: { "cache-control": "no-store" } });
}

/**
 * The published stories as JSON for the parts of NJ PBS that read the old site before: the home
 * shelf asks for the newest stories, and the Data Hub for stories by topic or ID and for topics by name.
 */
export async function readSpotlightStories(
  url: URL,
  stories: DurableObjectStub<SpotlightStories>,
): Promise<object[] | null> {
  const values = (name: string) => url.searchParams.getAll(name).slice(0, 100);
  switch (url.pathname) {
    case "/spotlight/newest":
      return stories.feed();
    case "/spotlight/stories":
      return stories.reporting(values("topic"), values("pin"), values("hidden"));
    case "/spotlight/topics":
      return stories.findTopics((url.searchParams.get("search") ?? "").slice(0, 80));
    default:
      return null;
  }
}

/** scripts/import-spotlight-podcasts.mjs saves the episodes of one show here. */
export async function handleSpotlightPodcast(
  request: Request,
  secret: string,
  stories: DurableObjectNamespace<SpotlightStories>,
): Promise<Response> {
  if (request.method !== "POST" || !hasServerCredential(request, secret)) return new Response(null, { status: 403 });
  const { show, episodes } = (await request.json()) as { show: string; episodes: PodcastEpisodeRow[] };
  // An empty answer of the podcast host must not remove a show.
  const refused = !podcastShow(show) || !episodes.length || episodes.some(({ date }) => !isDay(date));
  const total = refused ? 0 : await stories.getByName("published").savePodcast(show, episodes);
  return Response.json({ total }, { status: refused ? 422 : 200, headers: { "cache-control": "no-store" } });
}
