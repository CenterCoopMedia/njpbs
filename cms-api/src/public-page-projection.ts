import publicAssetHosts from "../../functions/lib/public-asset-hosts.json";
import pageReaderContract from "../../functions/lib/page-reader-contract.js";
import { parseScheduleCopy, type ScheduleCopy } from "../../packages/content-core/src/schedule-copy";
import installedPageReader from "./page-reader-contract.json";
import { heroBackgroundMetadata } from "../../packages/content-core/src/hero-background";
import { visibleLayoutBlocks } from "../../packages/content-core/src/content-layout";
import { isPageTheme, isPublishedLayout, parseBlocks, type ImageData, type PageBlock, type PageTheme, type PublishedLayout, type SearchMetadata, type SocialMetadata } from "../../packages/content-core/src/content-model";
import { validateSection, type SectionId } from "../../packages/content-core/src/editor-admin";
import { isPublicPageId, publicPage, isPublicPagePath, type PublicPageFamily, type PublicPageId } from "../../packages/content-core/src/public-pages";
import { parsePublishInstant } from "../../packages/content-core/src/publish-instant";
import type { CmsApiEnv } from "./index";

interface PublicContentDependencies {
  fetchOrigin?: typeof fetch;
}

interface PublicPageImageAsset {
  credit?: string;
  url: string;
  mimeType:
    | "image/jpeg"
    | "image/png"
    | "image/webp"
    | "image/gif"
    | "image/avif";
  width: number;
  height: number;
}

interface PublicPageDocumentAsset {
  url: string;
  mimeType: "application/pdf";
}

type PublicPageAsset = PublicPageImageAsset | PublicPageDocumentAsset;

interface PublicPageProjectionData {
  scheduleCopy?: ScheduleCopy;
  pageId: PublicPageId;
  childDirected?: boolean;
  path: string;
  family: PublicPageFamily;
  template: SectionId;
  title: string;
  pageTheme?: PageTheme;
  publishedLayout?: PublishedLayout;
  description: string;
  heroBackgroundImage?: string;
  heroBackgroundPosition?: "center" | "top" | "bottom";
  homeHeroTitle?: string;
  homeHeroSubtitle?: string;
  noindex: boolean;
  seo?: SearchMetadata;
  social?: SocialMetadata;
  blocks: PageBlock[];
  assets: Record<string, PublicPageAsset>;
  contentMode: "published";
  sourceVersion: number;
  publishedAt: string;
}

export type PublicPageProjection =
  | { apiVersion: 1; state: "unmanaged"; pageId: PublicPageId }
  | { apiVersion: 1; state: "withdrawn"; pageId: PublicPageId }
  | { apiVersion: 1; state: "live"; page: PublicPageProjectionData };

export const PUBLIC_CONTENT_FUNCTION = "cmsGetPublicPage";
const MAX_PUBLIC_PROJECTION_BYTES = 1_500_000;
const PUBLIC_IMAGE_MIME_TYPES = new Set<string>([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/avif",
]);

export class PublicContentRpcError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PublicContentRpcError";
  }
}

function plainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function selectedImageData(data: ImageData): ImageData {
  return {
    ...(data.itemId !== undefined ? { itemId: data.itemId } : {}),
    assetId: data.assetId,
    alt: data.alt,
    ...(data.altDecorative !== undefined
      ? { altDecorative: data.altDecorative }
      : {}),
    ...(data.caption !== undefined ? { caption: data.caption } : {}),
  };
}

