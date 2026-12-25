// The NJ Spotlight theme builds part of a story page from shortcodes and post metadata.
// This module writes those parts into the body HTML, so the block converter sees what a
// reader of the WordPress page saw. A shortcode with no source here stays in the body and
// the converter reports it.

import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { parseFragment } = require("parse5");
const { apResultsLayoutSrc, embedPlayer } = require("../../functions/lib/embed-player.js");
const { mediaFrame } = require("../../functions/lib/media-frame.js");
const { archiveAuthorSlug } = require("../../functions/lib/archive-authors-contract.js");
const { SECTION_BLOCK_MAX } = require("../../functions/lib/editor-section-contract.js");
const { wordpressTypography } = require("../../functions/wordpress-typography.js");

const HTML_BLOCK_MAX = 50_000;
const ROW_CARDS_MAX = 12;
const LINK_SUMMARY_MAX = 500;
// Advertising, sharing, search and tracking slots of the WordPress page, and names that
// no plugin registers. They hold no story content. The list for "toc" comes after the text of a special.
const DROPPED = "inline-support|subscribe|share|search|ad|spotlight-ad-\\d+|propublica|inbar-end|related|mc-survey|toc";
const AP_FRAME =
  /^(<iframe\b[^>]*>\s*<\/iframe>)\s*<script\b[^>]*"https:\/\/interactives\.apelections\.org\/[^>]*>\s*<\/script>$/i;
const ACTIVE_MARKUP = /<(?:script|iframe|style|object|embed|form|svg|canvas|audio|video)\b/i;

const escape = (value) =>
  value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export function plainHtml(html) {
  const text = (node) => (node.nodeName === "#text" ? node.value : (node.childNodes ?? []).map(text).join(""));
  return text(parseFragment(html ?? ""))
    .replace(/\s+/g, " ")
    .trim();
}

function attributes(source) {
  const result = {};
  for (const [, name, double, single, bare] of source.matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+))/g)) {
    result[name.toLowerCase()] = plainHtml(double ?? single ?? bare);
  }
  return result;
}

// `[[name]]` is literal text in WordPress.
const opening = (name) => `(?<!\\[)\\[(?:${name})((?:\\s(?:"[^"]*"|'[^']*'|[^\\]"'])*)?)\\]`;

/** Paragraphs for text that WordPress stores with blank lines between them. */
const blankLineParagraphs = (source) =>
  source
    .split(/<!--[\s\S]*?-->|\r?\n\s*\r?\n/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) =>
      /^<\/?(?:p|h[1-6]|ul|ol|li|div|figure|blockquote|table|iframe)\b/i.test(part)
        ? part
        : `<p>${part.replace(/\r?\n/g, "<br>")}</p>`,
    )
    .join("\n");

/** Replace `[name ...]body[/name]` when `paired`, else each `[name ...]`. */
function replaceShortcode(html, name, paired, render) {
  const pattern = new RegExp(paired ? `${opening(name)}([\\s\\S]*?)\\[/(?:${name})\\]` : opening(name), "gi");
  return html.replace(pattern, (match, args = "", body) => render(attributes(args), body, args) ?? match);
}

