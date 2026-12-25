"use strict";

const { createHash } = require("node:crypto");
const { parseFragment } = require("parse5");
const { EMBED_HEIGHT_LIMITS } = require("./lib/content-blocks");
const { isDataTableData } = require("./lib/data-table");
const { SECTION_BLOCK_MAX, validateSection } = require("./lib/editor-section-contract");
const { apResultsLayoutSrc, embedPlayer, xVideoLink } = require("./lib/embed-player");
const { mediaFrame } = require("./lib/media-frame");
const { publishedBlockResourceError } = require("./lib/published-resource-check");
const { escapeHtml, safeHref } = require("./lib/safe-href");
const { wordpressTypography } = require("./wordpress-typography");

const MAX_HTML = 1_000_000;
const UNTITLED_TABLE = "Table";
const GROUPS = new Set(["article", "div", "form", "section", "main", "aside", "header", "footer"]);
const CLASSIC_CONTAINERS = new Set(["p", "blockquote", "li"]);
const INLINE = new Set(["a", "span", "cite", "strong", "b", "em", "i", "code"]);
// Services that closed. Each address answered 404 or 410, its host is gone, or it opens an empty page
// or an unrelated one (December 2026).
const CLOSED_HOSTS = new Set([
  "a.tiles.mapbox.com",
  "cdn.livestream.com",
  "colleenod.carto.com",
  "colleenodea.carto.com",
  "colleenodea.cartodb.com",
  "elections.ap.org",
  "embed.scribblelive.com",
  "livestream.com",
  "new.livestream.com",
  "newjerseyspotlight.carto.com",
  "newjspotlight.carto.com",
  "newjspotlight.cartodb.com",
  "njspotlightnews.carto.com",
  "njvote.crowdmap.com",
  "player.theplatform.com",
  "spotlight.carto.com",
  "storify.com",
  "up.anv.bz",
  "v.24liveblog.com",
  "w3.cdn.anvato.net",
  "www.byoaudio.com",
  "www.policedatasystems.com",
  "www.ustream.tv",
]);
const INTERACTIVE = new Set([
  "script",
  "style",
  "object",
  "embed",
  "svg",
  "math",
  "template",
  "input",
  "button",
  "select",
  "textarea",
  "noscript",
]);
const STATIC_BLOCKS = new Set([
  "paragraph",
  "heading",
  "group",
  "columns",
  "column",
  "quote",
  "pullquote",
  "list",
  "list-item",
  "separator",
  "code",
  "preformatted",
  "image",
  "gallery",
  "table",
  "embed",
  "freeform",
]);
const DYNAMIC_BLOCKS = new Set([
  "query",
  "latest-posts",
  "latest-comments",
  "archives",
  "categories",
  "rss",
  "search",
  "tag-cloud",
  "calendar",
  "social-links",
  "navigation",
  "block",
  "pattern",
  "template-part",
]);
const CORE_SHORTCODES = new Set(["audio", "caption", "embed", "gallery", "playlist", "video", "wp_caption"]);
const MARKS = new Map([
  ["strong", "bold"],
  ["b", "bold"],
  ["em", "italic"],
  ["i", "italic"],
  ["code", "code"],
]);
const children = (node) => node.childNodes ?? [];
const attr = (node, name) => node.attrs?.find((item) => item.name === name)?.value;
const hasClass = (node, name) => attr(node, "class")?.split(/\s+/).includes(name);
const textNode = (text, marks = []) => ({ type: "text", text, ...(marks.length ? { marks } : {}) });
const isInline = (node) => ["text", "hardBreak", "classicBreak"].includes(node.type);
const isList = (node) => node.type === "bulletList" || node.type === "orderedList";
const visibleInline = (node) => node.type === "hardBreak" || (node.type === "text" && node.text.trim());

/** Without text, media or a prepared block. */
const isEmpty = (node) => {
  if (node.nodeName === "#comment") return !node.data.startsWith("archive-block:");
  if (node.nodeName === "#text") return !node.value.trim();
  return !["img", "iframe", "audio", "video"].includes(node.tagName) && children(node).every(isEmpty);
};
const isBold = (node) =>
  ["strong", "b", "th"].includes(node.tagName) ||
  isEmpty(node) ||
  (children(node).length > 0 && children(node).every(isBold));

