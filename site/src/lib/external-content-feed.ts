import { postCardImage } from "../../../packages/content-core/src/post-card-image.ts";
import { renderContentLinks, type ContentLinkEntry } from "./content-link-render";
import { contentLink } from "../../../packages/content-core/src/content-link.ts";
import {
  escapeHtml,
  renderRichText,
  safeHref,
  type RichTextDoc,
  type RichTextNode,
} from "../../../packages/content-core/src/content-model";
import {
  generatedHeadingLevelAt,
  renderBlock,
} from "../../../packages/content-core/src/content-render";
import { authorPublicPath } from "../../../packages/content-core/src/author-profiles";
import { cmsImageThumbnails } from "../../../packages/content-core/src/cms-image-variants.ts";
import { embedPlayer } from "../../../packages/content-core/src/embed-player.ts";
import { publicPostCategories, publicPostTopics } from "../../../packages/content-core/src/post-formats.ts";
import { NEWS_RSS_PATH, NEWS_RSS_TITLE } from "../../../packages/content-core/src/rss-feed-paths.ts";
import type { PageBlock } from "../../../packages/content-core/src/content-model";
import type { CmsPostBuildData } from "./cms-posts-loader";
import type { CmsProgramBuildData } from "./cms-programs-loader";
import { resolveRecordCard, type RecordCardPayload } from "./record-card-resolution";
import { renderDatasetFigures } from "./cms-render-context.ts";
import {
  resolvePublicCreditLinks,
  type PublicAuthorLinkInput,
} from "./public-author-links";

export const EXTERNAL_CONTENT_API_VERSION = 1;
export const EXTERNAL_CONTENT_PATH = "/api/v1/content.json";
export const EXTERNAL_CONTENT_PAGE_SIZE = 20;
export const EXTERNAL_NEWS_FEED_ITEM_LIMIT = 50;
/** The widest recorded image rendition a feed advertises; readers and RSS-to-email
 * tools display about 600 to 1200 px, and a 6000 px original wastes their bandwidth. */
const FEED_IMAGE_MAX_WIDTH = 1600;

export interface ExternalContentAuthor {
  name: string;
  url?: string;
}

export interface ExternalContentImage {
  url: string;
  mimeType: string;
  width: number;
  height: number;
  alt: string;
  decorative: boolean;
  /** Recorded smaller renditions of the same original, narrowest first. */
  renditions?: { url: string; width: number; height: number }[];
}

/** The item's first public video: a published MP4 file or a provider player page. */
export interface ExternalContentVideo {
  url: string;
  kind: "file" | "player";
  title: string;
  mimeType?: "video/mp4";
  width?: number;
  height?: number;
  thumbnailUrl?: string;
}

export interface ExternalContentItem {
  id: string;
  type: "post" | "program";
  sourceId: string;
  sourceVersion: number;
  url: string;
  locale: string;
  title: string;
  summary: string;
  contentHtml: string;
  publishedAt: string;
  modifiedAt: string;
  authors: ExternalContentAuthor[];
  categories: string[];
  tags: string[];
  image?: ExternalContentImage;
  video?: ExternalContentVideo;
  memberOnly?: boolean;
}

export interface ExternalContentManifest {
  apiVersion: 1;
  title: "NJ PBS released content";
  homeUrl: string;
  feedUrl: string;
  rssUrl: string;
  items: ExternalContentItem[];
}

export interface ExternalContentPageLink {
  page: number;
  url: string;
  itemCount: number;
}

export interface ExternalContentIndex {
  apiVersion: 1;
  title: "NJ PBS released content";
  homeUrl: string;
  feedUrl: string;
  rssUrl: string;
  pageSize: number;
  totalItems: number;
  pages: ExternalContentPageLink[];
}

export interface ExternalContentPage {
  apiVersion: 1;
  title: "NJ PBS released content";
  indexUrl: string;
  selfUrl: string;
  previousUrl: string | null;
  nextUrl: string | null;
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
  items: ExternalContentItem[];
}

