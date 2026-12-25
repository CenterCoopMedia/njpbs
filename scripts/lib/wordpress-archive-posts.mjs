// Turn validated archive story rows into Boardwalk draft Posts. Pure functions: the
// import command supplies the clock, the actor and the free slug.

import { createRequire } from "node:module";
import { archiveTopicSlug } from "../../packages/content-core/src/archive-topics.ts";
import { uploadKeys, uploadPath } from "../../packages/content-core/src/spotlight-old-files.ts";
import { oldListPath } from "../../packages/content-core/src/spotlight-old-lists.ts";
import { DEV_TARGETS } from "../assert-dev-cms-targets.mjs";
import { ArchiveInputError, sha256 } from "./wordpress-archive-interchange.mjs";
import {
  candidacy,
  hidesPhotos,
  inCategory,
  isFileLabel,
  letters,
  plainHtml,
  publishedSpecial,
  storyBodyHtml,
  wholeSentences,
  storySummary,
  storyVideoUrl,
} from "./wordpress-archive-shortcodes.mjs";
import { termLabel } from "./wordpress-archive-taxonomy.mjs";

const require = createRequire(import.meta.url);
const converter = require("../../functions/wordpress-archive-content.js");
const {
  validateContentFieldValues,
  unsupportedContentFields,
} = require("../../functions/lib/content-document-contract.js");
const { wordpressTypography } = require("../../functions/wordpress-typography.js");
const { parseBlocks } = require("../../functions/lib/content-blocks.js");
const { validateSection } = require("../../functions/lib/editor-section-contract.js");
const { blockContentError } = require("../../functions/lib/block-content-validation.js");
const { RELATED_POSTS_MAX } = require("../../functions/lib/related-posts.js");
const { STORY_CREDITS_MAX, normalizeStoryCredits } = require("../../functions/lib/story-credits.js");
const {
  isMintablePostSlug,
  mintablePostSlugRoot,
  postRoutePath,
} = require("../../functions/lib/post-slug-contract.js");
const { ARCHIVE_LEAD_MIN_WIDTH, isPostLeadMedia } = require("../../functions/lib/post-lead-media.js");
const { DOCUMENT_SIZE_BUDGET_BYTES, firestoreDocumentBytes } = require("../../functions/lib/document-size.js");
import { fitsFirestoreDepth } from "../stage-wordpress-archive.mjs";

export const IMPORT_ACTOR = "system:wordpress-archive-import";
export const PROJECT_ID_PATTERN = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const LOOPBACK_EMULATOR_PATTERN = /^(127\.0\.0\.1|localhost):\d+$/;
const LEAD_ALT_MAX = 2000;
const LEAD_CAPTION_MAX = 600;
const LEAD_TITLE_MAX = 200;

/**
 * Why a story is outside this import, or null when it imports. Unpublished WordPress items
 * stay listed until staff decide them at the switch (#1414). `only` limits a run to a set
 * of WordPress post ids.
 */
export function importExclusion(story, only = null) {
  if (only && !only.has(story.postId)) return "not-selected";
  if (story.sourceStatus !== "publish") return `status:${story.sourceStatus}`;
  // WordPress sends readers of these stories to another page.
  if (/^https?:\/\//.test(story.meta._redirect ?? "")) return "redirect";
  const text = plainHtml(story.html.replace(/\[[^\]]*\]/g, " ")).replace(/https?:\/\/\S+/g, " ");
  if (story.postType === "njt_video" && !story.lostVideo && !storyVideoUrl(story) && !letters(text))
    return "no-player-or-text";
  if (story.postType === "in-the-seat" && !candidacy(story)) return "no-district-or-party";
  return null;
}

const ELECTION_SECTION = { taxonomy: "category", slug: "elections-2019", label: "Elections 2019" };

/**
 * What the old site took from elsewhere for two kinds of story. A part of a special has the headline of
 * the special above its own, and the date of the special when its own is only the day that it was copied
 * to WordPress. A candidate profile was in lists by district, which are tags here.
 */
export function completeStories(stories) {
  const byId = new Map(stories.map((story) => [story.postId, story]));
  for (const story of stories) {
    // Brightcove no longer has the videos of 2011.
    if (story.postType === "special" && story.html.includes("BrightcoveExperience")) story.lostVideo = true;
    const special = publishedSpecial(story, (id) => byId.get(id));
    if (special) {
      if (special.postDate < story.postDate)
        Object.assign(story, { postDate: special.postDate, postDateUtc: special.postDateUtc });
      story.excerpt ||= special.title;
      if (!story.taxonomy.length) story.taxonomy = special.taxonomy;
    }
    const candidate = story.postType === "in-the-seat" && candidacy(story);
    if (candidate) {
      const tag = (label) => ({ taxonomy: "post_tag", slug: archiveTopicSlug(label), label });
      story.taxonomy.push(ELECTION_SECTION, tag("In the Seat"), tag(`Legislative District ${candidate.number}`));
    }
  }
}