/** Public fields from a block already validated by parseBlocks. */
export function selectedBlock(block: PageBlock): Record<string, unknown> {
  let data: unknown;
  switch (block.type) {
    case "bio_card":
    case "data_figure":
    case "data_hub_section":
    case "election_results":
    case "home_newscast":
    case "newsletter_signup":
    case "record_card":
    case "scroll_story":
    case "sponsor_strip":
    case "video":
      // These schemas reject unknown keys, including nested payload fields.
      // Keep their validated public data without a second, drifting field list.
      data = structuredClone(block.data);
      break;
    case "county_comparison":
      data = { datasetVersion: block.data.datasetVersion, heading: block.data.heading,
        intro: block.data.intro, source: block.data.source };
      break;
    case "row":
      data = { columns: [...block.data.columns] };
      break;
    case "headline":
      data = {
        text: block.data.text,
        ...(block.data.level !== undefined ? { level: block.data.level } : {}),
      };
      break;
    case "prose":
      data = { content: structuredClone(block.data.content) };
      break;
    case "image":
      data = {
        ...selectedImageData(block.data),
        ...(block.data.href !== undefined ? { href: block.data.href } : {}),
        ...(block.data.newTab !== undefined ? { newTab: block.data.newTab } : {}),
      };
      break;
    case "image_gallery":
      data = {
        images: block.data.images.map(selectedImageData),
        ...(block.data.presentation !== undefined
          ? { presentation: block.data.presentation }
          : {}),
      };
      break;
    case "document_list":
      data = {
        documents: block.data.documents.map((document) => ({
          itemId: document.itemId,
          assetId: document.assetId,
          title: document.title,
          ...(document.publisher !== undefined ? { publisher: document.publisher } : {}),
          addedAt: document.addedAt,
        })),
      };
      break;
    case "support_appeal":
      data = {
        heading: block.data.heading, copy: block.data.copy,
        buttonLabel: block.data.buttonLabel, href: block.data.href, style: block.data.style,
        ...(block.data.backgroundImageAssetId !== undefined ? { backgroundImageAssetId: block.data.backgroundImageAssetId } : {}),
      };
      break;
    case "cta_row":
      data = {
        ctas: block.data.ctas.map((cta) => ({
          label: cta.label,
          href: cta.href,
          ...(cta.variant !== undefined ? { variant: cta.variant } : {}),
        })),
      };
      break;
    case "card_grid":
      data = {
        cards: block.data.cards.map((card) => ({
          ...(card.itemId !== undefined ? { itemId: card.itemId } : {}),
          ...(card.label !== undefined ? { label: card.label } : {}),
          title: card.title,
          ...(card.body !== undefined
            ? { body: structuredClone(card.body) }
            : {}),
          ...(card.imageAssetId !== undefined
            ? { imageAssetId: card.imageAssetId }
            : {}),
          ...(card.href !== undefined ? { href: card.href } : {}),
        })),
      };
      break;
    case "link_card":
      data = {
        title: block.data.title,
        url: block.data.url,
        ...(block.data.source !== undefined ? { source: block.data.source } : {}),
        ...(block.data.date !== undefined ? { date: block.data.date } : {}),
        ...(block.data.summary !== undefined ? { summary: block.data.summary } : {}),
      };
      break;
    case "faq_item":
      data = {
        question: block.data.question,
        answer: structuredClone(block.data.answer),
      };
      break;
    case "coverage_list":
      data = {
        entries: block.data.entries.map((entry) => ({
          title: entry.title,
          outlet: entry.outlet,
          date: entry.date,
          url: entry.url,
        })),
      };
      break;
    case "town_lookup":
      data = { heading: block.data.heading, introduction: block.data.introduction, sourceLine: block.data.sourceLine };
      break;
    case "data_table":
      data = { title: block.data.title, csv: block.data.csv, source: block.data.source, sourceHref: block.data.sourceHref };
      break;
    case "embed":
      data = {
        url: block.data.url,
        ...(block.data.host !== undefined ? { host: block.data.host } : {}),
        ...(block.data.caption !== undefined
          ? { caption: block.data.caption }
          : {}),
        ...(block.data.width !== undefined ? { width: block.data.width } : {}),
        ...(block.data.height !== undefined ? { height: block.data.height } : {}),
        ...(block.data.heading !== undefined ? { heading: block.data.heading } : {}),
        ...(block.data.mapSize !== undefined ? { mapSize: block.data.mapSize } : {}),
        ...(block.data.mobileHeight !== undefined ? { mobileHeight: block.data.mobileHeight } : {}),
        ...(block.data.mapWidth !== undefined ? { mapWidth: block.data.mapWidth } : {}),
      };
      break;
    case "embed_anchor":
      data = { anchorId: block.data.anchorId };
      break;
    case "html":
      data = {
        html: block.data.html,
        ...(block.data.title !== undefined ? { title: block.data.title } : {}),
      };
      break;
    case "content_shelf":
      data = {
        title: block.data.title,
        source: block.data.source,
        itemLimit: block.data.itemLimit,
        moreLabel: block.data.moreLabel,
        moreHref: block.data.moreHref,
        ...(block.data.presentation !== undefined
          ? { presentation: block.data.presentation }
          : {}),
        ...(block.data.columns !== undefined
          ? { columns: block.data.columns }
          : {}),
      };
      break;
    case "promotion_playlist":
      data = {
        title: block.data.title,
        placement: block.data.placement,
        ...(block.data.presentation !== undefined
          ? { presentation: block.data.presentation }
          : {}),
        ...(block.data.columns !== undefined
          ? { columns: block.data.columns }
          : {}),
        cards: block.data.cards.map((card) => ({ ...card })),
      };
      break;
    case "topic_shelf":
      data = {
        title: block.data.title,
        topic: block.data.topic,
        source: block.data.source,
        itemLimit: block.data.itemLimit,
        sort: block.data.sort,
        ...(block.data.pinned !== undefined
          ? { pinned: block.data.pinned.map(({ id }) => ({ id })) }
          : {}),
      };
      break;
    case "video_playlist":
      data = {
        title: block.data.title,
        topic: block.data.topic,
        library: block.data.library,
        itemLimit: block.data.itemLimit,
        sort: block.data.sort,
        ...(block.data.pinned !== undefined
          ? { pinned: block.data.pinned.map(({ id }) => ({ id })) }
          : {}),
      };
      break;
    case "divider":
      data = {};
      break;
    default: {
      const exhaustive: never = block;
      throw new PublicContentRpcError("Invalid projection");
    }
  }
  return {
    id: block.id,
    type: block.type,
    ...(block.section !== undefined ? { section: block.section } : {}),
    ...(block.layout !== undefined
      ? { layout: { rowId: block.layout.rowId, column: block.layout.column } }
      : {}),
    order: block.order,
    visible: block.visible,
    data,
  };
}