export interface ExternalContentStaticFeed {
  index: ExternalContentIndex;
  pages: ExternalContentPage[];
}

interface ExternalContentInput {
  site: URL | string;
  posts: readonly CmsPostBuildData[];
  programs: readonly CmsProgramBuildData[];
  authors: readonly PublicAuthorLinkInput[];
  recordCards?: readonly RecordCardPayload[];
  contentLinks?: readonly ContentLinkEntry[];
}

function siteRoot(value: URL | string): URL {
  const site = new URL(value);
  if (
    site.protocol !== "https:" ||
    site.username !== "" ||
    site.password !== ""
  ) {
    throw new Error("The external content site URL must use HTTPS");
  }
  return new URL("/", site);
}

function publishedInstant(value: string, owner: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`${owner} has an invalid publication instant`);
  }
  return date.toISOString();
}

function richTextPlainText(doc: RichTextDoc): string {
  const text = (node: RichTextNode): string =>
    [
      typeof node.text === "string" ? node.text : "",
      ...(node.content ?? []).map(text),
    ]
      .filter(Boolean)
      .join(" ");
  return doc.content.map(text).join(" ").replace(/\s+/g, " ").trim();
}

function decodedHtmlAttribute(value: string): string {
  return value.replace(
    /&(amp|lt|gt|quot|#39);/g,
    (_match, entity: string) =>
      ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" })[entity] ?? _match,
  );
}

function absoluteUrlAttribute(attribute: string, encodedUrl: string, pageUrl: string): string {
  const url = safeHref(decodedHtmlAttribute(encodedUrl));
  if (url === null || /^(?:https?|mailto|tel):/i.test(url)) return attribute;
  return attribute.replace(encodedUrl, escapeHtml(new URL(url, pageUrl).toString()));
}

/** Feed readers resolve relative URLs against nothing useful, so every link and
 * image source in exported HTML is absolute. */
function portableContentHtml(html: string, pageUrl: string): string {
  return html.replace(/\s(?:href|src|poster)="([^"]+)"/g, (attribute, encodedUrl: string) =>
    absoluteUrlAttribute(attribute, encodedUrl, pageUrl));
}

/**
 * Block types whose rendered HTML reads correctly outside the site. The feed
 * carries the article, not the page: sign-up forms, appeals, shelves, lookups,
 * custom HTML and any block type added later stay on the site until they are
 * reviewed for feed readers and added here.
 */
const FEED_BLOCK_TYPES: ReadonlySet<PageBlock["type"]> = new Set<PageBlock["type"]>([
  "prose", "headline", "divider", "record_card", "image", "image_gallery", "video",
  "embed", "link_card", "faq_item", "data_table", "data_figure", "scroll_story", "row",
]);

function youtubeVideoId(playerSrc: string): string | null {
  const match = /^https:\/\/www\.youtube-nocookie\.com\/embed\/([A-Za-z0-9_-]{11})(?:\?|$)/.exec(playerSrc);
  return match ? match[1] : null;
}

/** A page a reader can open: YouTube's watch page, else the provider player. */
function embedVideo(url: string, title: string): ExternalContentVideo | null {
  const player = embedPlayer(url, false);
  if (!player) return null;
  const youtubeId = youtubeVideoId(player.src);
  return {
    url: youtubeId ? `https://www.youtube.com/watch?v=${youtubeId}` : player.src,
    kind: "player",
    title: title.trim() || player.title,
    ...(youtubeId ? { thumbnailUrl: `https://i.ytimg.com/vi/${youtubeId}/hqdefault.jpg` } : {}),
  };
}

type PostVideoSource = Pick<CmsPostBuildData, "leadMedia" | "blocks">;