function isHidden(node) {
  const style = attr(node, "style")?.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, "") ?? "";
  return (
    attr(node, "hidden") !== undefined ||
    /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse))\s*(?:!\s*important\s*)?(?=;|$)/i.test(style)
  );
}

/** WordPress starts a new paragraph at two line breaks in a classic story (`splitBreaks`). */
function paragraphs(pieces, splitBreaks = false) {
  const result = [];
  let inline = [];
  // True until the next text: more breaks add no blank line.
  let afterSplit = false;
  function flush() {
    const first = inline.findIndex(visibleInline);
    if (first >= 0) {
      const content = [];
      let afterExplicitBreak = false;
      for (const node of inline.slice(first, inline.findLastIndex(visibleInline) + 1)) {
        if (node.type === "classicBreak") {
          if (!afterExplicitBreak) content.push({ type: "hardBreak" });
        } else {
          content.push(node);
          if (visibleInline(node)) afterExplicitBreak = node.type === "hardBreak";
        }
      }
      result.push({ type: "paragraph", content });
    }
    inline = [];
  }
  for (const piece of pieces) {
    if (splitBreaks && piece.type === "hardBreak") {
      const last = inline.findLastIndex(visibleInline);
      if (inline[last]?.type === "hardBreak") {
        inline = inline.slice(0, last);
        flush();
        afterSplit = true;
      }
      if (afterSplit) continue;
    } else if (!isInline(piece) || visibleInline(piece)) afterSplit = false;
    if (isInline(piece)) inline.push(piece);
    else {
      flush();
      if (piece.type !== "paragraphBoundary") result.push(piece);
    }
  }
  flush();
  return result;
}

function plainText(pieces) {
  return pieces
    .map((node) => {
      if (node.type === "text") return node.text;
      if (node.type === "hardBreak") return "\n";
      return plainText(node.content ?? []);
    })
    .join(pieces.some((piece) => !isInline(piece)) ? "\n" : "");
}

function enforceTreeLimit(fragment) {
  let count = 0;
  function visit(node, depth) {
    return ++count <= 50_000 && depth <= 500 && children(node).every((child) => visit(child, depth + 1));
  }
  return visit(fragment, 0);
}

/** The width in pixels of the story text on njspotlightnews.org. */
const WORDPRESS_COLUMN = 780;

const publishRefuses = (data) => publishedBlockResourceError([{ type: "html", visible: true, data }]);

/**
 * The player of an address. Old stories hold some with "http:", and WordPress shows a player there too.
 * PBS plays a video by its numeric id only at the widget address, and shows an error at the old ones.
 * Its first player host, video.pbs.org, plays nothing now. The same addresses work at player.pbs.org.
 */