function selectedBlocks(blocks: PageBlock[]): PageBlock[] {
  const selected = visibleLayoutBlocks(blocks)
    .sort((left, right) => left.order - right.order)
    .map(selectedBlock);
  const parsed = parseBlocks(selected);
  if (!parsed.ok) throw new PublicContentRpcError("Invalid projection");
  return parsed.blocks;
}

function selectedMetadataGroup(
  value: unknown,
  owner: "seo" | "social",
): SearchMetadata | SocialMetadata | undefined {
  if (value === undefined) return undefined;
  if (!plainObject(value)) throw new PublicContentRpcError("Invalid projection");
  const selected: Record<string, string | boolean> = {};
  for (const field of ["title", "description"] as const) {
    if (value[field] !== undefined) {
      if (typeof value[field] !== "string") {
        throw new PublicContentRpcError("Invalid projection");
      }
      selected[field] = value[field];
    }
  }
  if (owner === "seo" && value.noindex !== undefined) {
    if (typeof value.noindex !== "boolean") {
      throw new PublicContentRpcError("Invalid projection");
    }
    selected.noindex = value.noindex;
  }
  if (owner === "social" && value.imageAssetId !== undefined) {
    if (typeof value.imageAssetId !== "string") {
      throw new PublicContentRpcError("Invalid projection");
    }
    selected.imageAssetId = value.imageAssetId;
  }
  return selected;
}

function selectedAsset(value: unknown, dev = false): PublicPageAsset {
  if (!plainObject(value)) throw new PublicContentRpcError("Invalid projection");
  if (
    typeof value.url !== "string" ||
    typeof value.mimeType !== "string" ||
    (value.mimeType !== "application/pdf" &&
      (!PUBLIC_IMAGE_MIME_TYPES.has(value.mimeType) ||
        !Number.isSafeInteger(value.width) ||
        Number(value.width) <= 0 ||
        !Number.isSafeInteger(value.height) ||
        Number(value.height) <= 0))
  ) {
    throw new PublicContentRpcError("Invalid projection");
  }
  let url: URL;
  try {
    url = new URL(value.url);
  } catch {
    throw new PublicContentRpcError("Invalid projection");
  }
  const hosts = publicAssetHosts[dev ? "development" : "production"];
  const approved =
    url.protocol === "https:" &&
    url.port === "" &&
    url.username === "" &&
    url.password === "" &&
    url.search === "" &&
    url.hash === "" &&
    ((hosts.media.includes(url.hostname) &&
      url.pathname.startsWith("/cms-media/") &&
      url.pathname.length > 11) ||
      (value.mimeType !== "application/pdf" &&
        hosts.brand.includes(url.hostname) &&
        url.pathname.startsWith("/brand/") &&
        url.pathname.length > 7));
  if (!approved) throw new PublicContentRpcError("Invalid projection");
  if (value.mimeType === "application/pdf") {
    return { url: value.url, mimeType: "application/pdf" };
  }
  if (value.credit !== undefined && (typeof value.credit !== "string" || value.credit.length > 300)) {
    throw new PublicContentRpcError("Invalid projection");
  }
  return {
    ...(typeof value.credit === "string" && value.credit.trim() ? { credit: value.credit.trim() } : {}),
    url: value.url,
    mimeType: value.mimeType as PublicPageImageAsset["mimeType"],
    width: Number(value.width),
    height: Number(value.height),
  };
}

