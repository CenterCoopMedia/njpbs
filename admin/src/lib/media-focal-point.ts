/**
 * Library focal point (#1490, piece 14b). An image may store where new crops start, as 0..1
 * fractions; absent means center. A post never reads it while rendering: choosing an image, or
 * "Library focal point" in the crop dialog, copies it into the post's own placement, so moving the
 * library point later never shifts a published post.
 */
import type { LeadImagePlacement } from "../../../packages/content-core/src/lead-image-placement";
import type { MediaAssetSummary, MediaFocalPoint, UpdateMediaMetadata } from "./functions";

export const CENTER_FOCAL_POINT: MediaFocalPoint = Object.freeze({ x: 0.5, y: 0.5 });

export function isMediaFocalPoint(value: unknown): value is MediaFocalPoint {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  if (keys.length !== 2 || !keys.includes("x") || !keys.includes("y")) return false;
  const { x, y } = value as Record<string, unknown>;
  return [x, y].every((part) => typeof part === "number" && Number.isFinite(part) && part >= 0 && part <= 1);
}

/** The asset's focal point, or center when it has none. */
export function libraryFocalPoint(asset: Pick<MediaAssetSummary, "focalPoint"> | null | undefined): MediaFocalPoint {
  return isMediaFocalPoint(asset?.focalPoint) ? asset.focalPoint : CENTER_FOCAL_POINT;
}

export function sameFocalPoint(left: MediaFocalPoint | null | undefined, right: MediaFocalPoint | null | undefined) {
  const a = left ?? CENTER_FOCAL_POINT;
  const b = right ?? CENTER_FOCAL_POINT;
  return Math.abs(a.x - b.x) < 0.0005 && Math.abs(a.y - b.y) < 0.0005;
}

/** Equal stored values: both absent (center), or the same point. */
export function sameStoredFocalPoint(
  left: MediaFocalPoint | null | undefined,
  right: MediaFocalPoint | null | undefined,
) {
  if (!left || !right) return !left && !right;
  return sameFocalPoint(left, right);
}

/** A summary after a metadata save, for local fixtures: null clears the focal point and the maintainer. */
export function withSavedMetadata(asset: MediaAssetSummary, metadata: UpdateMediaMetadata): MediaAssetSummary {
  const { focalPoint, steward, ...rest } = metadata;
  const next: MediaAssetSummary = { ...asset, ...rest };
  if (focalPoint === null) delete next.focalPoint;
  else if (focalPoint !== undefined) next.focalPoint = focalPoint;
  if (steward === null) delete next.steward;
  else if (steward !== undefined) next.steward = steward;
  return next;
}

/** The placement a post stores to follow the library: none for center, else a copy of the point. */
export function libraryPlacement(asset: Pick<MediaAssetSummary, "focalPoint"> | null | undefined) {
  const point = libraryFocalPoint(asset);
  return sameFocalPoint(point, CENTER_FOCAL_POINT) ? undefined : ({ mode: "focal", ...point } as const);
}

export type LeadCropSource = "library" | "custom" | "fit";

/**
 * Where a post's crop comes from. Without a library point of its own, the library crop is the
 * center with no placement, and any stored point is this post's. With one, the library crop is a
 * placement that copies it; no placement then draws the center, which is this post's own crop.
 * While the library image is unknown, a stored point reads as custom and no placement as the library.
 */
export function leadCropSource(
  placement: LeadImagePlacement | undefined,
  asset: Pick<MediaAssetSummary, "focalPoint"> | null | undefined,
): LeadCropSource {
  if (placement?.mode === "fit") return "fit";
  const own = libraryPlacement(asset);
  if (!asset || !own) return placement ? "custom" : "library";
  return placement && sameFocalPoint(placement, own) ? "library" : "custom";
}