/** The players of old YouTube codes. */
const youtubePlayers = (html) =>
  replaceShortcode(html, "youtube", false, ({ src }) => {
    const [id] = /^[\w-]{11}(?=#!$|$)/.exec(src ?? "") ?? [];
    return id ? `<iframe src="https://www.youtube.com/embed/${id}"></iframe>` : null;
  });

export const letters = (text) => (text ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** Many photo records hold a file label ("essayHighlands", "Lobbying 2016 table") as their caption. */
export function isFileLabel(caption, { title, attachmentUrl }) {
  const file = attachmentUrl
    .split("/")
    .pop()
    .replace(/\.\w+$/, "");
  return (
    [title, file].some((name) => letters(name) === letters(caption)) &&
    /^\p{Ll}|_|(?:^|\s)\d|\p{L}\d{3}/u.test(caption) &&
    !/[,;]/.test(caption)
  );
}

/** The caption of a photo record, unless it is only a file label. */
function recordedCaption(attachment) {
  const caption = plainHtml(attachment.excerpt);
  return isFileLabel(caption, attachment) ? "" : caption;
}

function figure(attachment, caption = recordedCaption(attachment), size = "") {
  const alt = attachment.meta._wp_attachment_image_alt ?? "";
  return `<figure><img src="${escape(attachment.attachmentUrl)}" alt="${escape(alt)}"${size && ` class="${size}"`}>${
    caption ? `<figcaption>${escape(caption)}</figcaption>` : ""
  }</figure>`;
}

/**
 * Articles before 2020 show no photo or illustration. Videos and their stills stay as they are.
 */
const PHOTOS_FROM = "2020-01-01";
export const hidesPhotos = (story) => !isVideo(story) && story.postDate < PHOTOS_FROM;

/** A video entry whose player is gone is an article: the page shows its text. */
const isVideo = (story) => story.postType === "njt_video" && Boolean(storyVideoUrl(story));

/** The player a WordPress video entry shows: the public YouTube copy first, then PBS. */
export function storyVideoUrl({ postType, meta }) {
  // Many candidate profiles have the number of a video that PBS never published.
  if (postType === "in-the-seat" && meta._coveam_covestatus !== "available") return null;
  const youtube = meta._coveam_youtube_id;
  if (/^[\w-]{11}$/.test(youtube ?? "") && ["public", "unlisted", undefined].includes(meta._coveam_youtubestatus)) {
    return `https://www.youtube.com/watch?v=${youtube}`;
  }
  const pbs = meta._coveam_cove_player_id;
  return /^\d+$/.test(pbs ?? "") ? `https://player.pbs.org/widget/partnerplayer/${pbs}/` : null;
}

/**
 * The district, chamber and party of a candidate for the elections of 2019, or null when the record
 * has no district or no party. A district is "24", or "1-Senate".
 */
export function candidacy({ taxonomy }) {
  const label = (name) => taxonomy.find((term) => term.taxonomy === name)?.label;
  const party = label("political-party");
  const [number, senate] = label("district")?.split("-") ?? [];
  return number && party ? { number, chamber: senate ? "State Senate" : "General Assembly", party } : null;
}

/** The facts that the page of a candidate shows above the text. */
function candidateFacts(story) {
  if (story.postType !== "in-the-seat") return "";
  const { number, chamber, party } = candidacy(story);
  return Object.entries({ District: number, "Political party": party, Election: `${chamber}, November 5, 2019` })
    .map(([name, value]) => `<p><strong>${name}:</strong> ${escape(value)}</p>`)
    .join("");
}

/** The special that a part belongs to. Readers may not see anything of one that was never published. */
export function publishedSpecial(story, find) {
  const special = story.postType === "special" ? find(story.parentPostId) : null;
  return special?.sourceStatus === "publish" ? special : null;
}

/** The list of the parts of a special, which each of its pages shows. */
function specialContents(story, lookup) {
  if (story.postType !== "special") return "";
  const special = publishedSpecial(story, lookup.story) ?? story;
  const parts = lookup.parts(special.postId);
  if (!parts.length) return "";
  const pages = (special === story ? parts : [special, ...parts]).map(({ postId, permalink, title }) =>
    postId === story.postId ? `<li>${title}</li>` : `<li><a href="${escape(permalink)}">${title}</a></li>`,
  );
  return `<h3>Table of contents</h3>\n\n<ul>${pages.join("")}</ul>`;
}

/** The summary under the headline: the WordPress dek, or the excerpt when it has none. */
export function storySummary(story) {
  return (
    plainHtml(wordpressTypography(story.meta.njspotlight_subhead ?? "")) ||
    plainHtml(wordpressTypography(story.excerpt ?? ""))
  );
}

export const inCategory = (story, slug) =>
  story.taxonomy.some((term) => term.taxonomy === "category" && term.slug === slug);

/** The text up to the last sentence that fits. */
export const wholeSentences = (text, max) =>
  text.length <= max ? text : (/^[\s\S]*[.!?]["”’)]*(?=\s)/.exec(text.slice(0, max + 1))?.[0] ?? text.slice(0, max));

/**
 * The boxes under a story: each author's photo, position and biography. WordPress shows one
 * for a profile with the setting on, and for opinion writers unless it is off.
 */
function authorCards(story, lookup) {
  const cards = new Map();
  for (const { taxonomy, slug } of story.taxonomy) {
    const author = taxonomy === "author" ? lookup.author(slug.replace(/^cap-/, "")) : null;
    const { allow_guest_author_bio: setting, _thumbnail_id: photoId, ...meta } = author?.meta ?? {};
    const biography = plainHtml(wordpressTypography(meta["cap-description"] ?? ""));
    if (!biography || !(setting === "1" || (setting !== "0" && inCategory(story, "opinion")))) continue;
    const assetId = photoId && lookup.imageAsset(lookup.attachment(photoId)?.attachmentUrl);
    const name = plainHtml(author.displayName);
    const page = archiveAuthorSlug(name);
    const old = new URL(`/author/${encodeURIComponent(author.login)}/`, story.permalink).href;
    cards.set(author.login, {
      profileId: author.login.replace(/[^\w-]/g, "-").slice(0, 120),
      kind: "person",
      name,
      role: (plainHtml(meta["cap-title"]) || "Author").slice(0, 180),
      summary: wholeSentences(biography, 600),
      // An organization has no author page, so its source stays the page on the old site.
      ...(page
        ? { sourceUrl: `https://njpbs.org/authors/${page}/`, sourceLabel: `All stories by ${name}`.slice(0, 120) }
        : { sourceUrl: old.replace(/^http:/, "https:"), sourceLabel: "NJ Spotlight News" }),
      ...(assetId ? { image: { assetId, alt: name } } : {}),
    });
  }
  return [...cards.values()];
}

/** The scripts of Infogram and Flourish show an empty box in the sandboxed HTML block. Their frames show the same chart. */
function chartFrames(html) {
  // Infogram's old address leads to the same charts.
  return html
    .replace(/(?:https?:)?\/\/e\.infogr\.am\//g, "https://e.infogram.com/")
    .replace(
      /<div class="infogram-embed"([^>]*)>\s*<\/div>\s*(?:<script>[^<]*InfogramEmbeds[\s\S]*?<\/script>)?/g,
      (match, attributes) => {
        const id = /data-id="([\w-]+)"/.exec(attributes)?.[1];
        const title = /data-title="([^"]*)"/.exec(attributes)?.[1] || "Infogram chart";
        return id
          ? `<iframe src="https://e.infogram.com/${id}?src=embed" height="550" title="${title}"></iframe>`
          : match;
      },
    )
    .replace(
      /<div class="flourish-embed[^>]*\bdata-src="((?:visualisation|story)\/\d+)"[^>]*>(?:(?!<\/?div\b)[\s\S])*<\/div>(?:\s*<div class="flourish-fallback"[\s\S]*?<\/div>)?/g,
      (match, id) =>
        `<iframe src="https://flo.uri.sh/${id}/embed" width="100%" height="600" style="border:0" title="Chart"></iframe>`,
    );
}

/**
 * The frame of an old Tableau chart. Its code draws the chart with a script. The code names a workbook and
 * its sheet in "name", or "shared" and an id in "path".
 */
const tableauFrames = (html) =>
  html.replace(
    /<div class='tableauPlaceholder'(?:(?!<\/object>)[\s\S])*?<param\s+name='(name|path)'\s+value='([^']+)'[\s\S]*?<\/object>\s*<\/div>/g,
    (code, kind, chart) =>
      `<iframe src="https://public.tableau.com/${kind === "name" ? "views/" : ""}${chart}"></iframe>`,
  );

/** The videos and recordings of old Flash codes, which browsers no longer run. */
const flashPlayers = (html) =>
  html
    // The line under a PBS player links to a page that is gone.
    .replace(
      /<object\b[^>]*>(?:(?!<\/object>)[\s\S])*?PBSPlayer\.swf[\s\S]*?\bvideo=(\d+)[\s\S]*?<\/object>(?:\s*<p\b[^>]*>Watch <a\b[\s\S]*?<\/p>)?/g,
      '<iframe src="https://player.pbs.org/widget/partnerplayer/$1/"></iframe>',
    )
    .replace(
      /<object\b[^>]*>(?:(?!<\/object>)[\s\S])*?youtube\.com\/v\/([\w-]{11})[\s\S]*?<\/object>/g,
      '<iframe src="https://www.youtube.com/embed/$1"></iframe>',
    )
    .replace(
      /<embed\b[^>]*%3Fdownload%3Dhttp%3A(\/\/[^"&]+\.mp3)[^>]*>(?:\s*<\/embed>)?/g,
      '<audio src="https:$1"></audio>',
    );

/** WNYC's player finds a recording by its number only in the newer form of its address. */
const wnycPlayers = (html) =>
  html.replace(
    /(wnyc\.org\/widgets\/ondemand_player\/)(?:wnyc\/)?#file=[^"';]*%2Faudio%2Fxspf%2F(\d+)%2F[^"']*/g,
    "$1wnyc/#file=/audio/json/$2/&amp;share=1",
  );

/** The old codes of charts and players, each as a frame of what it showed. */
const oldFrames = (html) => wnycPlayers(flashPlayers(tableauFrames(chartFrames(html))));

const frame = (src, height, title) =>
  `<iframe src="${escape(src)}" height="${height}" title="${escape(title)}"></iframe>`;

const line = (text) => plainHtml(wordpressTypography(text ?? ""));
const heading = (text) => (line(text) ? `<h3>${escape(line(text))}</h3>` : "");

const linkCard = (title, url, summary) => ({
  title,
  url,
  ...(summary ? { summary: wholeSentences(summary, LINK_SUMMARY_MAX) } : {}),
});

/** The theme's own blocks. They keep their text and media in the block comment, not in the body. */
function themeBlocks(html, { lookup, insert, linkedCard, storyCard }) {
  let cards = 0;
  const blockImage = (id, size) => {
    const attachment = id && lookup.attachment(String(id));
    if (attachment?.attachmentUrl) return figure(attachment, undefined, size);
    // The converter reports an image with no file.
    return id ? `<img src="missing-${escape(String(id))}">` : "";
  };
  const blocks = {
    // WordPress opens the answer on a click.
    "spotlight-details-summary": ({ title, subtitle, display_image: shown, image, content }) => [
      heading(title),
      line(subtitle) && `<p><strong>${escape(line(subtitle))}</strong></p>`,
      shown === "1" && blockImage(image, "size-medium"),
      blankLineParagraphs(content ?? ""),
    ],
    "spotlight-content-sidebar": ({ title, image, image_is_icon: icon, content, button }) => [
      heading(title),
      blockImage(image, icon === "1" ? "size-medium" : ""),
      blankLineParagraphs(content ?? ""),
      button?.url && `<p><a href="${escape(button.url)}">${escape(line(button.title) || "Read more")}</a></p>`,
    ],
    "wnet-content-card": ({ title, content, eyebrow, meta: note, image, link }) =>
      link?.url &&
      line(title) && [
        linkedCard({
          itemId: `card-${++cards}`,
          title: line(title),
          summary: [eyebrow, content, note].map(line).filter(Boolean).join(" · "),
          url: link.url,
          photo: image && lookup.attachment(String(image)),
        }),
      ],
    "local-embed": ({ block_url: url, title }) => {
      const target = lookup.byPermalink(url);
      return target?.sourceStatus === "publish" && [storyCard(target, line(title))];
    },
    "wnet-infogram": ({ infogram_id: id, title, caption }) =>
      /^[\w-]+$/.test(id ?? "") && [
        frame(`https://e.infogram.com/${id}?src=embed`, 550, line(title) || "Infogram chart"),
        caption && `<p>${caption}</p>`,
      ],
    "media-manager": ({ media_manager_id: id, media_manager_caption: caption }) =>
      /^\d+$/.test(id ?? "") && [
        `<iframe src="https://player.pbs.org/widget/partnerplayer/${id}/"></iframe>`,
        caption && `<p>${caption}</p>`,
      ],
    "spotlight-audio": ({ title, caption, audio_file: file }) =>
      /^https:\/\//.test(file ?? "") && [
        heading(title),
        insert("html", { html: `<audio controls src="${escape(file)}"></audio>`, title: line(title) || "Audio" }),
        caption && `<p>${caption}</p>`,
      ],
  };
  return (
    html
      // The converter reports a block with no source here.
      .replace(/<!--\s*wp:acf\/([\w-]+)\s+(\{[\s\S]*?\})\s*\/-->/g, (match, name, attrs) => {
        let data;
        try {
          data = JSON.parse(attrs).data ?? {};
        } catch {
          return match;
        }
        const parts = blocks[name]?.(data);
        return parts ? parts.filter(Boolean).join("\n\n") : match;
      })
  );
}

/** The data of the old search tables is not in the export. A table that the list does not name stays out. */
const dataTables = (html, { tables }, insert) =>
  replaceShortcode(html, "datatable", false, ({ slug }) => {
    const table = tables?.get(letters(slug));
    return table ? `\n\n${insert("data_table", { ...table, source: "", sourceHref: "" })}\n\n` : null;
  });

const wordSet = (text) =>
  new Set(
    plainHtml(text)
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu),
  );

/** Whether a line of a cover says what the title or the summary above the story says, often in other words. */
function repeatsHeader(story, text) {
  const words = [...wordSet(text)];
  return [story.title, storySummary(story)].some((line) => {
    const shown = wordSet(line);
    // Two or three words in common say nothing.
    if (words.length < 5) return letters(text) === letters(plainHtml(line));
    return words.filter((word) => shown.has(word)).length >= words.length * 0.6;
  });
}

/**
 * @param story An interchange story row.
 * @param lookup Finds other rows: `story(postId)`, `attachment(postId)`, `byGuid(guid)`
 *   `byPermalink(url)` and `children(postId)`, the image attachments of a story.
 * @returns {{ html: string, inserts: { type: string, data: object }[] }} `inserts` are the
 *   blocks that `<!--archive-block:n-->` comments stand for.
 */
export function storyBodyHtml(story, lookup) {
  const { meta } = story;
  const inserts = [];
  const insert = (type, data) => `<!--archive-block:${inserts.push({ type, data }) - 1}-->`;

  function customHtml(source) {
    // Our pages size AP results themselves. AP's script beside other markup sends the block to the converter.
    const html = source.trim().replace(AP_FRAME, "$1");
    // Styles alone show nothing, and they do not reach the page from inside the block.
    if (/^(?:<style\b[^>]*>[^<]*<\/style>\s*)*$/i.test(html)) return "";
    // The live blog 24liveblog loads with a script, which the sandboxed block refuses.
    if (/ id="24lb_thread"/.test(html)) return "";
    if (!ACTIVE_MARKUP.test(html)) return html;
    const lone = /^<iframe\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>\s*<\/iframe>$/i.exec(html);
    if (lone && (embedPlayer(lone[1], false) || apResultsLayoutSrc(lone[1]) || mediaFrame(lone[1]))) return html;
    return html.length <= HTML_BLOCK_MAX ? insert("html", { html, title: "Embedded content" }) : null;
  }
  const sidebar = (id, title) => {
    const links = meta[`njspotlight_sidebar_${id}`];
    return links ? `\n\n<h3>${escape(title || "Related links")}</h3>\n\n${links}\n\n` : null;
  };
  // An asset address can have spaces around it and a download name after it.
  const legacyAsset = (asset) => lookup.byGuid((asset ?? "").trim().replace(/\?.*$/, ""));
  const legacyImage = (asset, size) => {
    const attachment = legacyAsset(asset);
    return attachment?.attachmentUrl ? figure(attachment, undefined, size) : null;
  };
  // The converter reports an image with no file, so the story goes to review.
  const oldImage = (asset, size) => legacyImage(asset, size) ?? `<img src="${escape(asset.trim())}">`;
  const storyLink = (target) =>
    target?.kind === "story" && target.sourceStatus === "publish"
      ? `<a href="${escape(target.permalink)}">${target.title}</a>`
      : null;

  /** One card of a row, or a link card when there is no photo or no text to show with it. */
  const linkedCard = ({ itemId, title, summary, url, photo }) => {
    const imageAssetId = photo && lookup.imageAsset(photo.attachmentUrl);
    if (!imageAssetId || !summary) return insert("link_card", linkCard(title, url, summary));
    return insert("promotion_playlist", {
      title: "Related stories",
      placement: "before_more",
      presentation: "grid",
      cards: [{ itemId, title, summary, imageAssetId, alt: "", altDecorative: true, href: url }],
    });
  };
  const storyCard = (target, title) =>
    linkedCard({
      itemId: `story-${target.postId}`,
      title: title || plainHtml(wordpressTypography(target.title)),
      summary: target.taxonomy
        .filter(({ taxonomy }) => taxonomy === "category")
        .map(({ label }) => plainHtml(label))
        .join(", "),
      url: target.permalink,
      photo: !hidesPhotos(target) && target.featuredAttachmentId && lookup.attachment(target.featuredAttachmentId),
    });
  let html = oldFrames(dataTables(themeBlocks(story.html, { lookup, insert, linkedCard, storyCard }), lookup, insert))
    .replace(/<!--\s*wp:html\b[^>]*-->([\s\S]*?)<!--\s*\/wp:html\s*-->/gi, (match, body) =>
      /^\s*\[[^\]]+\]\s*$/.test(body) ? body : (customHtml(body) ?? match),
    )
    .replace(/<!--\s*\/?wp:shortcode\b[^>]*-->/gi, "")
    .replaceAll("[sidebar:1]", '[spotlight-sidebar id="1"]')
    // A cover shows its photo behind its text, and can play a silent video there.
    .replace(/<!--\s*wp:cover\b[^>]*-->([\s\S]*?)<!--\s*\/wp:cover\s*-->/gi, (match, cover) =>
      cover
        .replace(/<video\b[^>]*\bwp-block-cover__video-background\b[^>]*>(?:\s*<\/video>)?/gi, "")
        .replace(
          /<div\b[^>]*\bwp-block-cover__image-background\b[^>]*background-image:url\(([^)]+)\)[^>]*><\/div>/gi,
          (div, url) => `<figure><img src="${url}"></figure>`,
        )
        .replace(/<(h[1-6]|p)\b[^>]*>([\s\S]*?)<\/\1>/gi, (line, tag, text) =>
          !/<(?:a|img|iframe|audio|video|object|embed)\b/i.test(text) && repeatsHeader(story, plainHtml(text))
            ? ""
            : line,
        ),
    );

  const sidebarPlaced = /\[spotlight-sidebar\s[^\]]*id=["']1["']/i.test(html);
  html = replaceShortcode(html, "caption|wp_caption", true, (args, body) => {
    const image = /(?:<a\b[^>]*>\s*)?<img\b[^>]*>(?:\s*<\/a>)?/i.exec(body);
    if (!image) return null;
    const rest = body.slice(image.index + image[0].length).trim();
    const caption = /<a\s/i.test(rest) ? rest : escape(plainHtml(rest) || args.caption || "");
    return `<figure>${image[0]}${caption ? `<figcaption>${caption}</figcaption>` : ""}</figure>`;
  });
  html = replaceShortcode(html, "article-box", true, (args, body) =>
    [args.title ? `<h3>${escape(args.title)}</h3>` : "", body, ""].join("\n\n"),
  );
  html = replaceShortcode(
    html,
    "pullquote",
    true,
    (args, body) => `<blockquote>${body.trim()}${args.credit ? `<p>— ${escape(args.credit)}</p>` : ""}</blockquote>`,
  );
  html = replaceShortcode(html, "embed", true, (args, body) => `<iframe src="${escape(plainHtml(body))}"></iframe>`);
  // The theme shows these photos in WordPress's medium size, beside the text.
  html = replaceShortcode(html, "spotlight-img|spotlight-thumb", false, ({ asset }) =>
    legacyImage(asset, "size-medium"),
  );
  html = replaceShortcode(html, "spotlight-asset", false, ({ asset, title }) => {
    const url = legacyAsset(asset)?.attachmentUrl;
    return url ? `<a href="${escape(url)}">${escape(title || url)}</a>` : null;
  });
  html = replaceShortcode(html, "spotlight-story", false, ({ path }) => storyLink(lookup.byGuid(path)));
  html = replaceShortcode(html, "spotlight-sidebar", false, ({ id, title }) => sidebar(id, title));
  html = replaceShortcode(html, "link", false, (args, body, raw) => {
    const [, url, label] = /^\s*["']?(https?:\/\/[^|"']+)\|([^"']+)["']?\s*$/.exec(raw) ?? [];
    return url ? `<a href="${escape(url)}">${escape(plainHtml(label))}</a>` : null;
  });
  html = replaceShortcode(html, "story", false, ({ id, title }) => {
    const target = lookup.story(id);
    if (!target) return null;
    // WordPress shows nothing for a story that is not published.
    if (target.sourceStatus !== "publish") return "";
    return storyCard(target, title);
  });
  // Neighboring stories share one row of cards.
  let rows = 0;
  html = html.replace(/<!--archive-block:\d+-->(?:\s*<!--archive-block:\d+-->)*/g, (run) => {
    const kept = [];
    for (const [marker, index] of run.matchAll(/<!--archive-block:(\d+)-->/g)) {
      const { type, data } = inserts[index];
      const row = kept.at(-1)?.type === type && type === "promotion_playlist" ? kept.at(-1).data.cards : null;
      if (!row || row.length === ROW_CARDS_MAX) kept.push({ marker, type, data });
      else if (!row.some(({ itemId }) => itemId === data.cards[0].itemId)) row.push(...data.cards);
    }
    return kept
      .map(({ marker, type, data }) =>
        type === "promotion_playlist" && ++rows > SECTION_BLOCK_MAX.post.promotion_playlist
          ? data.cards
              .map(({ title, href, summary }) => insert("link_card", linkCard(title, href, summary)))
              .join("\n\n")
          : marker,
      )
      .join("\n\n");
  });
  html = replaceShortcode(html, "custom_html", false, ({ id }) =>
    customHtml(oldFrames(meta[`_custom_html_embed_${Number(id) - 1}_html`] ?? "")),
  );
  html = replaceShortcode(html, "wnet-cove|cove", false, ({ id, episodemediaid = id }) => {
    if (!/^\d+$/.test(episodemediaid ?? "")) return null;
    // The page's own player already shows this video.
    if (episodemediaid === meta._coveam_cove_player_id) return "";
    return `<iframe src="https://player.pbs.org/widget/partnerplayer/${episodemediaid}/"></iframe>`;
  });
  html = replaceShortcode(html, "infogram", false, ({ id, title }) =>
    /^[\w-]+$/.test(id ?? "") ? frame(`https://e.infogram.com/${id}?src=embed`, 550, title || "Infogram chart") : null,
  );
  html = replaceShortcode(html, "pdf", false, ({ src }) =>
    /^https?:\/\//.test(src ?? "") ? `<p><a href="${escape(src)}">View the PDF</a></p>` : null,
  );
  const gallery = (images) => {
    return images.length && images.every((image) => image?.attachmentUrl)
      ? `<figure class="wp-block-gallery">${images.map((image) => figure(image)).join("")}</figure>`
      : null;
  };
  // Codes from the site before WordPress. Its pages show them as text.
  html = html
    .replace(
      /(?<!\[)\[gallery:([^\]]+)\]/g,
      (match, assets) =>
        `<figure class="wp-block-gallery">${assets
          .split("|")
          .map((asset) => oldImage(asset))
          .join("")}</figure>`,
    )
    .replace(/(?<!\[)\[img-(narrow|wide):([^\]]+)\]/g, (match, size, asset) =>
      oldImage(asset, size === "narrow" ? "size-medium" : ""),
    )
    .replace(/(?<!\[)\[audio:(https?:[^\]\s]+)\]/g, (match, url) => `<audio src="${escape(url)}"></audio>`)
    .replace(
      /(?<!\[)\[link:\s*(https?:[^\]|\s]+)\|([^\]]+)\]/g,
      (match, url, label) => `<a href="${escape(url)}">${label.trim()}</a>`,
    );
  html = replaceShortcode(html, "gallery", false, ({ ids }) =>
    gallery(ids ? ids.split(",").map((id) => lookup.attachment(id.trim())) : lookup.children(story.postId)),
  );
  html = replaceShortcode(html, DROPPED, false, () => "");

  // The theme adds these parts around the body.
  const before = [];
  const after = [];
  if (/^\d+$/.test(meta.soundcloud_track_id ?? "")) {
    const track = encodeURIComponent(`https://api.soundcloud.com/tracks/${meta.soundcloud_track_id}`);
    before.push(frame(`https://w.soundcloud.com/player/?url=${track}`, 166, "SoundCloud audio player"));
  }
  if (/^https:\/\//i.test(meta.podcast_iframe_url ?? "")) {
    before.push(frame(meta.podcast_iframe_url, 175, "Podcast player"));
  }
  if (story.postType === "post" && !sidebarPlaced) after.push(sidebar("1") ?? "");
  if (/^https?:\/\//.test(meta.njspotlight_audio ?? "")) {
    const src = escape(meta.njspotlight_audio.replace(/^http:/, "https:"));
    after.push(insert("html", { html: `<audio controls src="${src}"></audio>`, title: "Story audio" }));
  }
  if (meta.podcast_credits) after.push(`<h2>Credits</h2>\n\n${meta.podcast_credits}`);
  const transcript = meta.podcast_transcript || (story.postType === "in-the-seat" && meta.transcript);
  if (transcript) after.push(`<h2>Transcript</h2>\n\n${transcript}`);
  for (const card of authorCards(story, lookup)) after.push(insert("bio_card", card));
  const parts = [...before, candidateFacts(story), html, ...after, specialContents(story, lookup)];
  return { html: wordpressTypography(youtubePlayers(parts.filter(Boolean).join("\n\n"))), inserts };
}