function validateAssetSlots(
  blocks: PageBlock[],
  assets: Record<string, PublicPageAsset>,
  metadata: Record<string, unknown>,
) {
  const documents = new Set<string>();
  const images = new Set<unknown>([
    metadata.heroBackgroundImage,
    plainObject(metadata.social) ? metadata.social.imageAssetId : undefined,
  ]);
  if (plainObject(metadata.homeHero) && Array.isArray(metadata.homeHero.items)) {
    for (const item of metadata.homeHero.items) {
      if (plainObject(item)) images.add(item.imageAssetId);
    }
  }
  for (const block of blocks) {
    switch (block.type) {
      case "support_appeal":
        images.add(block.data.backgroundImageAssetId);
        break;
      case "document_list":
        for (const document of block.data.documents) documents.add(document.assetId);
        break;
      case "image":
        images.add(block.data.assetId);
        break;
      case "image_gallery":
        for (const image of block.data.images) images.add(image.assetId);
        break;
      case "scroll_story":
        for (const step of block.data.steps) images.add(step.assetId);
        break;
      case "card_grid":
      case "promotion_playlist":
        for (const card of block.data.cards) images.add(card.imageAssetId);
        break;
      case "bio_card":
        images.add(block.data.image?.assetId);
        break;
    }
  }
  for (const assetId of documents) {
    if (assets[assetId]?.mimeType !== "application/pdf") {
      throw new PublicContentRpcError("Invalid projection");
    }
  }
  for (const [assetId, asset] of Object.entries(assets)) {
    if (asset.mimeType === "application/pdf" &&
        (!documents.has(assetId) || images.has(assetId))) {
      throw new PublicContentRpcError("Invalid projection");
    }
  }
}

function validatePublicPageProjection(
  value: unknown,
  requestedPageId: PublicPageId,
  dev = false,
): PublicPageProjection {
  if (!plainObject(value) || value.apiVersion !== 1) {
    throw new PublicContentRpcError("Invalid projection");
  }
  if (value.state === "unmanaged" || value.state === "withdrawn") {
    if (value.pageId !== requestedPageId) {
      throw new PublicContentRpcError("Invalid projection");
    }
    return { apiVersion: 1, state: value.state, pageId: requestedPageId };
  }
  if (value.state !== "live" || !plainObject(value.page)) {
    throw new PublicContentRpcError("Invalid projection");
  }
  const pageValue = value.page;
  const definition = publicPage(requestedPageId);
  if (
    !definition ||
    pageValue.pageId !== requestedPageId ||
    !isPublicPagePath(requestedPageId, pageValue.path) ||
    pageValue.family !== definition.family ||
    pageValue.template !== definition.editorTemplate ||
    typeof pageValue.title !== "string" ||
    pageValue.title.trim() === "" ||
    typeof pageValue.description !== "string" ||
    (pageValue.childDirected !== undefined && typeof pageValue.childDirected !== "boolean") ||
    (pageValue.homeHeroTitle !== undefined &&
      typeof pageValue.homeHeroTitle !== "string") ||
    (pageValue.homeHeroSubtitle !== undefined &&
      typeof pageValue.homeHeroSubtitle !== "string") ||
    typeof pageValue.noindex !== "boolean" ||
    pageValue.contentMode !== "published" ||
    !Number.isSafeInteger(pageValue.sourceVersion) ||
    Number(pageValue.sourceVersion) < 1 ||
    typeof pageValue.publishedAt !== "string" ||
    parsePublishInstant(pageValue.publishedAt) === null ||
    !plainObject(pageValue.assets)
  ) {
    throw new PublicContentRpcError("Invalid projection");
  }
  const parsed = parseBlocks(pageValue.blocks);
  let scheduleCopy;
  try { scheduleCopy = parseScheduleCopy(requestedPageId, pageValue.scheduleCopy); }
  catch { throw new PublicContentRpcError("Invalid projection"); }
  if (!parsed.ok || validateSection(definition.editorTemplate, parsed.blocks) ||
      !pageReaderContract.pageReaderSupports(parsed.blocks, requestedPageId, installedPageReader.pageReaderVersion, scheduleCopy)) {
    throw new PublicContentRpcError("Invalid projection");
  }
  const assets = Object.fromEntries(
    Object.entries(pageValue.assets).map(([assetId, asset]) => {
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(assetId)) {
        throw new PublicContentRpcError("Invalid projection");
      }
      return [assetId, selectedAsset(asset, dev)];
    }),
  );
  const seo = selectedMetadataGroup(pageValue.seo, "seo") as
    | SearchMetadata
    | undefined;
  const social = selectedMetadataGroup(pageValue.social, "social") as
    | SocialMetadata
    | undefined;
  const pageTheme = isPageTheme(pageValue.pageTheme)
    ? pageValue.pageTheme
    : undefined;
  const blocks = selectedBlocks(parsed.blocks);
  validateAssetSlots(blocks, assets, pageValue);
  return {
    apiVersion: 1,
    state: "live",
    page: {
      pageId: requestedPageId,
      ...(pageValue.childDirected !== undefined ? { childDirected: pageValue.childDirected } : {}),
      path: pageValue.path,
      family: definition.family,
      template: definition.editorTemplate,
      title: pageValue.title,
      ...(scheduleCopy ? { scheduleCopy } : {}),
      ...(pageTheme !== undefined ? { pageTheme } : {}),
      ...(isPublishedLayout(pageValue.publishedLayout) ? { publishedLayout: pageValue.publishedLayout } : {}),
      ...heroBackgroundMetadata(pageValue),
      description: pageValue.description,
      ...(pageValue.homeHeroTitle !== undefined
        ? { homeHeroTitle: pageValue.homeHeroTitle }
        : {}),
      ...(pageValue.homeHeroSubtitle !== undefined
        ? { homeHeroSubtitle: pageValue.homeHeroSubtitle }
        : {}),
      noindex: pageValue.noindex,
      ...(seo ? { seo } : {}),
      ...(social ? { social } : {}),
      blocks,
      assets,
      contentMode: "published",
      sourceVersion: Number(pageValue.sourceVersion),
      publishedAt: pageValue.publishedAt,
    },
  };
}

