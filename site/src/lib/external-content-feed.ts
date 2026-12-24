import { postCardImage } from "../../../packages/content-core/src/post-card-image.ts";
import { correctionNotesHtml } from "./post-corrections.ts";
import { renderContentLinks, type ContentLinkEntry } from "./content-link-render";
import { contentLink } from "../../../packages/content-core/src/content-link.ts";
import {
  escapeHtml,
  renderRichText,
  safeHref,
  type RichTextDoc,
  type RichTextNode,
} from "../../../packages/content-core/src/content-model";
import { generatedHeadingLevelAt, renderBlock } from "../../../packages/content-core/src/content-render";
import { authorPublicPath } from "../../../packages/content-core/src/author-profiles";
import { feedImage } from "../../../packages/content-core/src/feed-image.ts";
import { cmsImageThumbnails } from "../../../packages/content-core/src/cms-image-variants.ts";
import { embedPlayer } from "../../../packages/content-core/src/embed-player.ts";
import { publicPostCategories, publicPostTopics } from "../../../packages/content-core/src/post-formats.ts";
import { NEWS_RSS_PATH } from "../../../packages/content-core/src/rss-feed-paths.ts";
import {
  NEWS_RSS_CHANNEL,
  RSS_ITEM_LIMIT,
  renderRssChannel,
  rssXmlCharacters,
  rssXmlText as xmlText,
  type PublicFeedItem,
  type RssEntry,
} from "../../../packages/content-core/src/rss-feed-packet";
import type { PageBlock } from "../../../packages/content-core/src/content-model";
import { isTableFigure } from "../../../packages/content-core/src/data-figure.ts";
import type { CmsPostBuildData } from "./cms-posts-loader";
import { newscastTitleDate } from "../../../packages/content-core/src/home-newscast-source";
import { pbsImageAtWidth } from "../../../packages/content-core/src/home-rail-render";
import type { ExternalRssProvider } from "./external-rss-provider";
import type { CmsProgramBuildData } from "./cms-programs-loader";
import { resolveRecordCard, type RecordCardPayload } from "./record-card-resolution";
import { renderDatasetFigures } from "./cms-render-context.ts";
import { resolvePublicCreditLinks, type PublicAuthorLinkInput } from "./public-author-links";

export const EXTERNAL_CONTENT_API_VERSION = 1;
export const EXTERNAL_CONTENT_PATH = "/api/v1/content.json";
export const EXTERNAL_CONTENT_PAGE_SIZE = 20;
export const EXTERNAL_CONTENT_DESCRIPTION =
  "Public stories and programs from NJ PBS, New Jersey's public television network, newest first.";
export const EXTERNAL_NEWS_FEED_ITEM_LIMIT = RSS_ITEM_LIMIT;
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
  durationSeconds?: number;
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
  title: "NJ PBS stories and programs";
  homeUrl: string;
  feedUrl: string;
  rssUrl: string;
  items: ExternalContentItem[];
  rssProvider?: ExternalRssProvider;
}

export interface ExternalContentPageLink {
  page: number;
  url: string;
  itemCount: number;
}

export interface ExternalContentIndex {
  apiVersion: 1;
  title: "NJ PBS stories and programs";
  description: string;
  homeUrl: string;
  feedUrl: string;
  rssUrl: string;
  pageSize: number;
  totalItems: number;
  pages: ExternalContentPageLink[];
}

export interface ExternalContentPage {
  apiVersion: 1;
  title: "NJ PBS stories and programs";
  description: string;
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
  rssProvider?: ExternalRssProvider;
}

function siteRoot(value: URL | string): URL {
  const site = new URL(value);
  if (site.protocol !== "https:" || site.username !== "" || site.password !== "") {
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
    [typeof node.text === "string" ? node.text : "", ...(node.content ?? []).map(text)].filter(Boolean).join(" ");
  return doc.content.map(text).join(" ").replace(/\s+/g, " ").trim();
}

function decodedHtmlAttribute(value: string): string {
  return value.replace(
    /&(amp|lt|gt|quot|#39);/g,
    (_match, entity: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" })[entity] ?? _match,
  );
}

/** Feed readers resolve relative URLs against nothing useful, so every link and
 * image source in exported HTML is absolute. */
function portableContentHtml(html: string, pageUrl: string): string {
  return html.replace(/(\s(?:href|src|poster))="([^"]+)"/g, (attribute, name: string, encodedUrl: string) => {
    const url = safeHref(decodedHtmlAttribute(encodedUrl));
    if (url === null || /^(?:https?|mailto|tel):/i.test(url)) return attribute;
    return `${name}="${escapeHtml(new URL(url, pageUrl).href)}"`;
  });
}