export function archivePostId(source, postId) {
  return `wp-${source}-${postId}`;
}

export function archiveMediaAssetId(source, postId) {
  return `archive-${sha256(JSON.stringify([source, "item", postId]))}`;
}

/**
 * Spotlight migration commands stay on the dev Firebase project or a local demo emulator
 * until management approval is recorded on the migration epic.
 */
export function assertDevArchiveProject(projectId, emulatorHost = process.env.FIRESTORE_EMULATOR_HOST ?? null) {
  if (!PROJECT_ID_PATTERN.test(projectId ?? "")) {
    throw new ArchiveInputError("Supply a valid Firebase project id with --project.");
  }
  if (emulatorHost !== null && emulatorHost !== undefined) {
    if (!LOOPBACK_EMULATOR_PATTERN.test(emulatorHost) || !projectId.startsWith("demo-")) {
      throw new ArchiveInputError("An emulator run requires a loopback host and explicit demo project.");
    }
    return;
  }
  if (projectId !== DEV_TARGETS.FIREBASE_PROJECT_ID) {
    throw new ArchiveInputError(
      `Archive Post commands target only ${DEV_TARGETS.FIREBASE_PROJECT_ID} or a local demo emulator.`,
    );
  }
}

function normalizeBylineEntries(entries) {
  const extra = new Map();
  for (const [rawKey, rawValue] of entries) {
    if (typeof rawKey !== "string" || typeof rawValue !== "string") {
      throw new ArchiveInputError("Byline map entries must map string slugs to string display names.");
    }
    const trimmedKey = rawKey.trim();
    const login = trimmedKey.startsWith("cap-") ? trimmedKey.slice(4) : trimmedKey;
    const name = termLabel(rawValue);
    if (!login || !name) {
      throw new ArchiveInputError("Byline map entries must have non-empty slugs and display names.");
    }
    const existing = extra.get(login);
    if (existing !== undefined && existing !== name) {
      throw new ArchiveInputError(`Byline map has conflicting display names for "${login}".`);
    }
    extra.set(login, name);
  }
  return extra;
}

/** Parse a JSON object mapping unexported WordPress logins or cap-<login> slugs to display names. */
export function parseBylineMap(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ArchiveInputError("Byline map must be valid JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ArchiveInputError("Byline map must be a JSON object mapping slugs to display names.");
  }
  return normalizeBylineEntries(Object.entries(parsed));
}

/**
 * Display names for byline terms ("cap-<login>"): guest authors, then users, then extra map.
 * A user account linked to a guest author shows that profile's name, as Co-Authors Plus does.
 */
export function bylineNames(rows, extraBylines = null) {
  const users = new Map(),
    guests = new Map();
  for (const row of rows) {
    if (row.kind === "author" && row.displayName.trim()) users.set(row.login, termLabel(row.displayName));
    if (row.kind === "guestAuthor" && row.displayName.trim()) guests.set(row.login, termLabel(row.displayName));
  }
  for (const row of rows) {
    if (row.kind === "guestAuthor" && row.linkedLogin && guests.has(row.login) && users.has(row.linkedLogin)) {
      users.set(row.linkedLogin, guests.get(row.login));
    }
  }
  let extra;
  if (extraBylines instanceof Map) {
    extra = new Map();
    for (const [login, rawName] of extraBylines.entries()) {
      if (typeof login !== "string" || typeof rawName !== "string") {
        throw new ArchiveInputError("Byline map entries must map string logins to string display names.");
      }
      const name = termLabel(rawName);
      if (!login.trim() || !name) {
        throw new ArchiveInputError("Byline map entries must have non-empty logins and display names.");
      }
      extra.set(login, name);
    }
  } else if (extraBylines && typeof extraBylines === "object" && !Array.isArray(extraBylines)) {
    extra = normalizeBylineEntries(Object.entries(extraBylines));
  } else {
    extra = new Map();
  }
  return { users, guests, extra };
}

const bylineName = (names, login) => names.guests.get(login) ?? names.users.get(login) ?? names.extra?.get(login);