const oldPlayer = (url) =>
  embedPlayer(
    url
      .replace(/^http:/, "https:")
      .replace(/^https:\/\/video\.pbs\.org\//, "https://player.pbs.org/")
      .replace(/^(https:\/\/player\.pbs\.org\/partnerplayer\/[\w+-]+)%3D%3D/i, "$1==")
      .replace(
        /^(https:\/\/player\.pbs\.org)\/(?:partner|portal|viral)player\/(?=\d+\/?(?:[?#]|$))/,
        "$1/widget/partnerplayer/",
      ),
    false,
  );

/** A link in place of a frame or audio file that publishing refuses. `copy` is our own copy of the file. */
function playerLink(address, title, copy) {
  const href = copy ?? address;
  const text = copy ? title : `${title} (${new URL(address).hostname})`;
  return { type: "paragraph", content: [{ type: "text", text, marks: [{ type: "link", attrs: { href } }] }] };
}

/** Convert one WXR story body. Report fields are identifiers, fixed codes and offsets. */
function convertWordPressStory({
  html,
  sourceRef,
  permalink,
  mediaByUrl = new Map(),
  linkByUrl = new Map(),
  hidesPhoto = /** @type {(assetId: string) => boolean} */ (() => false),
  gonePlayers = /** @type {Set<string>} */ (new Set()),
  inserts = [],
}) {
  const { source, postId } = sourceRef ?? {};
  if (
    typeof source !== "string" ||
    !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(source) ||
    typeof postId !== "string" ||
    !/^\d{1,20}$/.test(postId)
  ) {
    throw new TypeError("A WordPress archive source key and decimal post ID are required.");
  }
  const issues = new Map();
  function flag(code, location) {
    if (issues.size >= 200) {
      issues.set("report_limit", { code: "report_limit", start: 0, end: 0 });
      return;
    }
    const start = location?.startOffset ?? 0;
    const end = location?.endOffset ?? start;
    issues.set(`${start}:${end}:${code}`, { code, start, end });
  }
  function finish(blocks) {
    const items = [...issues.values()].sort((a, b) => a.start - b.start || a.end - b.end);
    return {
      blocks,
      report: {
        sourceRef: { source, postId },
        status: items.length ? "manual_review" : blocks.length ? "complete" : "skipped",
        issues: items,
      },
    };
  }
  if (typeof html !== "string" || !html.isWellFormed()) {
    flag("invalid_body");
    return finish([]);
  }
  if (html.length > MAX_HTML) {
    flag("body_limit");
    return finish([]);
  }
  const classicStory = !/<!--\s*wp:[a-z]/i.test(html);
  const fragment = parseFragment(html, {
    sourceCodeLocationInfo: true,
    onParseError: (error) => flag("malformed_html", error),
  });
  if (!enforceTreeLimit(fragment)) {
    flag("body_limit");
    return finish([]);
  }
  const closingShortcodes = new Set();
  for (const match of html.matchAll(/\[\/([a-z][\w:-]*)\]/gi)) closingShortcodes.add(match[1].toLowerCase());
  const textOrigins = new WeakMap();

  function resolveHref(raw) {
    const value = typeof raw === "string" ? raw.trim() : "";
    // Network-path references in the archive inherit the original permalink's scheme.
    const href = /^\/\/[^/\\]/.test(value) ? value : safeHref(raw);
    if (!href) return null;
    try {
      return safeHref(new URL(href, permalink).href);
    } catch {
      return null;
    }
  }
  const closed = (href) => {
    if (!/^https?:/.test(href ?? "")) return false;
    const { hostname, pathname } = new URL(href);
    return CLOSED_HOSTS.has(hostname) || pathname.startsWith("/fusiontables/") || gonePlayers.has(href);
  };
  function link(node) {
    const raw = attr(node, "href");
    const href = resolveHref(raw);
    if (raw !== undefined && !href) flag("unsafe_link", node.sourceCodeLocation);
    if (closed(href)) {
      flag("closed_service", node.sourceCodeLocation);
      return null;
    }
    // Null marks an address that leads nowhere: the words stay without a link.
    const address = linkByUrl.get(href);
    return address === undefined ? href : address;
  }
  function block(blockType, data, node) {
    return { blockType, data, location: node.sourceCodeLocation };
  }
  function richOnly(pieces) {
    return pieces.filter((piece) => {
      if (!piece.blockType) return true;
      flag("nested_structured_content", piece.location);
      return false;
    });
  }
  function textWithShortcodes(node, marks) {
    const value = node.value;
    const parts = [];
    let parent = node.parentNode;
    while (INLINE.has(parent.tagName)) parent = parent.parentNode;
    const classicFlow =
      parent.nodeName === "#document-fragment" ||
      GROUPS.has(parent.tagName) ||
      (classicStory && CLASSIC_CONTAINERS.has(parent.tagName));
    function addText(text) {
      const chunks = classicFlow ? text.split(/\n[\t ]*\n+/) : [text];
      for (const [index, value] of chunks.entries()) {
        if (index) parts.push({ type: "paragraphBoundary" });
        const lines = classicFlow ? value.split("\n") : [value];
        for (const [lineIndex, line] of lines.entries()) {
          if (lineIndex) parts.push({ type: "classicBreak" });
          if (line) {
            const piece = textNode(line, marks);
            textOrigins.set(piece, node);
            parts.push(piece);
          }
        }
      }
    }
    function recognized(name, args, closing) {
      return (
        (!args || /^[\s/]/.test(args)) &&
        (closing ||
          CORE_SHORTCODES.has(name.toLowerCase()) ||
          args.includes("=") ||
          args.endsWith("/") ||
          closingShortcodes.has(name.toLowerCase()))
      );
    }
    let start = 0;
    for (const match of value.matchAll(/\[\[([a-z][\w:-]*)([^[\]]*)\]\]|\[(\/?)([a-z][\w:-]*)([^[\]]*)\]/gi)) {
      const [, escapedName, escapedArgs, closing, name, args] = match;
      if (!recognized(escapedName ?? name, escapedArgs ?? args, closing)) continue;
      addText(value.slice(start, match.index));
      if (escapedName) addText(match[0].slice(1, -1));
      else flag("shortcode", node.sourceCodeLocation);
      start = match.index + match[0].length;
    }
    addText(value.slice(start));
    return parts;
  }
  function project(nodes) {
    return plainText(richOnly(nodes.flatMap((node) => convert(node)))).trim();
  }
  function image(node, marks) {
    const src = resolveHref(attr(node, "src"));
    const assetId = src && /^https?:\/\//.test(src) ? mediaByUrl.get(src) : undefined;
    if (typeof assetId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(assetId)) {
      flag("missing_media", node.sourceCodeLocation);
      return [];
    }
    const alt = (attr(node, "alt") ?? "").trim();
    const width = Number(attr(node, "width")) || (hasClass(node, "size-medium") ? 300 : 0);
    // A photo that fills the WordPress column needs no limit.
    const size = Number.isInteger(width) && width > 0 && width < WORDPRESS_COLUMN ? { maxWidth: width } : {};
    // WordPress shows an image with no alt text as decorative. It cannot carry a link then.
    if (!alt) {
      flag("missing_alt", node.sourceCodeLocation);
      return [block("image", { assetId, alt, altDecorative: true, ...size }, node)];
    }
    // A link from a photo to its own full-size file has no use beside the photo.
    const href = marks.find((mark) => mark.type === "link")?.attrs.href;
    const own = href && mediaByUrl.get(href) === assetId;
    return [block("image", { assetId, alt, ...(href && !own ? { href } : {}), ...size }, node)];
  }
  function embed(node, raw, linkFallback = false) {
    const url = resolveHref(raw);
    const canUseUrl = url && attr(node, "srcdoc") === undefined;
    if (canUseUrl && closed(url)) {
      flag("closed_service", node.sourceCodeLocation);
      const title = attr(node, "title")?.trim();
      return title ? [{ type: "paragraph", content: [textNode(title)] }] : [];
    }
    const player = canUseUrl && oldPlayer(url);
    if (player) return [block("embed", { url: player.src }, node)];
    // AP shows results only on a page that names its address, which the sandboxed block does not.
    const results = canUseUrl && apResultsLayoutSrc(url);
    if (results) return [block("embed", { url: results }, node)];
    const frame = canUseUrl && mediaFrame(url);
    if (frame) {
      const height = Number(attr(node, "height"));
      const fits = Number.isInteger(height) && height >= EMBED_HEIGHT_LIMITS.min && height <= EMBED_HEIGHT_LIMITS.max;
      return [block("embed", { url: frame.src, ...(fits ? { height } : {}) }, node)];
    }
    // Another provider's frame keeps working inside the sandboxed custom HTML block when
    // publishing accepts its host. A frame of the source site repeats the link beside it.
    if (canUseUrl && node.tagName === "iframe" && new URL(url).host !== new URL(permalink).host) {
      const src = escapeHtml(url.replace(/^http:/, "https:"));
      const title = attr(node, "title")?.trim().slice(0, 200) || "Embedded content";
      const height = /^\d{2,4}$/.test(attr(node, "height") ?? "") ? attr(node, "height") : "450";
      const html = `<iframe src="${src}" width="100%" height="${height}" style="border:0" title="${escapeHtml(title)}"></iframe>`;
      if (!publishRefuses({ html, title })) return [block("html", { html, title }, node)];
      flag("unreviewed_embed", node.sourceCodeLocation);
      return [playerLink(url, title)];
    }
    flag("unsupported_embed", node.sourceCodeLocation);
    const post = canUseUrl && xVideoLink(url);
    const href = post || (linkFallback && canUseUrl ? url : null);
    return href
      ? [{ type: "paragraph", content: [textNode(post ? "View post on X" : raw, [{ type: "link", attrs: { href } }])] }]
      : [];
  }
  const tableRows = new WeakSet();
  /** The rows of a table that no table block can show: one line of text for each, then its photos. */
  function tableLines(cells) {
    const lines = cells.flatMap((row) => {
      const line = [];
      const other = [];
      for (const cell of row) {
        const pieces = paragraphs(children(cell).flatMap((child) => convert(child)));
        const text = pieces.filter(({ type }) => type === "paragraph");
        if (text.length && line.length) line.push(textNode(" · "));
        line.push(...text.flatMap(({ content }, index) => (index ? [{ type: "hardBreak" }, ...content] : content)));
        other.push(...pieces.filter(({ type }) => type !== "paragraph"));
      }
      return [...(line.length ? [{ type: "paragraph", content: line }] : []), ...other];
    });
    if (cells.length > 1) for (const line of lines) tableRows.add(line);
    return lines;
  }
  function table(node) {
    const visible = (parent) =>
      children(parent).filter((child) => {
        if (isHidden(child)) flag("hidden_markup", child.sourceCodeLocation);
        return !isHidden(child);
      });
    const direct = visible(node);
    const rows = direct
      .flatMap((child) => (["thead", "tbody", "tfoot"].includes(child.tagName) ? visible(child) : [child]))
      .filter((child) => child.tagName === "tr");
    const all = rows.map((row) => visible(row).filter((cell) => ["th", "td"].includes(cell.tagName)));
    // Old pages used empty columns as space.
    const used = (_, column) => all.some((row) => row[column] && !isEmpty(row[column]));
    const cells = all.map((row) => row.filter(used)).filter((row) => !row.every(isEmpty));
    const simple =
      cells[0]?.length &&
      (rows[0].parentNode.tagName === "thead" || cells[0].every(isBold)) &&
      cells.every((row, index) =>
        row.every(
          (cell) =>
            (index === 0 || cell.tagName === "td") &&
            (attr(cell, "rowspan") ?? "1") === "1" &&
            (attr(cell, "colspan") ?? "1") === "1",
        ),
      );
    const caption = direct.find((child) => child.tagName === "caption");
    if (caption && children(caption).some((child) => child.nodeName !== "#text")) {
      flag("table_formatting", caption.sourceCodeLocation);
    }
    const data = {
      title: caption && simple ? project(children(caption)) : UNTITLED_TABLE,
      csv: simple
        ? cells
            .map((row) =>
              row
                .map((cell) => {
                  if (children(cell).some((child) => child.nodeName !== "#text"))
                    flag("table_formatting", cell.sourceCodeLocation);
                  return `"${project(children(cell)).replaceAll('"', '""')}"`;
                })
                .join(","),
            )
            .join("\n")
        : "",
      source: "",
      sourceHref: "",
    };
    if (!simple || !isDataTableData(data, true)) {
      flag("unsupported_table", node.sourceCodeLocation);
      return [...(caption ? paragraphs(convert(caption)) : []), ...tableLines(cells)];
    }
    return [{ ...block("data_table", data, node), hasCaption: Boolean(caption) }];
  }
  function figure(node, marks) {
    const parts = children(node).map((child) => ({
      caption: child.tagName === "figcaption" || hasClass(child, "wp-caption-text") ? child : null,
      pieces: convert(child, marks),
    }));
    const content = paragraphs(parts.filter((part) => !part.caption).flatMap((part) => part.pieces));
    const captions = parts.filter((part) => part.caption);
    // The importer takes a hidden photo out afterwards. Its caption, also a rich one, goes here.
    if (!captions.length || content.some(({ blockType, data }) => blockType === "image" && hidesPhoto(data.assetId)))
      return content;
    const [only] = content;
    const [{ caption, pieces }] = captions;
    if (
      captions.length === 1 &&
      content.length === 1 &&
      ["image", "embed", "data_table"].includes(only.blockType) &&
      children(caption).every((child) => child.nodeName === "#text") &&
      !isHidden(caption) &&
      parts.indexOf(captions[0]) > parts.findIndex((part) => part.pieces.includes(only)) &&
      !only.hasCaption
    ) {
      const value = plainText(pieces).trim();
      if (value && (only.blockType !== "data_table" || isDataTableData({ ...only.data, title: value }, true))) {
        only.data[only.blockType === "data_table" ? "title" : "caption"] = value;
        return content;
      }
    }
    // Retain rich captions as editable prose, including the credit's links.
    return paragraphs(parts.flatMap((part) => part.pieces));
  }
  let galleries = 0;
  /** One gallery block for a WordPress gallery; its own caption stays as text. */
  function gallery(pieces) {
    const images = pieces.filter((piece) => piece.blockType === "image");
    // Photos past the gallery limit of a Post stay as separate images.
    if (images.length < 2 || galleries === SECTION_BLOCK_MAX.post.image_gallery) return pieces;
    galleries++;
    for (const { data, location } of images) {
      if (data.href) flag("gallery_link", location);
      delete data.href;
      delete data.maxWidth;
    }
    const items = images.map(({ data }) => data);
    return [
      { blockType: "image_gallery", data: { images: items }, location: images[0].location },
      ...pieces.filter((piece) => piece.blockType !== "image"),
    ];
  }
  function comment(node) {
    const marker = /^\s*wp:([a-z][a-z\d-]*(?:\/[a-z][a-z\d-]*)?)(?=\s|\/|$)/i.exec(node.data);
    if (!marker) return;
    const name = marker[1].startsWith("core-embed/") ? "embed" : marker[1].replace(/^core\//, "");
    if (STATIC_BLOCKS.has(name) && !node.data.trimEnd().endsWith("/")) return;
    const code =
      name === "shortcode"
        ? "shortcode"
        : name === "html"
          ? "interactive_markup"
          : DYNAMIC_BLOCKS.has(name) || name.startsWith("post-")
            ? "dynamic_block"
            : "unsupported_block";
    flag(code, node.sourceCodeLocation);
  }
  /** The text of markup that publishing refuses, with a link for each refused frame. */
  function refusedInsert(source, location) {
    flag("unreviewed_embed", location);
    // The markup cannot name another insert.
    const markup = parseFragment(wordpressTypography(source.replaceAll("<!--archive-block:", "<!--")));
    if (!enforceTreeLimit(markup)) return [];
    const place = (node) => {
      node.sourceCodeLocation = location;
      children(node).forEach(place);
    };
    place(markup);
    return paragraphs(children(markup).flatMap((node) => convert(node)));
  }
  function convert(node, marks = [], literal = false) {
    const location = node.sourceCodeLocation;
    const tag = node.tagName;
    if (node.nodeName === "#text") {
      if (literal) return [textNode(node.value)];
      if (marks.length > 1 && marks.some((mark) => mark.type === "code")) {
        flag("code_formatting", location);
        marks = marks.filter((mark) => mark.type !== "code");
      }
      return textWithShortcodes(node, marks);
    }
    if (node.nodeName === "#comment") {
      const insert = inserts[/^archive-block:(\d+)$/.exec(node.data)?.[1]];
      if (insert?.type === "html" && publishRefuses(insert.data)) return refusedInsert(insert.data.html, location);
      if (insert) return [block(insert.type, { ...insert.data }, node)];
      comment(node);
      return [];
    }
    if (INTERACTIVE.has(tag)) {
      flag("interactive_markup", location);
      return [];
    }
    if (isHidden(node)) {
      flag("hidden_markup", location);
      return [];
    }
    if (tag === "br") return [{ type: "hardBreak" }];
    if (tag === "hr") return [block("divider", {}, node)];
    if (tag === "img") return image(node, marks);
    if (tag === "iframe") return embed(node, attr(node, "src"));
    if (tag === "audio" || tag === "video" || tag === "source") {
      flag("unsupported_media", location);
      const sources = [node, ...children(node).filter((child) => child.tagName === "source")].map((item) =>
        resolveHref(attr(item, "src")),
      );
      const file = sources.find((href) => /^https?:/.test(href));
      return file && tag !== "source"
        ? [playerLink(file, tag === "audio" ? "Listen" : "Watch", linkByUrl.get(file))]
        : [];
    }
    if (tag === "table") return table(node);
    if (tag === "figure" && hasClass(node, "wp-block-gallery")) return paragraphs(gallery(figure(node, marks)));
    if (tag === "figure" || hasClass(node, "wp-caption")) return figure(node, marks);
    if (hasClass(node, "wp-block-embed__wrapper") && children(node).every((child) => child.nodeName === "#text")) {
      return embed(
        node,
        children(node)
          .map((child) => child.value)
          .join("")
          .trim(),
      );
    }
    if (tag === "a") {
      const href = link(node);
      if (href) marks = [...marks.filter((mark) => mark.type !== "link"), { type: "link", attrs: { href } }];
    }
    const mark = MARKS.get(tag);
    if (mark && !marks.some((item) => item.type === mark)) marks = [...marks, { type: mark }];
    const pieces = children(node).flatMap((child) => convert(child, marks, literal || tag === "pre"));
    if (
      (tag === "ul" && (hasClass(node, "blocks-gallery-grid") || hasClass(node, "wp-block-gallery"))) ||
      (tag === "li" && hasClass(node, "blocks-gallery-item"))
    )
      return paragraphs(tag === "ul" ? gallery(pieces) : pieces);
    if (GROUPS.has(tag) || tag === "p" || tag === "figcaption") return paragraphs(pieces, classicStory);
    if (/^h[1-6]$/.test(tag)) {
      const level = tag === "h1" || tag === "h2" ? 2 : 3;
      if (tag !== "h2" && tag !== "h3") flag("heading_level", location);
      if (pieces.some((piece) => !isInline(piece))) {
        flag("heading_layout", location);
        return paragraphs(pieces);
      }
      return [{ type: "heading", attrs: { level }, content: pieces }];
    }
    if (tag === "pre") {
      const value = plainText(richOnly(pieces));
      return [{ type: "codeBlock", content: value ? [textNode(value)] : [] }];
    }
    // A quote or a list holds only text. Its photos and players come after it.
    const media = pieces.filter((piece) => piece.blockType);
    if (tag === "blockquote" || tag === "li") {
      const content = paragraphs(richOnly(pieces));
      if (tag === "li" && !["ul", "ol"].includes(node.parentNode.tagName)) {
        flag("list_layout", location);
        return [...content, ...media];
      }
      if (!content.length || (tag === "li" && content[0].type !== "paragraph")) content.unshift({ type: "paragraph" });
      return [{ type: tag === "li" ? "listItem" : "blockquote", content }, ...media];
    }
    if (tag === "ul" || tag === "ol") {
      // Text or a list that stands between the items belongs to the item before it.
      const items = [];
      for (const piece of paragraphs(richOnly(pieces))) {
        if (piece.type === "listItem") items.push(piece);
        else if (items.length) items.at(-1).content.push(piece);
        else
          items.push({
            type: "listItem",
            content: piece.type === "paragraph" ? [piece] : [{ type: "paragraph" }, piece],
          });
      }
      const customNumbering =
        tag === "ol" &&
        ((attr(node, "start") ?? "1") !== "1" ||
          (attr(node, "type") ?? "1") !== "1" ||
          attr(node, "reversed") !== undefined ||
          children(node).some((child) => child.tagName === "li" && attr(child, "value") !== undefined));
      if (
        pieces.some((piece) => piece.type !== "listItem" && (!isInline(piece) || piece.text?.trim())) ||
        customNumbering
      )
        flag("list_layout", location);
      // Firestore cannot hold a Post with three levels of lists. The third joins the second.
      for (const inner of items.flatMap((item) => item.content.filter(isList))) {
        inner.content = inner.content.flatMap((item) => {
          if (!item.content.some(isList)) return [item];
          const split = [];
          let own = null;
          for (const piece of item.content) {
            if (isList(piece)) {
              split.push(...piece.content);
              own = null;
            } else if (own) own.content.push(piece);
            else split.push((own = { ...item, content: [piece] }));
          }
          return split.filter(({ content }) => plainText(content).trim());
        });
      }
      return [
        ...(items.length ? [{ type: tag === "ul" ? "bulletList" : "orderedList", content: items }] : []),
        ...media,
      ];
    }
    if (!INLINE.has(tag)) flag("unsupported_markup", location);
    return pieces;
  }

  const blocks = [];
  const prefix = createHash("sha256")
    .update(JSON.stringify([source, postId]))
    .digest("hex")
    .slice(0, 24);
  function add(type, data) {
    const order = blocks.length;
    blocks.push({ id: `wp-${prefix}-${order}`, type, order, visible: true, data });
  }
  let prose = [];
  function flush() {
    if (prose.some((piece) => plainText([piece]).trim())) add("prose", { content: { type: "doc", content: prose } });
    prose = [];
  }
  function urlLine(line) {
    const [text] = line;
    const raw = line.length === 1 && text.type === "text" && !text.marks ? text.text.trim() : "";
    return /^https?:\/\/\S+$/i.test(raw) ? raw : null;
  }
  // WordPress auto-embeds a URL that is alone on its line, also inside a
  // multi-line classic paragraph, so each such line becomes its own embed.
  function classicEmbeds(piece) {
    if (piece.type !== "paragraph") return [piece];
    const lines = [[]];
    for (const node of piece.content) {
      if (node.type === "hardBreak") lines.push([]);
      else lines.at(-1).push(node);
    }
    // A lone URL keeps the earlier rule. Among several lines, only a URL that
    // WordPress embeds (a player or an X post) leaves the paragraph.
    const embedsLine =
      lines.length === 1
        ? (line) => urlLine(line)
        : (line) => {
            const url = urlLine(line) && resolveHref(urlLine(line));
            return url && (oldPlayer(url) || xVideoLink(url)) ? urlLine(line) : null;
          };
    if (!lines.some(embedsLine)) return [piece];
    const result = [];
    let segment = [];
    let afterEmbed = false;
    // Only blank lines that touch an embed go; every other break stays.
    function flushLines(beforeEmbed) {
      let kept = segment;
      if (afterEmbed)
        kept = kept.slice(
          Math.max(
            0,
            kept.findIndex((line) => line.length),
          ),
        );
      if (beforeEmbed) kept = kept.slice(0, kept.findLastIndex((line) => line.length) + 1);
      if (kept.some((line) => line.length)) {
        result.push({
          type: "paragraph",
          content: kept.flatMap((line, index) => (index ? [{ type: "hardBreak" }, ...line] : line)),
        });
      }
      segment = [];
    }
    for (const line of lines) {
      const url = embedsLine(line);
      if (url) {
        flushLines(true);
        afterEmbed = true;
        const converted = embed(textOrigins.get(line[0]), url, true);
        result.push(...(converted.length ? converted : [{ type: "paragraph", content: line }]));
      } else segment.push(line);
    }
    flushLines(false);
    return result;
  }
  /** A short line directly above a table is its title, such as the race above election results. */
  function titleTable(data) {
    const above = prose.at(-1);
    const title = ["heading", "paragraph"].includes(above?.type) ? plainText([above]).trim() : "";
    // A title cannot hold a link.
    const linked = above?.content?.some(({ marks }) => marks?.some(({ type }) => type === "link"));
    if (!title || linked || tableRows.has(above) || title.length > 100 || /[.:;,!?…]["”’)]*$|\n/.test(title)) return;
    data.title = title.replace(/\s+/g, " ");
    prose.pop();
  }
  const content = paragraphs(
    children(fragment).flatMap((node) => convert(node)),
    classicStory,
  );
  for (const piece of classicStory ? content.flatMap(classicEmbeds) : content) {
    if (piece.blockType) {
      if (piece.blockType === "data_table" && !piece.hasCaption && piece.data.title === UNTITLED_TABLE)
        titleTable(piece.data);
      flush();
      add(piece.blockType, piece.data);
    } else prose.push(piece);
  }
  flush();
  if (validateSection("post", blocks)) {
    flag("post_block_limit");
    return finish([]);
  }
  return finish(blocks);
}

module.exports = { convertWordPressStory };