/** The lead video, else the first visible video block or video player embed. */
function postVideo(post: PostVideoSource): ExternalContentVideo | undefined {
  const lead = post.leadMedia;
  if (lead?.kind === "library-video" && lead.data.public) {
    const media = lead.data.public;
    return { url: media.url, kind: "file", title: lead.data.title, mimeType: media.mimeType,
      width: media.width, height: media.height, thumbnailUrl: media.posterUrl };
  }
  if (lead && (lead.kind === "embed" || lead.kind === "linked-video")) {
    const video = embedVideo(lead.data.url, lead.data.title);
    if (video) return video;
  }
  for (const block of post.blocks) {
    if (block.visible === false) continue;
    if (block.type === "video" && block.data.public) {
      const media = block.data.public;
      return { url: media.url, kind: "file", title: block.data.title, mimeType: media.mimeType,
        width: media.width, height: media.height, thumbnailUrl: media.posterUrl };
    }
    if (block.type === "embed") {
      const video = embedVideo(block.data.url, block.data.caption ?? "");
      if (video) return video;
    }
  }
  return undefined;
}

/** The lead image or lead video as a body block, so the feed opens like the page. */
function leadBlock(post: CmsPostBuildData): PageBlock | null {
  const lead = post.leadMedia;
  const base = { id: "feed-lead", order: -1, visible: true };
  if (lead?.kind === "image") return { ...base, type: "image", data: lead.data };
  if (lead?.kind === "library-video") return { ...base, type: "video", data: lead.data };
  if (lead?.kind === "embed" || lead?.kind === "linked-video") {
    return { ...base, type: "embed", data: { url: lead.data.url, caption: lead.data.caption ?? lead.data.title } };
  }
  if (!lead && post.heroImage) {
    return { ...base, type: "image", data: { assetId: post.heroImage.assetId, alt: post.heroImageAlt,
      altDecorative: post.heroImageDecorative, caption: post.heroImageCaption } };
  }
  return null;
}

function postContentHtml(post: CmsPostBuildData, pageUrl: string, cards: readonly RecordCardPayload[]): string {
  const resolveDataFigure = renderDatasetFigures(post.datasetFigures);
  const lead = leadBlock(post);
  const blocks = lead ? [lead, ...post.blocks] : post.blocks;
  let omitted = false;
  const html = blocks
    .map((block, index) => {
      if (block.visible === false) return "";
      if (!FEED_BLOCK_TYPES.has(block.type)) {
        omitted = true;
        return "";
      }
      if (block.type === "record_card") {
        const card = resolveRecordCard(block, cards);
        if (!card) return "";
        const label = escapeHtml(card.title);
        const href = card.href && safeHref(card.href);
        return href ? `<p><a href="${escapeHtml(href)}">${label}</a></p>` : `<p>${label}</p>`;
      }
      const rendered = renderBlock(block, {
        generatedHeadingLevel: generatedHeadingLevelAt(blocks, index),
        disableVideoAutoplay: true,
        resolveDataFigure,
        resolveAsset: (assetId) => {
          const asset = post.assets[assetId] ?? (post.heroImage?.assetId === assetId ? post.heroImage : undefined);
          return asset
            ? {
                url: asset.url,
                mimeType: asset.mimeType,
                width: asset.width,
                height: asset.height,
              }
            : null;
        },
      });
      // Readers can open the player even when they omit embedded media.
      const video = rendered && block.type === "embed" ? embedVideo(block.data.url, block.data.caption ?? "") : null;
      return video ? `<p><a href="${escapeHtml(video.url)}">Watch ${escapeHtml(video.title)}</a></p>` : rendered;
    })
    .filter((html) => html !== "")
    .join("");
  const more = omitted
    ? `<p><a href="${escapeHtml(pageUrl)}">See the full story with interactive content on NJ PBS</a></p>`
    : "";
  return portableContentHtml(html + more, pageUrl);
}

