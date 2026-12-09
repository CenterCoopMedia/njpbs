import type { LeadImagePlacement } from "./lead-image-placement.ts";
import { isPostLeadMedia } from "./post-lead-media.ts";

const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const imageUrl = (value: unknown): value is { url: string } =>
  object(value) && typeof value.url === "string" && value.url.length > 0;

type PostImageInput = {
  heroImage?: unknown;
  heroImageAlt?: unknown;
  heroImageDecorative?: unknown;
  leadMedia?: unknown;
  assets?: unknown;
};
type CardImage<T> = { image: T; alt: string; decorative: boolean; placement?: LeadImagePlacement } | undefined;

/** Public projections own URL admission. Retained projections may have a lead
 * asset without the legacy hero field; keep its contextual alt with the image. */
export function postCardImage<T extends { url: string }>(
  post: PostImageInput & {
    heroImage?: T | string | null;
    assets?: Readonly<Record<string, T>>;
  },
): CardImage<T>;
export function postCardImage(post: PostImageInput): CardImage<{ url: string }>;
export function postCardImage(post: PostImageInput): CardImage<{ url: string }> {
  const lead = post.leadMedia;
  const imageLead = isPostLeadMedia(lead) && lead.kind === "image" ? lead : undefined;
  // The projection resolves an image lead into heroImage too; both paths keep its placement.
  const placement = imageLead?.data.placement ? { placement: imageLead.data.placement } : {};
  if (imageUrl(post.heroImage))
    return {
      image: post.heroImage,
      alt: post.heroImageDecorative === true ? "" : typeof post.heroImageAlt === "string" ? post.heroImageAlt : "",
      decorative: post.heroImageDecorative === true,
      ...placement,
    };
  if (!imageLead) return undefined;
  const image = object(post.assets) ? post.assets[imageLead.data.assetId] : undefined;
  if (!imageUrl(image)) return undefined;
  return {
    image,
    alt: imageLead.data.altDecorative === true ? "" : imageLead.data.alt,
    decorative: imageLead.data.altDecorative === true,
    ...placement,
  };
}
