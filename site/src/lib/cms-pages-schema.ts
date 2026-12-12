import { z } from "astro/zod";
import type { DataHubReporting } from "../../../packages/content-core/src/data-hub-reporting";
import type { HomeHeroConfig } from "../../../packages/content-core/src/home-hero";
import type { ScheduleCopy } from "../../../packages/content-core/src/schedule-copy";
import { PUBLISHED_LAYOUTS, type PageBlock } from "../../../packages/content-core/src/content-model";
import { isDatasetFigures, type DatasetFigures } from "../../../packages/content-core/src/dataset-figures";

// Plain Zod schemas with no `astro:content` import, so scripts outside a build
// (scripts/measure-cms-loader.ts) validate against the same schema the build runs.

export const searchMetadata = z
  .object({
    title: z.string().optional(),
    description: z.string().optional(),
    noindex: z.boolean().optional(),
  })
  .loose();

export const socialMetadata = z
  .object({
    title: z.string().optional(),
    description: z.string().optional(),
    imageAssetId: z.string().optional(),
  })
  .loose();

// Real CMS page projection. The loader has already validated each block through
// the canonical content model and template catalog before this schema sees it;
// `z.custom` keeps that proven PageBlock union intact for Astro components.
export const cmsPagesSchema = z.object({
  pageId: z.string(),
  childDirected: z.boolean().optional(),
  previousSlugs: z.array(z.string()).optional(),
  homeCompositionVersion: z.union([z.literal(1), z.literal(2)]).optional(),
  serviceCompositionVersion: z.literal(1).optional(),
  scheduleCopy: z.custom<ScheduleCopy>().optional(),
  path: z.string(),
  family: z.enum(["home", "service", "schedule", "article", "staff", "dataHub"]),
  template: z.enum(["home", "programLanding", "genericPage"]),
  title: z.string(),
  pageTheme: z.enum(["default", "nj-decides"]).optional(),
  publishedLayout: z.enum(PUBLISHED_LAYOUTS).optional(),
  description: z.string(),
  heroBackgroundImage: z.string().optional(),
  heroBackgroundPosition: z.enum(["center", "top", "bottom"]).optional(),
  heroBackgroundFaded: z.boolean().optional(),
  dataHubCompositionVersion: z.literal(1).optional(),
  dataHubReporting: z.custom<DataHubReporting>().optional(),
  homeHero: z.custom<HomeHeroConfig>().optional(),
  homeHeroTitle: z.string().optional(),
  homeHeroSubtitle: z.string().optional(),
  contentLinkMode: z.enum(["normal", "custom"]).optional(),
  contentLinkUrl: z.string().optional(),
  contentLinkNewTab: z.boolean().optional(),
  noindex: z.boolean(),
  seo: searchMetadata.optional(),
  social: socialMetadata.optional(),
  blocks: z.array(z.custom<PageBlock>()),
  datasetFigures: z.custom<DatasetFigures>(isDatasetFigures).optional(),
  assets: z.record(
    z.string(),
    z.union([
      z.object({
        url: z.url(),
        mimeType: z.enum(["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"]),
        width: z.number().int().positive(),
        height: z.number().int().positive(),
        thumbnails: z
          .array(z.object({ url: z.url(), width: z.number().int().positive(), height: z.number().int().positive() }))
          .optional(),
      }),
      z.object({ url: z.url(), mimeType: z.literal("application/pdf") }),
    ]),
  ),
  contentMode: z.enum(["published", "draft"]),
  sourceVersion: z.number().int().positive().nullable(),
  publishedAt: z.string().nullable(),
});