function collapsedText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/** Plain text of the first paragraph in the first visible prose block. */
function firstParagraphText(blocks: readonly PageBlock[]): string {
  for (const block of blocks) {
    if (block.visible === false || block.type !== "prose") continue;
    for (const node of block.data.content.content) {
      if (node.type !== "paragraph") continue;
      const text = richTextPlainText({ type: "doc", content: [node] });
      if (text) return text;
    }
  }
  return "";
}

/**
 * A summary that is only a label (show name and date split by a vertical bar,
 * or the title again) does not describe the item. Readers then get the body's
 * opening paragraph, which for a newscast is the episode summary.
 */
function postSummary(post: CmsPostBuildData, title: string): string {
  const describes = (value: string) => value !== "" && value !== title && !/^NJ PBS News with Rob Nelson\s*\|/i.test(value);
  const summary = [post.summary, post.excerpt].map(collapsedText).find(describes);
  return summary ?? (firstParagraphText(post.blocks) || collapsedText(post.summary) || title);
}

function imageRenditions(image: Parameters<typeof cmsImageThumbnails>[0]): ExternalContentImage["renditions"] {
  const renditions = cmsImageThumbnails(image);
  return renditions.length ? renditions : undefined;
}

function postItem(
  post: CmsPostBuildData,
  site: URL,
  authors: readonly PublicAuthorLinkInput[],
  cards: readonly RecordCardPayload[],
  contentLinks: readonly ContentLinkEntry[],
): ExternalContentItem {
  const modifiedAt = publishedInstant(post.publishedAt, `Post ${post.postId}`);
  const publishedAt = post.firstPublishedAt === null
    ? modifiedAt
    : publishedInstant(post.firstPublishedAt, `Post ${post.postId}`);
  const url = new URL(contentLink(post, post.path).href, site).toString();
  const selectedImage = postCardImage(post);
  const title = collapsedText(post.title);
  const video = postVideo(post);
  const renditions = selectedImage ? imageRenditions(selectedImage.image) : undefined;
  return {
    id: `urn:njpbs:content:post:${post.postId}`,
    type: "post",
    sourceId: post.postId,
    sourceVersion: post.sourceVersion,
    url,
    locale: post.locale,
    title,
    summary: postSummary(post, title),
    contentHtml: portableContentHtml(
      renderContentLinks(postContentHtml(post, new URL(post.path, site).toString(), cards), contentLinks),
      new URL(post.path, site).toString(),
    ),
    publishedAt,
    modifiedAt,
    authors: resolvePublicCreditLinks(post.credits, authors).map((credit) => ({
      name: credit.name,
      ...(credit.slug
        ? { url: new URL(authorPublicPath(credit.slug), site).toString() }
        : {}),
    })),
    categories: publicPostCategories(post.categories),
    tags: publicPostTopics(post.tags),
    ...(selectedImage
      ? {
          image: {
            url: selectedImage.image.url,
            mimeType: selectedImage.image.mimeType,
            width: selectedImage.image.width,
            height: selectedImage.image.height,
            alt: selectedImage.alt,
            decorative: selectedImage.decorative,
            ...(renditions ? { renditions } : {}),
          },
        }
      : {}),
    ...(video ? { video } : {}),
  };
}

function programItem(
  program: CmsProgramBuildData,
  site: URL,
): ExternalContentItem {
  const publishedAt = publishedInstant(
    program.publishedAt,
    `Program ${program.programId}`,
  );
  const url = new URL(program.path, site).toString();
  return {
    id: `urn:njpbs:content:program:${program.programId}`,
    type: "program",
    sourceId: program.programId,
    sourceVersion: program.sourceVersion,
    url,
    locale: program.locale,
    title: collapsedText(program.title),
    summary: richTextPlainText(program.description) || collapsedText(program.title),
    contentHtml: portableContentHtml(renderRichText(program.description), url),
    publishedAt,
    modifiedAt: publishedAt,
    authors: [],
    categories: [],
    tags: program.genre?.trim() ? [program.genre.trim()] : [],
    memberOnly: program.memberOnly,
  };
}