/**
 * Block types whose rendered HTML reads correctly outside the site. The feed
 * carries the article, not the page: sign-up forms, appeals, shelves, lookups,
 * custom HTML and any block type added later stay on the site until they are
 * reviewed for feed readers and added here.
 */
const FEED_BLOCK_TYPES: ReadonlySet<PageBlock["type"]> = new Set<PageBlock["type"]>([
  "prose",
  "headline",
  "divider",
  "record_card",
  "image",
  "image_gallery",
  "video",
  "embed",
  "link_card",
  "faq_item",
  "data_table",
  "data_figure",
  "scroll_story",
  "row",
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
  const start = youtubeId ? new URL(player.src).searchParams.get("start") : null;
  return {
    url: youtubeId ? `https://www.youtube.com/watch?v=${youtubeId}${start ? `&t=${start}s` : ""}` : player.src,
    kind: "player",
    title: title.trim() || player.title,
  };
}

type PostVideoSource = Pick<CmsPostBuildData, "leadMedia" | "blocks">;

/** The lead video, else the first visible video block or video player embed. */
function postVideo(post: PostVideoSource): ExternalContentVideo | undefined {
  const lead = post.leadMedia;
  if (lead?.kind === "library-video" && lead.data.public) {
    const media = lead.data.public;
    return {
      url: media.url,
      kind: "file",
      title: lead.data.title,
      mimeType: media.mimeType,
      width: media.width,
      height: media.height,
      durationSeconds: media.durationSeconds,
      thumbnailUrl: media.posterUrl,
    };
  }
  if (lead && (lead.kind === "embed" || lead.kind === "linked-video")) {
    const video = embedVideo(lead.data.url, lead.data.title);
    if (video) return video;
  }
  for (const block of post.blocks) {
    if (block.visible === false) continue;
    if (block.type === "video" && block.data.public) {
      const media = block.data.public;
      return {
        url: media.url,
        kind: "file",
        title: block.data.title,
        mimeType: media.mimeType,
        width: media.width,
        height: media.height,
        durationSeconds: media.durationSeconds,
        thumbnailUrl: media.posterUrl,
      };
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
    return {
      ...base,
      type: "image",
      data: {
        assetId: post.heroImage.assetId,
        alt: post.heroImageAlt,
        altDecorative: post.heroImageDecorative,
        caption: post.heroImageCaption,
      },
    };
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
      // A list with hundreds of rows needs its search, so it stays on the site.
      if (block.type === "data_figure" && isTableFigure(resolveDataFigure(block.id, block.data))) {
        omitted = true;
        return "";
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
  return portableContentHtml(correctionNotesHtml(post) + html + more, pageUrl);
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
  const describes = (value: string) =>
    value !== "" && value !== title && !/^NJ PBS News with Rob Nelson\s*\|/i.test(value);
  const summary = [post.summary, post.excerpt].map(collapsedText).find(describes);
  return summary ?? (firstParagraphText(post.blocks) || collapsedText(post.summary) || title);
}

function imageRenditions(image: Parameters<typeof cmsImageThumbnails>[0]): ExternalContentImage["renditions"] {
  const renditions = cmsImageThumbnails(image);
  return renditions.length ? renditions : undefined;
}

/** The PBS episodes of the newscast by the date in their titles. The newest one comes before the program catalog. */
function newscastsByDate(provider: ExternalRssProvider | undefined): ReadonlyMap<string, ExternalContentVideo> {
  const episodes = new Map<string, ExternalContentVideo>();
  const newest = provider?.newscast;
  if (newest?.episodeDate)
    episodes.set(newest.episodeDate, {
      url: newest.playerSrc ?? newest.href,
      kind: "player",
      title: newest.title,
      durationSeconds: newest.durationSeconds,
      thumbnailUrl: newest.poster.url,
    });
  for (const program of provider?.videoCatalog?.programs ?? [])
    for (const episode of program.episodes) {
      const date = newscastTitleDate(episode.title);
      if (!date || episodes.has(date)) continue;
      const poster = episode.image ?? program.image;
      episodes.set(date, {
        url: episode.playerSrc,
        kind: "player",
        title: episode.title,
        durationSeconds: episode.durationSeconds,
        thumbnailUrl: poster ? pbsImageAtWidth(poster, 960) : undefined,
      });
    }
  return episodes;
}

function matchedNewscast(
  post: CmsPostBuildData,
  newscasts: ReadonlyMap<string, ExternalContentVideo>,
): ExternalContentVideo | undefined {
  if (!/^NJ PBS News with Rob Nelson\s*\|/i.test(post.summary.trim())) return undefined;
  const airDate = Date.parse(`${post.summary.split("|", 2)[1]?.trim()} UTC`);
  return Number.isFinite(airDate) ? newscasts.get(new Date(airDate).toISOString().slice(0, 10)) : undefined;
}

function postItem(
  post: CmsPostBuildData,
  site: URL,
  authors: readonly PublicAuthorLinkInput[],
  cards: readonly RecordCardPayload[],
  contentLinks: readonly ContentLinkEntry[],
  newscasts: ReadonlyMap<string, ExternalContentVideo>,
): ExternalContentItem {
  const modifiedAt = publishedInstant(post.publishedAt, `Post ${post.postId}`);
  const publishedAt =
    post.firstPublishedAt === null ? modifiedAt : publishedInstant(post.firstPublishedAt, `Post ${post.postId}`);
  const url = new URL(contentLink(post, post.path).href, site).toString();
  const selectedImage = postCardImage(post);
  const title = collapsedText(post.title);
  const video = matchedNewscast(post, newscasts) ?? postVideo(post);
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
      ...(credit.slug ? { url: new URL(authorPublicPath(credit.slug), site).toString() } : {}),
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

function programItem(program: CmsProgramBuildData, site: URL): ExternalContentItem {
  const publishedAt = publishedInstant(program.publishedAt, `Program ${program.programId}`);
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

export function createExternalContentManifest(input: ExternalContentInput): ExternalContentManifest {
  const site = siteRoot(input.site);
  const newscasts = newscastsByDate(input.rssProvider);
  const items = [
    ...input.posts
      .filter((post) => !post.noindex && !post.spotlightArchive)
      .map((post) =>
        postItem(
          post,
          site,
          input.authors,
          input.recordCards ?? [],
          [...input.posts, ...(input.contentLinks ?? [])],
          newscasts,
        ),
      ),
    ...input.programs.map((program) => programItem(program, site)),
  ].sort((left, right) => {
    const byPublished = Date.parse(right.publishedAt) - Date.parse(left.publishedAt);
    return byPublished || left.id.localeCompare(right.id);
  });
  return {
    apiVersion: EXTERNAL_CONTENT_API_VERSION,
    title: "NJ PBS stories and programs",
    homeUrl: site.toString(),
    feedUrl: new URL(EXTERNAL_CONTENT_PATH, site).toString(),
    rssUrl: new URL(NEWS_RSS_PATH, site).toString(),
    items,
    ...(input.rssProvider ? { rssProvider: input.rssProvider } : {}),
  };
}

function externalContentPageUrl(feedUrl: string, page: number): string {
  return new URL(`content/${page}.json`, feedUrl).toString();
}

export function createExternalContentStaticFeed(manifest: ExternalContentManifest): ExternalContentStaticFeed {
  const items = manifest.items.map((item) => {
    const publicItem = { ...item };
    delete publicItem.video;
    if (item.image?.renditions) {
      publicItem.image = { ...item.image };
      delete publicItem.image.renditions;
    }
    return publicItem;
  });
  const totalPages = Math.ceil(items.length / EXTERNAL_CONTENT_PAGE_SIZE);
  const pages = Array.from({ length: totalPages }, (_, index) => {
    const page = index + 1;
    const selfUrl = externalContentPageUrl(manifest.feedUrl, page);
    return {
      apiVersion: EXTERNAL_CONTENT_API_VERSION,
      title: manifest.title,
      description: EXTERNAL_CONTENT_DESCRIPTION,
      indexUrl: manifest.feedUrl,
      selfUrl,
      previousUrl: page === 1 ? null : externalContentPageUrl(manifest.feedUrl, page - 1),
      nextUrl: page === totalPages ? null : externalContentPageUrl(manifest.feedUrl, page + 1),
      page,
      pageSize: EXTERNAL_CONTENT_PAGE_SIZE,
      totalItems: items.length,
      totalPages,
      items: items.slice(index * EXTERNAL_CONTENT_PAGE_SIZE, page * EXTERNAL_CONTENT_PAGE_SIZE),
    } satisfies ExternalContentPage;
  });
  return {
    index: {
      apiVersion: EXTERNAL_CONTENT_API_VERSION,
      title: manifest.title,
      description: EXTERNAL_CONTENT_DESCRIPTION,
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

function cdata(value: string): string {
  return `<![CDATA[${rssXmlCharacters(value).replaceAll("]]>", "]]]]><![CDATA[>")}]]>`;
}

/** The JPEG of the image (#1184). A file that gets none has the rendition closest under the feed width, else itself. */
function advertisedImage(
  image: ExternalContentImage,
  site: string,
): { url: string; mimeType: string; width: number; height: number } {
  const jpeg = feedImage(image, site);
  if (jpeg) return jpeg;
  const fitting = (image.renditions ?? []).filter((item) => item.width <= FEED_IMAGE_MAX_WIDTH);
  const rendition = fitting[fitting.length - 1];
  if (!rendition || image.width <= FEED_IMAGE_MAX_WIDTH) return image;
  return { ...rendition, mimeType: "image/webp" };
}

/** Public categories then topics, one entry per case-folded label. */
function feedCategories(item: Pick<ExternalContentItem, "categories" | "tags">): string {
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

function feedMedia(item: Pick<ExternalContentItem, "image" | "video">, site: string): string {
  const image = item.image ? advertisedImage(item.image, site) : null;
  const imageDescription =
    item.image && !item.image.decorative && item.image.alt.trim()
      ? `<media:description type="plain">${xmlText(collapsedText(item.image.alt))}</media:description>`
      : "";
  const imageElement = image
    ? `<media:content url="${xmlText(image.url)}" type="${xmlText(image.mimeType)}" medium="image" width="${image.width}" height="${image.height}">${imageDescription}</media:content>`
    : "";
  const video = item.video;
  if (!video) return imageElement;
  const thumbnailUrl = video.thumbnailUrl && video.thumbnailUrl !== item.image?.url ? video.thumbnailUrl : image?.url;
  const thumbnail = thumbnailUrl ? `<media:thumbnail url="${xmlText(thumbnailUrl)}"/>` : "";
  const title = `<media:title type="plain">${xmlText(video.title)}</media:title>`;
  const duration = video.durationSeconds ? ` duration="${video.durationSeconds}"` : "";
  if (video.kind === "file") {
    const size = video.width && video.height ? ` width="${video.width}" height="${video.height}"` : "";
    return `${imageElement}<media:content url="${xmlText(video.url)}" type="${video.mimeType}" medium="video"${size}${duration}>${title}${thumbnail}</media:content>`;
  }
  const player = `<media:player url="${xmlText(video.url)}"/>${title}${thumbnail}`;
  return duration
    ? `${imageElement}<media:content medium="video"${duration}>${player}</media:content>`
    : imageElement + player;
}

type RssEntrySource = Pick<
  ExternalContentItem,
  | "id"
  | "url"
  | "title"
  | "summary"
  | "contentHtml"
  | "modifiedAt"
  | "authors"
  | "categories"
  | "tags"
  | "image"
  | "video"
> & { type: PublicFeedItem["type"]; publishedAt: string | null };

export function renderRssEntry(item: RssEntrySource, site: string): RssEntry {
  const authors = item.authors.map((author) => `<dc:creator>${xmlText(author.name)}</dc:creator>`).join("");
  const pubDate = item.publishedAt ? `<pubDate>${new Date(item.publishedAt).toUTCString()}</pubDate>` : "";
  return {
    url: item.url,
    modifiedAt: item.modifiedAt,
    item: {
      id: item.id,
      type: item.type,
      url: item.url,
      title: item.title,
      summary: item.summary,
      publishedAt: item.publishedAt,
      modifiedAt: item.modifiedAt,
      categories: [...item.categories],
      tags: [...item.tags],
    },
    xml: `<item><title>${xmlText(item.title)}</title><link>${xmlText(item.url)}</link><guid isPermaLink="false">${xmlText(item.id)}</guid><description>${xmlText(item.summary)}</description><content:encoded>${cdata(item.contentHtml)}</content:encoded>${pubDate}${authors}${feedCategories(item)}${feedMedia(item, site)}</item>`,
  };
}

export function renderExternalContentRss(manifest: ExternalContentManifest): string {
  return renderRssChannel(
    NEWS_RSS_CHANNEL,
    manifest.homeUrl,
    manifest.items.slice(0, RSS_ITEM_LIMIT).map((item) => renderRssEntry(item, manifest.homeUrl)),
  );
}