export async function boundedJson(response: Response, maximumBytes = MAX_PUBLIC_PROJECTION_BYTES): Promise<unknown> {
  const declared = response.headers.get("content-length");
  if (
    declared !== null &&
    (!Number.isSafeInteger(Number(declared)) ||
      Number(declared) < 0 ||
      Number(declared) > maximumBytes)
  ) {
    throw new PublicContentRpcError("Invalid projection");
  }
  if (!response.body) throw new PublicContentRpcError("Invalid projection");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maximumBytes) {
      await reader.cancel();
      throw new PublicContentRpcError("Invalid projection");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new PublicContentRpcError("Invalid projection");
  }
}

export async function fetchPublicPageProjection(
  env: CmsApiEnv,
  pageId: string,
  deps: PublicContentDependencies = {},
): Promise<PublicPageProjection> {
  if (!isPublicPageId(pageId)) {
    throw new PublicContentRpcError("Public content request was refused");
  }
  if (env.CMS_DEPLOYMENT_ENVIRONMENT === "development" &&
      env.FIREBASE_PROJECT_ID !== "njpbs-site-dev") {
    throw new PublicContentRpcError("Dev API target was refused");
  }
  if (env.FIREBASE_PROJECT_ID === "njpbs-site-dev" &&
      (env.FUNCTIONS_ORIGIN !== "https://us-central1-njpbs-site-dev.cloudfunctions.net" ||
       env.ADMIN_ORIGIN !== "https://dev-admin.example.org")) {
    throw new PublicContentRpcError("Dev API target was refused");
  }
  if (!env.CMS_EDGE_ORIGIN_SECRET?.trim()) {
    throw new PublicContentRpcError("Public content service is unavailable");
  }
  const fetchOrigin = deps.fetchOrigin ?? fetch;
  let response: Response;
  try {
    response = await fetchOrigin(
      `${env.FUNCTIONS_ORIGIN}/${PUBLIC_CONTENT_FUNCTION}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-njpbs-cms-edge": env.CMS_EDGE_ORIGIN_SECRET,
          "x-njpbs-request-id": crypto.randomUUID(),
        },
        body: JSON.stringify({ pageId }),
        redirect: "manual",
      },
    );
  } catch {
    throw new PublicContentRpcError("Public content service is unavailable");
  }
  if (!response.ok) {
    throw new PublicContentRpcError("Public content service is unavailable");
  }
  const value = await boundedJson(response);
  return validatePublicPageProjection(value, pageId, env.FIREBASE_PROJECT_ID === "njpbs-site-dev");
}