// A byline term with no name in the export or byline map goes to review: dropping it
// would lose a contributor, and the WordPress author can be the editor who entered it.
export function storyCredits(story, names) {
  // WordPress shows no byline on these items.
  if (inCategory(story, "number-of-the-day") || ["special", "in-the-seat"].includes(story.postType))
    return normalizeStoryCredits([]);
  const credits = [];
  const add = (name) => {
    if (name && !credits.some((credit) => credit.name === name)) credits.push({ kind: "custom", name });
  };
  const terms = story.taxonomy.filter(({ taxonomy }) => taxonomy === "author");
  for (const { slug } of terms) {
    const login = slug.startsWith("cap-") ? slug.slice(4) : slug;
    const name = bylineName(names, login);
    if (!name) return null;
    add(name);
  }
  if (terms.length === 0 && story.authorLogin) {
    add(names.users.get(story.authorLogin) ?? names.extra?.get(story.authorLogin));
  }
  // A story with more bylines than Boardwalk allows keeps the first ones in source order.
  return normalizeStoryCredits(credits.slice(0, STORY_CREDITS_MAX));
}

/** The slug to try first: the WordPress slug when Boardwalk accepts it, else one from the title. */
export function preferredSlug(story) {
  // Specials have names such as "clean_water-video1", or one word ("test", "budget") that says too little here.
  const slug = story.postType !== "special" ? story.slug : /[_-]/.test(story.slug) && story.slug.replaceAll("_", "-");
  return isMintablePostSlug(slug) ? slug : mintablePostSlugRoot(termLabel(story.title) || story.slug);
}

export { uploadKeys, uploadPath };

/** The key of a file, and the one that it had before an edit in the media library. */
function fileKeys(address) {
  const [key] = uploadKeys(address);
  return { key, unedited: key.replace(/-e\d{10,13}(?=\.\w+$)/, "") };
}

/**
 * Finds a registered asset by any address WordPress gave its file: resized copies, the
 * older site's upload folder, or the name before an edit in the media library. The
 * `wp-image-<id>` class is not used: stories from the older site carry its ids, which
 * name other photos here. An address that fits two assets finds none.
 */
export function mediaIndex(assets) {
  const byKey = new Map();
  const add = (key, asset) => {
    const held = byKey.get(key);
    byKey.set(key, held === undefined || held?.assetId === asset.assetId ? asset : null);
  };
  for (const asset of assets) add(fileKeys(asset.sourceUrl).key, asset);
  const uploaded = new Set(byKey.keys());
  for (const asset of assets) {
    const { key, unedited } = fileKeys(asset.sourceUrl);
    if (unedited !== key && !uploaded.has(unedited)) add(unedited, asset);
  }
  return {
    find(url) {
      for (const key of uploadKeys(url)) if (byKey.has(key)) return byKey.get(key);
      return null;
    },
  };
}

/** The rows a story's shortcodes and links name. */
export function storyLookup(rows) {
  const stories = new Map();
  const attachments = new Map();
  const guids = new Map();
  const permalinks = new Map();
  const photoPages = new Map();
  const children = new Map();
  const parts = new Map();
  const authors = new Map();
  const byName = new Map();
  for (const row of rows) {
    if (row.kind === "guestAuthor") {
      authors.set(row.login, row);
      byName.set(termLabel(row.displayName), row);
    }
  }
  for (const row of rows) {
    if (row.kind === "guestAuthor" && row.linkedLogin && !authors.has(row.linkedLogin))
      authors.set(row.linkedLogin, row);
  }
  for (const row of rows) {
    if (row.kind !== "story" && row.kind !== "attachment") continue;
    (row.kind === "story" ? stories : attachments).set(row.postId, row);
    if (row.guid) guids.set(row.guid, row);
    const page = pageKey(row.permalink);
    if (page) (row.kind === "story" ? permalinks : photoPages).set(page.key, row);
    if (row.postType === "special" && row.parentPostId && row.sourceStatus === "publish")
      parts.set(row.parentPostId, [...(parts.get(row.parentPostId) ?? []), row]);
    if (row.kind === "attachment" && row.parentPostId) {
      children.set(row.parentPostId, [...(children.get(row.parentPostId) ?? []), row]);
    }
  }
  return {
    story: (id) => stories.get(id),
    attachment: (id) => attachments.get(id),
    byGuid: (guid) => guids.get(guid),
    parts: (id) => parts.get(id) ?? [],
    byPermalink: (url) => permalinks.get(pageKey(url ?? "")?.key),
    /** WordPress gave each photo a page of its own, often below another story. */
    photoAt: (url) => photoPages.get(pageKey(url)?.key),
    // An account with no profile of its own shows the profile with its byline name.
    author: (login, name) => authors.get(login) ?? byName.get(name),
    children: (id) =>
      (children.get(id) ?? []).filter(({ attachmentUrl }) => /\.(?:jpe?g|png|gif|webp)$/i.test(attachmentUrl)),
  };
}