export function createExternalContentManifest(
  input: ExternalContentInput,
): ExternalContentManifest {
  const site = siteRoot(input.site);
  const items = [
    ...input.posts
      .filter((post) => !post.noindex && !post.spotlightArchive)
      .map((post) => postItem(post, site, input.authors, input.recordCards ?? [], [...input.posts, ...(input.contentLinks ?? [])])),
    ...input.programs.map((program) => programItem(program, site)),
  ].sort((left, right) => {
    const byPublished =
      Date.parse(right.publishedAt) - Date.parse(left.publishedAt);
    return byPublished || left.id.localeCompare(right.id);
  });
  return {
    apiVersion: EXTERNAL_CONTENT_API_VERSION,
    title: "NJ PBS released content",
    homeUrl: site.toString(),
    feedUrl: new URL(EXTERNAL_CONTENT_PATH, site).toString(),
    rssUrl: new URL(NEWS_RSS_PATH, site).toString(),
    items,
  };
}

function externalContentPageUrl(feedUrl: string, page: number): string {
  return new URL(`content/${page}.json`, feedUrl).toString();
}

export function createExternalContentStaticFeed(
  manifest: ExternalContentManifest,
): ExternalContentStaticFeed {
  const items = manifest.items.map(({ video: _video, image, ...item }) => {
    if (!image) return item;
    const { renditions: _renditions, ...publicImage } = image;
    return { ...item, image: publicImage };
  });
  const totalPages = Math.ceil(
    items.length / EXTERNAL_CONTENT_PAGE_SIZE,
  );
  const pages = Array.from({ length: totalPages }, (_, index) => {
    const page = index + 1;
    const selfUrl = externalContentPageUrl(manifest.feedUrl, page);
    return {
      apiVersion: EXTERNAL_CONTENT_API_VERSION,
      title: manifest.title,
      indexUrl: manifest.feedUrl,
      selfUrl,
      previousUrl:
        page === 1
          ? null
          : externalContentPageUrl(manifest.feedUrl, page - 1),
      nextUrl:
        page === totalPages
          ? null
          : externalContentPageUrl(manifest.feedUrl, page + 1),
      page,
      pageSize: EXTERNAL_CONTENT_PAGE_SIZE,
      totalItems: items.length,
      totalPages,
      items: items.slice(
        index * EXTERNAL_CONTENT_PAGE_SIZE,
        page * EXTERNAL_CONTENT_PAGE_SIZE,
      ),
    } satisfies ExternalContentPage;
  });
  return {
    index: {
      apiVersion: EXTERNAL_CONTENT_API_VERSION,
      title: manifest.title,
      homeUrl: manifest.homeUrl,
      feedUrl: manifest.feedUrl,
      rssUrl: manifest.rssUrl,
      pageSize: EXTERNAL_CONTENT_PAGE_SIZE,
      totalItems: items.length,
      pages: pages.map((page) => ({
        page: page.page,
        url: page.selfUrl,
        itemCount: page.items.length,
      })),
    },
    pages,
  };
}

function xmlSafeText(value: string): string {
  return Array.from(value, (character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return codePoint === 0x09 ||
      codePoint === 0x0a ||
      codePoint === 0x0d ||
      (codePoint >= 0x20 && codePoint <= 0xd7ff) ||
      (codePoint >= 0xe000 && codePoint <= 0xfffd) ||
      (codePoint >= 0x10000 && codePoint <= 0x10ffff)
      ? character
      : "�";
  }).join("");
}

