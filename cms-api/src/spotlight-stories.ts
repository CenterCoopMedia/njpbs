import { DurableObject } from "cloudflare:workers";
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
  image: { url: string; mimeType: string; width: number; height: number } | null;
  categories: string[];
  tags: string[];
  body: string;
};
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
export type SpotlightSitemapYears = { year: string; modifiedAt: string }[];
export type SpotlightSitemapStories = Pick<SpotlightStoryRow, "slug" | "modifiedAt">[];

/** The old feed had this many stories, and no videos. */
const FEED_SIZE = 10;

/** Every word must be in the story. Words in quotation marks must follow each other. */
function matchExpression(query: string): string {
  const parts = query.match(/["“”][^"“”]*["“”]|[^\s"“”]+/g) ?? [];
  return parts
    .filter((part) => /[\p{L}\p{N}]/u.test(part))
    .map((part) => `"${part.replace(/["“”]/g, "")}"`)
    .join(" ");
}

/**
 * The published NJ Spotlight stories in one small database, for the search, the feed and the
 * sitemap. Firestore keeps the stories themselves: scripts/fill-spotlight-stories.mjs can fill an
 * empty database again. Development only until the move is approved (#1395).
 */
export class SpotlightStories extends DurableObject<Env> {
  #filters: Pick<SpotlightSearchReply, "topics" | "years"> | null = null;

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
      CREATE VIRTUAL TABLE IF NOT EXISTS story_text USING fts5(
        title, byline, summary, body, content='', contentless_delete=1, tokenize='unicode61 remove_diacritics 2'
      );
    `);
  }

  /** Saves all changes or none, and returns the number of stories. */
  save(changes: SpotlightStoryChange[]): number {
    const { sql } = this.ctx.storage;
    this.#filters = null;
    this.ctx.storage.transactionSync(() => {
      for (const { id, row } of changes) {
        const [old] = sql.exec<{ n: number }>("SELECT n FROM story WHERE id = ?", id);
        if (old) {
          sql.exec("DELETE FROM story_text WHERE rowid = ?", old.n);
          sql.exec("DELETE FROM topic WHERE n = ?", old.n);
          sql.exec("DELETE FROM story WHERE n = ?", old.n);
        }
        if (!row) continue;
        const { slug, title, date, byline, summary, publishedAt, modifiedAt, video, guid, image, body } = row;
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
          for (const topic of new Set(topics)) sql.exec("INSERT INTO topic VALUES (?, ?, ?)", topic, isCategory, n);
        sql.exec(
          "INSERT INTO story_text (rowid, title, byline, summary, body) VALUES (?, ?, ?, ?, ?)",
          ...[n, title, byline, summary, body],
        );
      }
    });
    return sql.exec<{ total: number }>("SELECT count(*) AS total FROM story").one().total;
  }

  search({ query, topic, year, sort, page }: SpotlightSearch): SpotlightSearchReply {
    const { sql } = this.ctx.storage;
    this.#filters ??= {
      topics: [...sql.exec<{ topic: string }>("SELECT DISTINCT topic FROM topic WHERE is_category ORDER BY topic")].map(
        (row) => row.topic,
      ),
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
      WHERE ${["1", ...tests.map(([test]) => test)].join(" AND ")}`;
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

  /** The newest stories, without videos. */
  feed(): SpotlightFeedStory[] {
    const { sql } = this.ctx.storage;
    const rows = sql.exec<Omit<SpotlightFeedStory, "topics" | "image"> & { n: number; image: string | null }>(
      `SELECT n, guid, slug, title, byline, summary, published_at AS publishedAt, modified_at AS modifiedAt, image
        FROM story WHERE NOT video ORDER BY published_at DESC, id LIMIT ?`,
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
        "SELECT slug, modified_at AS modifiedAt FROM story WHERE substr(date, 1, 4) = ? ORDER BY published_at DESC, id",
        year,
      )
      .toArray();
  }
}

/** Our own servers save the published stories here. */
export async function handleSpotlightStories(
  request: Request,
  secret: string,
  stories: DurableObjectNamespace<SpotlightStories>,
): Promise<Response> {
  if (request.method !== "POST" || !hasServerCredential(request, secret)) return new Response(null, { status: 403 });
  const total = await stories.getByName("published").save((await request.json()) as SpotlightStoryChange[]);
  return Response.json({ total }, { headers: { "cache-control": "no-store" } });
}