const pageKey = (url) => {
  const match = /^https?:\/\/(?:www\.)?([^/?#]+)(\/[^?#]*)?(\?[^#]*)?(#.*)?$/.exec(url);
  return match && !match[3]
    ? { key: `${match[1]}${(match[2] ?? "/").replace(/\/*$/, "/")}`, hash: match[4] ?? "" }
    : null;
};

const STRAY_END = /(?:%20|%3e|%c2%a0|[\s)>])+\/?$/i;
const OLD_SITE = /^(?:www\.)?njspotlight(?:news)?\.(?:org|com)$/i;
const FIRST_SITE = /^(?:(?:www|assets)\.)?njspotlight(?:news)?\.(?:org|com)$/i;

/**
 * The story a link to the old site names: its WordPress id, its name, or the path of its page. NJ Spotlight's
 * first site used /stories/YY/MMDD/HHMM/ and /stories/YY/MM/DD/slug/; WordPress keeps those stories
 * at /20YY/MM/YY-MMDD-HHMM/ and /20YY/MM/YY-MM-DD-slug/, and redirects the first form to the second.
 */
function oldSitePage(href) {
  const url = URL.canParse(href) ? new URL(href) : null;
  if (!url || !OLD_SITE.test(url.hostname)) return null;
  const path = url.pathname.replace(/\/*$/, "/");
  // These folders are gone, and the old site has no redirect for them. The story kept its name.
  // Specials link to their parts by the name alone.
  const [, name] =
    /^\/(?:news\/(?:video|uncategorized|\d{4}\/\d\d\/\d\d)\/([^/]+)|([\w-]+-video\d+))\/$/
      .exec(path)
      ?.filter(Boolean) ?? [];
  if (name) return { key: `name:${name.toLowerCase()}`, hash: url.hash };
  const id = /^\/(?:news\/)?$/.test(path) && url.searchParams.get("p");
  if (id) return { key: `id:${id}`, hash: url.hash };
  const key = path
    .replace(/^\/stories\/(\d\d)\/(\d\d)(\d\d)\/(\d{4})\/$/, "/20$1/$2/$1-$2$3-$4/")
    .replace(/^\/stories\/(\d\d)\/(\d\d)\/(\d\d)\/([^/]+)\/$/, "/20$1/$2/$1-$2-$3-$4/");
  return { key, hash: url.hash };
}

/** The keys that lead to a story. Its name counts only when no other story has it. */
function storyPages(story) {
  const old = oldSitePage(story.permalink)?.key;
  // A dated story was never in the folders that lead to a name.
  const name = old?.toLowerCase().split("/").at(-2);
  return { keys: [pageKey(story.permalink)?.key, `id:${story.postId}`, old].filter(Boolean), name };
}

/** The keys that a link can mean, best first. */
function linkedPages(href) {
  // Some addresses in the old text end with a character of the sentence around them.
  const meant = href.replace(STRAY_END, "");
  return [pageKey(href), oldSitePage(href), pageKey(meant), oldSitePage(meant)].filter(Boolean);
}

/** How many stories of the old site have each name. */
function nameCounts(archive) {
  const names = new Map();
  for (const story of archive) {
    const key = story.sourceStatus === "publish" && oldSitePage(story.permalink)?.key;
    if (!key) continue;
    // A story of the first site has its date before the name.
    const name = /(?:\d\d-\d\d-\d\d-)?([^/]*)\/?$/.exec(key.toLowerCase())[1];
    names.set(name, (names.get(name) ?? 0) + 1);
  }
  return names;
}

/** The WordPress ids of all stories and files that an address in a story can mean, from the interchange alone. */
export function addressIndex({ stories, archive, files }) {
  const names = nameCounts(archive);
  const pages = new Map();
  const uploads = new Map();
  const add = (index, key, id) => (index.has(key) ? index.get(key).push(id) : index.set(key, [id]));
  for (const story of stories) {
    const { keys, name } = storyPages(story);
    for (const key of new Set([...keys, ...(names.get(name) === 1 ? [`name:${name}`] : [])]))
      add(pages, key, story.postId);
  }
  for (const file of files) {
    const { key, unedited } = fileKeys(file.attachmentUrl);
    for (const one of new Set([key, unedited])) add(uploads, one, file.postId);
  }
  return {
    stories: (href) => (typeof href === "string" ? linkedPages(href).flatMap(({ key }) => pages.get(key) ?? []) : []),
    files: (url) => uploadKeys(url).flatMap((key) => uploads.get(key) ?? []),
  };
}

/**
 * New addresses for links in imported bodies. A link to an imported story goes to its Post
 * and a link to a registered file goes to the media store. A link to a list of stories keeps its
 * path on our site, and a link to a file that is lost everywhere gets null. Every other link stays as it was.
 * `archive` holds all stories of the site, so a name that two of them have is never used.
 */
export function linkIndex({ stories, archive = stories, slugs, media, lookup, oldFiles = new Map() }) {
  const pages = new Map();
  const names = nameCounts(archive);
  for (const story of stories) {
    const slug = slugs.get(story.postId);
    if (!slug) continue;
    const path = postRoutePath(slug, true);
    const { keys, name } = storyPages(story);
    for (const key of keys) pages.set(key, path);
    if (names.get(name) === 1) pages.set(`name:${name}`, path);
  }
  return {
    get(href) {
      if (typeof href !== "string") return undefined;
      for (const page of linkedPages(href)) {
        const path = pages.get(page.key);
        if (path) return `${path}${page.hash}`;
      }
      // Our site knows the sections, tags and authors of the old site by their old paths.
      const { hostname, pathname, search } = URL.canParse(href) ? new URL(href) : {};
      // The site before 2020 named a file by a short address, which WordPress kept as the guid of the file.
      // Some files were lost before WordPress. `oldFiles` has their copy in a web archive, or null for no copy.
      const guid = FIRST_SITE.test(hostname) && /^\/assets\/\d+\/\d+\/\d+/.exec(pathname)?.[0];
      if (guid) return media.find(lookup.byGuid(guid)?.attachmentUrl ?? "")?.publicUrl ?? oldFiles.get(guid);
      if (OLD_SITE.test(hostname) && oldListPath(pathname)) return `${pathname}${search}`;
      // One old link ends with a quotation mark that is not part of the file name.
      return /\/wp-content\/uploads\//.test(href) ? media.find(href.replace(/%22$/, ""))?.publicUrl : undefined;
    },
  };
}

/** The headline as WordPress shows it. */
export const storyTitle = (story) => termLabel(wordpressTypography(story.title));

const nodeText = (node) => node.text ?? (node.content ?? []).map(nodeText).join("");

/** The line in place of a Vimeo player that Vimeo shows only on its own site. */
function vimeoLine(block, linkedVideos) {
  const url = URL.parse((playerUrl(block) || "").replace(/&amp;/g, "&"), "https://vimeo.com");
  const id = url?.hostname === "player.vimeo.com" && url.pathname.split("/")[2];
  if (!linkedVideos.has(id)) return null;
  // An unlisted video opens only with its key.
  const key = url.searchParams.get("h");
  const link = { type: "link", attrs: { href: `https://vimeo.com/${id}${key ? `/${key}` : ""}` } };
  const lines = [
    [
      { type: "text", text: `${linkedVideos.get(id)}: ` },
      { type: "text", text: "Watch on Vimeo", marks: [link] },
    ],
  ];
  if (block.data.caption) lines.push([{ type: "text", text: block.data.caption }]);
  const data = { content: { type: "doc", content: lines.map((content) => ({ type: "paragraph", content })) } };
  return { ...block, type: "prose", data };
}

/** The blocks without their first line of text when it only repeats one of the given lines. */
function withoutRepeatedLine(blocks, lines) {
  const [first, ...rest] = blocks;
  const [line, ...others] = (first?.type === "prose" && first.data.content?.content) || [];
  const text = line && letters(nodeText(line));
  if (!text || !lines.some((repeated) => letters(repeated) === text)) return blocks;
  if (!others.length) return rest;
  return [{ ...first, data: { ...first.data, content: { ...first.data.content, content: others } } }, ...rest];
}

/** The byline as some stories repeat it in their first line: "— Ann Reed, Lee Park and Sam Cole". */
function bylineLine(story, names) {
  const list = (names && storyCredits(story, names)?.credits) || [];
  return list
    .map(({ name }) => name)
    .join(", ")
    .replace(/, ([^,]*)$/, " and $1");
}

// Vimeo adds a line under its player with the title and the account. It goes with the player.
const PLAYER =
  /^<iframe src="?([^"\s>]+)"?[^>]*><\/iframe>(?:\s*<p><a [^>]*>[^<]*<\/a> from <a [^>]*>[^<]*<\/a> on <a [^>]*>Vimeo<\/a>\.<\/p>)?$/;
const playerUrl = ({ type, data }) => (type === "embed" ? data.url : type === "html" && PLAYER.exec(data.html)?.[1]);

/** The parts of a player's address, one of which is the id of what it plays. */
const playerIds = (block) => (playerUrl(block) || "").replace(/%[\da-f]{2}/gi, " ").split(/[^\w-]+/);

/** Whether a block is the player of a video, recording or chart that no longer exists. */
const playsGone = (block, gonePlayers) => playerIds(block).some((id) => gonePlayers.has(id));

// Players in the text that show the same video as the page's own player, which has the PBS number.
// Neither address tells that number.
const SAME_VIDEO = new Map([
  ["Dkl1GdUPcmg", "2315761060"],
  ["9TkJuzPPAVw", "2341046915"],
  ["oxTEZ7pYVsdO7nxUp1r9hA", "2365043087"],
  ["97v24_i2bp3Uhe9y1cHjWA", "2365163695"],
  ["v1LIcZ2-mdm8vCLI_oa-rw", "2365407926"],
  ["6zzg2GVaqedRvD9sn-OkMQ", "2365439302"],
  ["sCiKFhasj6lwW6YAbdUWdg", "2365452675"],
  ["E6FNeacBR3y00COt1zY_HA", "2365452690"],
]);

/** Whether a player in the text repeats the page's own video. */
const repeatsLead = (block, own) => Boolean(own) && playerIds(block).some((id) => SAME_VIDEO.get(id) === own);

/** A chart that NJ Spotlight kept on its own site. All of them are gone, and the converter drops their frames. */
const OLD_CHART =
  /<iframe\b[^>]*\bsrc=["']?((?:https?:)?\/\/(?:www\.)?njspotlight(?:news)?\.(?:org|com)\/static\/[^"'\s>]*)/i;

/** A story whose lost player was all it had says so in one line. A banner and the boxes about its authors are not the story. */
function withLostLine(story, blocks, url) {
  // Every page of a special has its list of parts, so there the line always tells what is missing.
  if (storyVideoUrl(story)) return blocks;
  if (story.postType !== "special" && blocks.some(({ type }) => type !== "bio_card" && type !== "image")) return blocks;
  const kind =
    url === "closed"
      ? "content"
      : /soundcloud/.test(url)
        ? "recording"
        : /infogram|flourish|\/static\//.test(url)
          ? "chart"
          : "video";
  const content = [{ type: "text", text: `This ${kind} is no longer available.` }];
  const data = { content: { type: "doc", content: [{ type: "paragraph", content }] } };
  return [{ id: "lost-player", type: "prose", visible: true, data }, ...blocks];
}

/** A story's Boardwalk blocks and lead media, with the converter's report. */
function convertWithPhotos(
  story,
  { source, lookup, media, links, names, hidesPhoto, gonePlayers = new Set(), linkedVideos = new Map(), tables },
) {
  const options = {
    hidesPhoto,
    permalink: story.permalink,
    sourceRef: { source, postId: story.postId },
    mediaByUrl: {
      get(url) {
        // A photo that links to its own old page has a link of no use, like one to its own file.
        const asset = media.find(lookup.photoAt(url)?.attachmentUrl ?? url);
        return asset?.kind === "image" ? asset.assetId : undefined;
      },
    },
    linkByUrl: links,
    gonePlayers,
  };
  const address = (url) => links.get(url) ?? url;
  const { html, inserts } = storyBodyHtml(story, {
    ...lookup,
    tables,
    imageAsset: (url) => (url ? options.mediaByUrl.get(url) : undefined),
    author: (login) => lookup.author(login, names && bylineName(names, login)),
  });
  const { blocks: converted, report } = converter.convertWordPressStory({
    ...options,
    html,
    inserts: inserts.map(({ type, data }) => {
      if (type === "link_card") return { type, data: { ...data, url: address(data.url) } };
      if (type !== "promotion_playlist") return { type, data };
      return { type, data: { ...data, cards: data.cards.map((card) => ({ ...card, href: address(card.href) })) } };
    }),
  });
  const ordered = (list) => list.map((block, order) => ({ ...block, order }));
  // A player with nothing to play is an empty box.
  const player = converted.find((block) => playsGone(block, gonePlayers));
  const lost = player ? playerUrl(player) : OLD_CHART.exec(story.html)?.[1];
  const shown = converted
    .filter((block) => !playsGone(block, gonePlayers) && !repeatsLead(block, story.meta._coveam_cove_player_id))
    .map((block) => vimeoLine(block, linkedVideos) ?? block);
  const text = withoutRepeatedLine(shown, [storyTitle(story), bylineLine(story, names)].filter(letters));
  // A special always gets the line, and a mere link to a closed service is no reason for it.
  const closed = story.postType !== "special" && report.issues.some(({ code }) => code === "closed_service");
  const url = lost ?? (closed ? "closed" : "");
  const blocks = ordered(url || story.lostVideo ? withLostLine(story, text, url) : text);
  const video = storyVideoUrl(story);
  const attachment = story.featuredAttachmentId && lookup.attachment(story.featuredAttachmentId);
  const featured = attachment ? media.find(attachment.attachmentUrl) : null;
  const image = featured?.kind === "image" ? featured : null;
  if (video) {
    const title = storyTitle(story).slice(0, LEAD_TITLE_MAX);
    const lead = { kind: "embed", data: { url: video, title }, ...(image ? { posterAssetId: image.assetId } : {}) };
    return { blocks, report, leadMedia: isPostLeadMedia(lead, false) ? lead : null };
  }
  if (!image) return { blocks, report, leadMedia: null };
  // WordPress stories often repeat the featured photo in the body, with its caption. The
  // Post shows that photo once, as the lead. A lead has no link, so a linked photo stays.
  // The page leaves a small lead out, so its copy in the body stays too.
  const wide = !(image.width < ARCHIVE_LEAD_MIN_WIDTH);
  const isLead = ({ type, data }) => type === "image" && data.assetId === image.assetId && !data.href;
  const repeated = wide ? blocks.find(isLead) : undefined;
  const recorded = termLabel(wordpressTypography(image.description));
  const body = blocks.filter((block) => block !== repeated);
  const rest = wide
    ? withoutRepeatedLine(body, [recorded, image.credit, `${recorded} ${image.credit}`].filter(letters))
    : body;
  const useRecorded = (!repeated || rest !== body) && !isFileLabel(recorded, attachment);
  const alt = (repeated?.data.alt || termLabel(image.altText)).slice(0, LEAD_ALT_MAX);
  // An opening photo cannot hold a longer caption. The photo in the text can, so it stays there.
  if (repeated?.data.caption?.length > LEAD_CAPTION_MAX) return { blocks, report, leadMedia: null };
  const caption = wholeSentences(repeated?.data.caption || (useRecorded ? recorded : ""), LEAD_CAPTION_MAX);
  const lead = {
    kind: "image",
    data: { assetId: image.assetId, alt, ...(alt ? {} : { altDecorative: true }), ...(caption ? { caption } : {}) },
  };
  if (!isPostLeadMedia(lead, false)) return { blocks, report, leadMedia: null };
  return {
    blocks: ordered(rest),
    report,
    leadMedia: lead,
  };
}

const PICTURE_FILE = /\/cms-media\/[^?#]+\.(?:gif|jpe?g|png|webp)$/i;

/** Text without links to our picture files. Links to pictures on other sites stay. The words stay. */
function withoutPictureLinks(node) {
  const { marks, content } = node;
  return {
    ...node,
    ...(marks && { marks: marks.filter(({ type, attrs }) => type !== "link" || !PICTURE_FILE.test(attrs.href)) }),
    ...(content && { content: content.map(withoutPictureLinks) }),
  };
}

/**
 * A story's text and opening media. An article before 2020 keeps only the pictures in `keptPhotos`,
 * the maps that NJ Spotlight made, and none of those is in a gallery. A caption goes with its picture.
 */
export function convertStory(story, { keptPhotos = [], ...context }) {
  if (!hidesPhotos(story)) return convertWithPhotos(story, context);
  const kept = new Set(keptPhotos.map((postId) => archiveMediaAssetId(context.source, postId)));
  const converted = convertWithPhotos(story, { ...context, hidesPhoto: (assetId) => !kept.has(assetId) });
  const lead = converted.leadMedia;
  return {
    ...converted,
    blocks: converted.blocks
      .filter(({ type, data }) => type !== "image_gallery" && (type !== "image" || kept.has(data.assetId)))
      .map((block, order) => ({
        ...block,
        order,
        ...(block.type === "prose" && { data: { ...block.data, content: withoutPictureLinks(block.data.content) } }),
      })),
    // A player keeps its still.
    leadMedia: lead?.kind === "embed" || kept.has(lead?.data.assetId) ? lead : null,
  };
}

/**
 * The summary under the headline. WordPress makes an excerpt from the first lines of a story
 * that has no summary, and its page does not show it. Lists and search still can.
 */
function storyLead(story, blocks) {
  const summary = storySummary(story);
  const text = blocks[0]?.type === "prose" ? letters(nodeText(blocks[0].data.content)) : "";
  const cut = !story.meta.njspotlight_subhead && summary && text.startsWith(letters(summary));
  return cut ? { summary: "", excerpt: summary } : { summary };
}

/**
 * The title and description that editors wrote for search results. WordPress puts the name of the
 * site after the title, as our page does, and fills in the words between "%%". A text that only
 * repeats the headline or the summary is left out, because the page then uses those.
 */
function searchText(story) {
  const headline = storyTitle(story);
  const summary = storySummary(story);
  const text = (value = "") => plainHtml(wordpressTypography(value.replace(/%%[a-z_-]+%%/g, " ")));
  const title = text(
    story.meta._yoast_wpseo_title
      ?.replace(/%%sitename%%/g, "NJ Spotlight News")
      .replace(/%%(?:page|sep)%%/g, " ")
      .replace(/(?:\s*[|–—-])?\s*NJ Spotlight News\s*$/i, "")
      .replace(/%%title%%/g, () => headline),
  ).replace(/\s*[|–—-]$/, "");
  const description = text(story.meta._yoast_wpseo_metadesc?.replace(/%%excerpt%%/g, () => summary));
  const seo = {
    ...(title && title !== headline ? { title } : {}),
    ...(description && description !== summary ? { description } : {}),
  };
  return Object.keys(seo).length ? { seo } : {};
}

function issueCounts(report) {
  const counts = {};
  for (const issue of report.issues ?? []) counts[issue.code] = (counts[issue.code] ?? 0) + 1;
  return counts;
}

/** The stories that editors chose to show with this one. WordPress saved a PHP list of their ids. */
function relatedStories(story, source) {
  const ids = [...(story.meta.related_features ?? "").matchAll(/s:\d+:"(\d+)"/g)].map(([, id]) => id);
  const related = [...new Set(ids)].filter((id) => id !== String(story.postId)).slice(0, RELATED_POSTS_MAX);
  return related.length ? { relatedPostIds: related.map((id) => archivePostId(source, id)) } : {};
}

/**
 * @returns {{ post: object, record: object } | { error: string }}
 */
export function archiveDraft(story, context) {
  const { source, terms, names, slug, now } = context;
  const id = archivePostId(source, story.postId);
  const credits = storyCredits(story, names);
  if (!credits) return { error: "unresolved-byline" };
  if (!credits.ok) return { error: "invalid-credits" };
  const { blocks, report, leadMedia } = convertStory(story, context);
  // Past its limits the converter returns no text at all.
  if (report.issues.some(({ code }) => ["body_limit", "post_block_limit"].includes(code)))
    return { error: "body-limit" };
  const post = {
    id,
    type: "post",
    status: "draft",
    version: 1,
    contentVersion: 1,
    title: storyTitle(story),
    slug,
    previousSlugs: [],
    locale: "en",
    publishAt: now,
    createdAt: now,
    createdBy: IMPORT_ACTOR,
    updatedAt: now,
    updatedBy: IMPORT_ACTOR,
    // Staff choose the section when they review the draft (#1403 serves Spotlight posts).
    unassignedDraft: true,
    ...storyLead(story, blocks),
    ...terms(story),
    credits: credits.credits,
    spotlightNews: true,
    // The original station-local day, which the public page shows and sorts by.
    date: story.postDate?.slice(0, 10) ?? "",
    ...(leadMedia ? { leadMedia } : {}),
    ...relatedStories(story, source),
    ...searchText(story),
    blocks,
  };
  // Firestore refuses a document over its size or nesting limit, and the refusal would
  // stop every rerun at the same story. The budget's reserve also covers the history
  // row, which holds this Post one level down plus a few fixed fields.
  if (firestoreDocumentBytes(post, `cmsPosts/${id}`) > DOCUMENT_SIZE_BUDGET_BYTES) return { error: "draft-size-limit" };
  if (!fitsFirestoreDepth({ after: post })) return { error: "draft-depth-limit" };
  if (unsupportedContentFields("cmsPosts", "post", post).length) return { error: "unsupported-field" };
  if (validateContentFieldValues("cmsPosts", "post", post, { complete: false })) return { error: "invalid-draft" };
  const parsed = parseBlocks(blocks, { complete: false });
  if (!parsed.ok || validateSection("post", parsed.blocks) || blockContentError(parsed.blocks, { complete: false })) {
    return { error: "invalid-blocks" };
  }
  // What the Post has no field for stays with the import record.
  const record = {
    formatVersion: 1,
    postId: id,
    sourceRef: { source, postId: story.postId },
    postType: story.postType,
    sourceStatus: story.sourceStatus,
    permalink: story.permalink,
    wordpressSlug: story.slug,
    slug,
    postDate: story.postDate,
    postDateUtc: story.postDateUtc,
    featuredAttachmentId: story.featuredAttachmentId,
    legacyPath: story.guid.startsWith("/") ? story.guid : null,
    originalByline: story.meta.spotlight_original_byline ?? null,
    sourceRevision: story.revision,
    conversion: { status: report.status, issues: issueCounts(report) },
    importedAt: now,
    importedBy: IMPORT_ACTOR,
  };
  return { post, record };
}