function xmlText(value: string): string {
  return xmlSafeText(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function cdata(value: string): string {
  return `<![CDATA[${xmlSafeText(value).replaceAll("]]>", "]]]]><![CDATA[>")}]]>`;
}

/** The rendition closest under the feed width, else the original. */
function feedImage(image: ExternalContentImage): { url: string; mimeType: string; width: number; height: number } {
  const fitting = (image.renditions ?? []).filter((item) => item.width <= FEED_IMAGE_MAX_WIDTH);
  const rendition = fitting[fitting.length - 1];
  if (!rendition || image.width <= FEED_IMAGE_MAX_WIDTH) return image;
  return { ...rendition, mimeType: "image/webp" };
}

/** Public categories then topics, one entry per case-folded label. */
function feedCategories(item: ExternalContentItem): string {
  const seen = new Set<string>();
  return [...item.categories, ...item.tags]
    .map(collapsedText)
    .filter((label) => {
      const key = label.toLocaleLowerCase("en-US");
      if (!label || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((label) => `<category>${xmlText(label)}</category>`)
    .join("");
}

function feedMedia(item: ExternalContentItem): string {
  const image = item.image ? feedImage(item.image) : null;
  const imageDescription = item.image && !item.image.decorative && item.image.alt.trim()
    ? `<media:description type="plain">${xmlText(collapsedText(item.image.alt))}</media:description>`
    : "";
  const imageElement = image
    ? `<media:content url="${xmlText(image.url)}" type="${xmlText(image.mimeType)}" medium="image" width="${image.width}" height="${image.height}">${imageDescription}</media:content>`
    : "";
  const video = item.video;
  if (!video) return imageElement;
  const thumbnailUrl = video.thumbnailUrl ?? image?.url;
  const thumbnail = thumbnailUrl ? `<media:thumbnail url="${xmlText(thumbnailUrl)}"/>` : "";
  const title = `<media:title type="plain">${xmlText(video.title)}</media:title>`;
  if (video.kind === "file") {
    const size = video.width && video.height ? ` width="${video.width}" height="${video.height}"` : "";
    return `${imageElement}<media:content url="${xmlText(video.url)}" type="${video.mimeType}" medium="video"${size}>${title}${thumbnail}</media:content>`;
  }
  return `${imageElement}<media:player url="${xmlText(video.url)}"/>${title}${thumbnail}`;
}

export function renderExternalContentRss(
  manifest: ExternalContentManifest,
): string {
  const recentItems = manifest.items.slice(0, EXTERNAL_NEWS_FEED_ITEM_LIMIT);
  const lastBuildDate = recentItems.reduce<string | null>((latest, item) => {
    if (!latest || Date.parse(item.modifiedAt) > Date.parse(latest)) {
      return item.modifiedAt;
    }
    return latest;
  }, null);
  const items = recentItems
    .map((item) => {
      const authors = item.authors
        .map((author) => `<dc:creator>${xmlText(author.name)}</dc:creator>`)
        .join("");
      return `<item><title>${xmlText(item.title)}</title><link>${xmlText(item.url)}</link><guid isPermaLink="false">${xmlText(item.id)}</guid><description>${xmlText(item.summary)}</description><content:encoded>${cdata(item.contentHtml)}</content:encoded><pubDate>${new Date(item.publishedAt).toUTCString()}</pubDate>${authors}${feedCategories(item)}${feedMedia(item)}</item>`;
    })
    .join("");
  const title = xmlText(NEWS_RSS_TITLE);
  const home = xmlText(manifest.homeUrl);
  const logo = xmlText(new URL("/brand/rss-logo.png", manifest.homeUrl).toString());
  return `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>${title}</title><link>${home}</link><description>News, stories and programs from NJ PBS, New Jersey's public television network.</description><language>en-us</language><copyright>NJ PBS</copyright><image><url>${logo}</url><title>${title}</title><link>${home}</link><width>96</width><height>96</height></image><atom:link href="${xmlText(manifest.rssUrl)}" rel="self" type="application/rss+xml"/>${lastBuildDate ? `<lastBuildDate>${new Date(lastBuildDate).toUTCString()}</lastBuildDate>` : ""}${items}</channel></rss>\n`;
}
