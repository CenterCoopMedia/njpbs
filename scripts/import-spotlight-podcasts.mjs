#!/usr/bin/env node
// Save the episodes of the NJ Spotlight podcasts in the story database. Preview by default; --apply
// writes. The podcast hosts are the source, so a rerun brings each show up to date.

import { createReadStream } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { PODCAST_SHOWS } from "../packages/content-core/src/spotlight-podcasts.ts";
import { devOrigin } from "./lib/cms-target.mjs";
import { assertDevArchiveProject } from "./lib/wordpress-archive-posts.mjs";

const { parseFragment } = createRequire(import.meta.url)("parse5");

const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" });
const nodeText = (node) =>
  node.nodeName === "#text"
    ? node.value
    : (node.childNodes ?? []).map(nodeText).join("") + (/^(p|br|li|div)$/.test(node.nodeName) ? "\n" : "");
const plainText = (html) =>
  nodeText(parseFragment(html))
    .replace(/[^\S\n]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();

/** The text of one element of a feed item. The feeds put markup in CDATA or write it with entities. */
function field(item, name) {
  const value = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(item)?.[1].trim() ?? "";
  return /^<!\[CDATA\[([\s\S]*)\]\]>$/.exec(value)?.[1] ?? nodeText(parseFragment(value));
}

/** "01:50:48" or "1790". */
const seconds = (value) => value.split(":").reduce((total, part) => total * 60 + Number(part), 0);

/** The episodes in the feed of a podcast host. */
export function feedEpisodes(xml) {
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(([, item]) => {
    const enclosure = /<enclosure\s[^>]*>/.exec(item)[0];
    const guid = field(item, "guid");
    const title = field(item, "title").trim();
    const publishedAt = new Date(field(item, "pubDate"));
    const notes = plainText(field(item, "description"));
    return {
      id: /tracks\/(\d+)$/.exec(guid)?.[1] ?? guid,
      link: field(item, "link"),
      feedItem: { guid, bytes: Number(/\slength="(\d+)"/.exec(enclosure)[1]) },
      title,
      date: day.format(publishedAt),
      publishedAt: publishedAt.toISOString(),
      seconds: seconds(field(item, "itunes:duration")),
      audio: nodeText(parseFragment(/\surl="([^"]+)"/.exec(enclosure)[1])),
      // SoundCloud writes "<title> by <account>" when an episode has no notes.
      notes: notes.startsWith(`${title} by `) ? "" : notes,
    };
  });
}

const holder = (value, key) => {
  if (!value || typeof value !== "object") return null;
  if (key in value) return value;
  for (const child of Object.values(value)) {
    const found = holder(child, key);
    if (found) return found;
  }
  return null;
};

/** The episodes and the number of pages in the data of a Podbean show page. */
export function pageEpisodes(html) {
  const data = [...html.matchAll(/=\s*("(?:[^"\\]|\\.)*")/g)].find(([, text]) => text.includes("listEpisodes"));
  if (!data) throw new Error("The show page has no list of episodes");
  const list = holder(JSON.parse(JSON.parse(data[1])), "listEpisodes");
  return {
    total: Number(list.listTotalCount),
    pages: Number(list.listTotalPage),
    episodes: Object.values(list.listEpisodes).map((episode) => {
      const publishedAt = new Date(Number(episode.publishTimestamp) * 1000);
      return {
        id: /pb-(\w+-\w+)$/.exec(episode.shareLink)[1],
        permalink: episode.permalink,
        title: episode.title.trim(),
        date: day.format(publishedAt),
        publishedAt: publishedAt.toISOString(),
        seconds: Number(episode.duration),
        audio: episode.mediaUrl,
        notes: plainText(episode.previewContent ?? ""),
      };
    }),
  };
}

/** All episodes of a show. The feed of a Podbean show lists the newest 100, and its pages list all. */
export async function showEpisodes(show, read) {
  const inFeed = feedEpisodes(await read(show.hostFeed));
  if (!show.hostPage) return inFeed;
  const byPath = new Map(inFeed.map((episode) => [new URL(episode.link).pathname, episode]));
  const episodes = new Map();
  let total;
  for (let page = 1, pages = 1; page <= pages; page++) {
    const list = pageEpisodes(await read(`${show.hostPage}${page > 1 ? `page/${page}/` : ""}`));
    ({ total, pages } = list);
    for (const { permalink, ...episode } of list.episodes) {
      // Podcast apps know an episode by its feed, so the values of the feed stay as they are.
      episodes.set(episode.id, { feedItem: null, ...episode, ...byPath.get(permalink), id: episode.id });
    }
  }
  const listed = [...episodes.values()].filter(({ feedItem }) => feedItem).length;
  if (episodes.size !== total || listed !== inFeed.length)
    throw new Error(
      `${show.slug}: read ${episodes.size} of ${total} episodes, ${listed} of ${inFeed.length} in the feed`,
    );
  return [...episodes.values()];
}

/** The old path of the published story with the player of each episode. */
export async function storyPaths(lines) {
  const paths = new Map();
  for await (const line of lines) {
    if (!/podbean|soundcloud/.test(line)) continue;
    const { sourceStatus, permalink, html, meta = {} } = JSON.parse(line);
    if (sourceStatus !== "publish" || !permalink) continue;
    const text = `${html} ${meta.podcast_iframe_url}`;
    const players = [
      ...[...text.matchAll(/podbean\.com\/[^"\s]*?(?:pb-|[?;&]i=)([a-z0-9]{5}-[0-9a-f]+)/g)].map(([, id]) => id),
      ...[...text.matchAll(/soundcloud\.com(?:\/|%2F)tracks(?:\/|%2F)(\d+)/g)].map(([, id]) => id),
      meta.soundcloud_track_id,
    ];
    for (const id of players) if (id && !paths.has(id)) paths.set(id, new URL(permalink).pathname);
  }
  return paths;
}

async function readPage(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response.text();
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { project: { type: "string" }, apply: { type: "boolean", default: false } },
  });
  if (!values.project || positionals.length !== 1)
    throw new Error("Usage: import-spotlight-podcasts.mjs archive.ndjson --project <project-id> [--apply]");
  assertDevArchiveProject(values.project);
  const target = values.apply && {
    origin: devOrigin(process.env, "CMS_DEV_API_ORIGIN"),
    secret: process.env.CMS_EDGE_ORIGIN_SECRET,
  };
  const paths = await storyPaths(createInterface({ input: createReadStream(positionals[0]), crlfDelay: Infinity }));
  for (const show of PODCAST_SHOWS) {
    const episodes = (await showEpisodes(show, readPage)).map((episode) => ({
      ...episode,
      storyPath: paths.get(episode.id) ?? null,
    }));
    if (target) {
      const response = await fetch(`${target.origin}/_internal/spotlight-podcasts`, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(60_000),
        headers: { "content-type": "application/json", "x-njpbs-cms-edge": target.secret },
        body: JSON.stringify({ show: show.slug, episodes }),
      });
      if (!response.ok) throw new Error(`${show.slug}: the story database answered ${response.status}`);
    }
    console.log({
      show: show.slug,
      episodes: episodes.length,
      inFeed: episodes.filter(({ feedItem }) => feedItem).length,
      withStory: episodes.filter(({ storyPath }) => storyPath).length,
      applied: Boolean(target),
    });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
