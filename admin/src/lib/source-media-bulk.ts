import type { MediaAssetSummary, UpdateMediaMetadata } from "./functions";
import { shootLocationProblem } from "../../../packages/content-core/src/shoot-location";
import type { SourceMediaAssetSummary, updateSourceMediaMetadata } from "./source-media";

export const MAX_BULK_VIDEOS = 100;
// One image bulk change covers the same 100 items as video.
export const MAX_BULK_IMAGES = 100;
// Match the existing metadata bucket's sustained rate (one request per 2s).
export const BULK_SAVE_INTERVAL_MS = 2100;
export type MetadataPatch = Parameters<typeof updateSourceMediaMetadata>[4];
/** The text fields a bulk change can set, in the review order. */
export const BULK_TEXT_FIELDS = ["description", "shootLocation", "credit", "license"] as const;
export type TextField = (typeof BULK_TEXT_FIELDS)[number];
export type TextChange = { mode: "keep" | "set" | "clear"; value: string };
export interface BulkMetadataDraft {
  /**
   * The bulk editor's comma or line list lives in value. The inspector's tokens use mode
   * "edit": add goes on every item and remove comes off each item that holds it.
   */
  tags: {
    mode: "keep" | "add" | "remove" | "replace" | "clear" | "edit";
    value: string;
    add?: readonly string[];
    remove?: readonly string[];
  };
  description: TextChange;
  shootLocation: TextChange;
  credit: TextChange;
  license: TextChange;
  rightsStatus: "keep" | SourceMediaAssetSummary["rightsStatus"];
}
/** The image fields a bulk change may write. */
export type ImageBulkPatch = Pick<UpdateMediaMetadata, "tags" | TextField>;
/** A video carries its sourceId; an image has none, so the runner compares it as absent. */
export interface BulkAsset {
  id: string;
  version: number;
  sourceId?: string;
}
export interface BulkPlanEntry<T extends BulkAsset = SourceMediaAssetSummary, P = MetadataPatch> {
  asset: T;
  changes: P;
}
export interface BulkMetadataPlan<T extends BulkAsset = SourceMediaAssetSummary, P = MetadataPatch> {
  entries: BulkPlanEntry<T, P>[];
  errors: string[];
}
export interface ImageBulkPlan extends BulkMetadataPlan<MediaAssetSummary, ImageBulkPatch> {
  /** Selected images the role cannot edit, named in the review and never written. */
  excluded: { asset: MediaAssetSummary; reason: string }[];
}
/** A review row: pending until the server batch applies it, or unchanged when it already matches. */
export interface BulkResult<T extends BulkAsset = SourceMediaAssetSummary, P = MetadataPatch> extends BulkPlanEntry<
  T,
  P
> {
  status: "pending" | "unchanged";
}

export function emptyBulkMetadataDraft(): BulkMetadataDraft {
  return {
    tags: { mode: "keep", value: "" },
    description: { mode: "keep", value: "" },
    shootLocation: { mode: "keep", value: "" },
    credit: { mode: "keep", value: "" },
    license: { mode: "keep", value: "" },
    rightsStatus: "keep",
  };
}

function hasTagIntent(tags: BulkMetadataDraft["tags"]) {
  return tags.mode === "edit" ? Boolean(tags.add?.length || tags.remove?.length) : tags.mode !== "keep";
}

/** Trimmed, non-empty token values from an inspector edit. */
function editList(values: readonly string[] | undefined) {
  return (values ?? []).map((value) => value.trim()).filter(Boolean);
}

export function hasBulkMetadataIntent(draft: BulkMetadataDraft) {
  return (
    hasTagIntent(draft.tags) ||
    draft.rightsStatus !== "keep" ||
    BULK_TEXT_FIELDS.some((field) => draft[field].mode !== "keep")
  );
}

type TextLimits = Record<Exclude<TextField, "shootLocation">, number>;
const VIDEO_TEXT_LIMITS: TextLimits = { description: 2000, credit: 500, license: 500 };
const IMAGE_TEXT_LIMITS: TextLimits = { description: 2000, credit: 300, license: 120 };

function textErrors(field: TextField, text: string, limits: TextLimits): string[] {
  const value = text.trim();
  if (field === "shootLocation") {
    const problem = value ? shootLocationProblem(value) : "Enter where it was shot, or choose Clear this field.";
    return problem ? [problem] : [];
  }
  if (!value) return [`Enter a ${field}, or choose Clear this field.`];
  return value.length > limits[field]
    ? [`${field[0].toUpperCase() + field.slice(1)} must be ${limits[field]} characters or fewer.`]
    : [];
}

/** Photos and videos record where they were shot. PDFs and audio files do not. */
export function takesShootLocation(asset: { kind: string }): boolean {
  return asset.kind === "image" || asset.kind === "video";
}

export function buildBulkMetadataPlan(
  sourceId: string,
  assets: readonly SourceMediaAssetSummary[],
  draft: BulkMetadataDraft,
): BulkMetadataPlan {
  const errors: string[] = [];
  if (!assets.length || assets.length > MAX_BULK_VIDEOS) errors.push(`Select 1–${MAX_BULK_VIDEOS} videos.`);
  if (new Set(assets.map((asset) => asset.id)).size !== assets.length)
    errors.push("A video is selected more than once.");
  if (
    assets.some(
      (asset) =>
        asset.sourceId !== sourceId ||
        asset.kind !== "video" ||
        !Number.isSafeInteger(asset.version) ||
        asset.version < 1,
    )
  ) {
    errors.push("The selection is no longer valid for this library. Close and select the videos again.");
  }
  const edit = draft.tags.mode === "edit";
  const editAdd = edit ? editList(draft.tags.add) : [];
  const editRemove = edit ? editList(draft.tags.remove) : [];
  const tags = edit
    ? editAdd
    : draft.tags.mode === "keep" || draft.tags.mode === "clear"
      ? []
      : [
          ...new Set(
            draft.tags.value
              .split(/[,\n]/)
              .map((value) => value.trim())
              .filter(Boolean),
          ),
        ];
  if (!["keep", "clear", "edit"].includes(draft.tags.mode) && !tags.length)
    errors.push("Enter at least one tag, or choose Leave unchanged.");
  if (tags.some((tag) => tag.length > 80)) errors.push("Each tag must be 80 characters or fewer.");
  for (const field of BULK_TEXT_FIELDS) {
    if (draft[field].mode === "set") errors.push(...textErrors(field, draft[field].value, VIDEO_TEXT_LIMITS));
  }
  const entries = assets.map((asset) => {
    const changes: MetadataPatch = {};
    if (hasTagIntent(draft.tags)) {
      // Video tags match exactly: removing "interview" leaves "Interview".
      const next = edit
        ? [...new Set([...asset.tags.filter((tag) => !editRemove.includes(tag)), ...editAdd])]
        : draft.tags.mode === "add"
          ? [...new Set([...asset.tags, ...tags])]
          : draft.tags.mode === "remove"
            ? asset.tags.filter((tag) => !tags.includes(tag))
            : draft.tags.mode === "clear"
              ? []
              : tags;
      if (next.length > 30) errors.push(`${asset.name}: this change would exceed 30 tags.`);
      // Tag order has no meaning. Do not create a revision just to reorder it.
      if (next.length !== asset.tags.length || next.some((tag) => !asset.tags.includes(tag))) changes.tags = next;
    }
    for (const field of BULK_TEXT_FIELDS) {
      if (draft[field].mode === "keep") continue;
      const next = draft[field].mode === "clear" ? "" : draft[field].value.trim();
      if (next !== (asset[field] ?? "")) changes[field] = next;
    }
    if (draft.rightsStatus !== "keep" && draft.rightsStatus !== asset.rightsStatus)
      changes.rightsStatus = draft.rightsStatus;
    return { asset, changes };
  });
  return { entries, errors };
}

export function pendingBulkResults<T extends BulkAsset, P extends object>(
  plan: BulkMetadataPlan<T, P>,
): BulkResult<T, P>[] {
  return plan.entries.map((entry) => ({
    ...entry,
    status: Object.keys(entry.changes).length ? "pending" : "unchanged",
  }));
}

const MAX_IMAGE_TAGS = 20;
const MAX_IMAGE_TAG_LENGTH = 40;
const imageTagKey = (tag: string) => tag.toLocaleLowerCase("en-US");

/**
 * Keeps the first spelling of each tag in any letter case, as normalizeMediaTags and
 * functions/update-media.js do. Kept here rather than imported, so the media card and
 * selection modules that read MAX_BULK_VIDEOS do not load the upload module's requests.
 */
function dedupeImageTags(tags: readonly string[]) {
  const seen = new Set<string>();
  return tags.filter((tag) => {
    const key = imageTagKey(tag);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * The image bulk plan, applied by the cmsMediaMetadataBatch server batch. Images match tags in any letter case, as normalizeMediaTags and the server
 * do, so removing a tag removes whichever spelling an image holds and adding one it holds in
 * another spelling keeps its own. Images the role cannot edit are left out and named.
 */
export function buildImageBulkPlan(
  assets: readonly MediaAssetSummary[],
  draft: Omit<BulkMetadataDraft, "rightsStatus">,
  canEdit: (asset: MediaAssetSummary) => boolean,
): ImageBulkPlan {
  const errors: string[] = [];
  const noun = assets.some((asset) => asset.kind === "audio") ? "file" : "image";
  if (!assets.length || assets.length > MAX_BULK_IMAGES) errors.push(`Select 1–${MAX_BULK_IMAGES} ${noun}s.`);
  if (new Set(assets.map((asset) => asset.id)).size !== assets.length)
    errors.push(
      noun === "image" ? "An image is selected more than once." : "A selected file is included more than once.",
    );
  if (assets.some((asset) => !Number.isSafeInteger(asset.version) || asset.version < 1 || !asset.etag)) {
    errors.push(`The selection is no longer valid. Close and select the ${noun}s again.`);
  }
  const editable = assets.filter((asset) => canEdit(asset));
  const excluded = assets
    .filter((asset) => !canEdit(asset))
    .map((asset) => ({
      asset,
      reason: `Your role cannot edit this ${asset.kind === "audio" ? "audio file" : "image"}.`,
    }));
  if (assets.length && !editable.length) errors.push(`Your role cannot edit any of the selected ${noun}s.`);

  const key = imageTagKey;
  const mode = draft.tags.mode;
  const listed =
    mode === "edit" || mode === "keep" || mode === "clear"
      ? []
      : draft.tags.value
          .split(/[,\n]/)
          .map((value) => value.trim())
          .filter(Boolean);
  const add = mode === "edit" ? editList(draft.tags.add) : mode === "add" ? listed : [];
  const remove = new Set((mode === "edit" ? editList(draft.tags.remove) : mode === "remove" ? listed : []).map(key));
  if (["add", "remove", "replace"].includes(mode) && !listed.length)
    errors.push("Enter at least one tag, or choose Leave unchanged.");
  // The server's per-tag limit, with normalizeMediaTags's message.
  if ([...add, ...listed].some((tag) => tag.length > MAX_IMAGE_TAG_LENGTH))
    errors.push("Keep each tag under 41 characters.");
  for (const field of BULK_TEXT_FIELDS) {
    if (draft[field].mode === "set") errors.push(...textErrors(field, draft[field].value, IMAGE_TEXT_LIMITS));
  }

  const entries = editable.map((asset) => {
    const changes: ImageBulkPatch = {};
    if (hasTagIntent(draft.tags)) {
      const kept =
        mode === "replace" ? listed : mode === "clear" ? [] : asset.tags.filter((tag) => !remove.has(key(tag)));
      // The first spelling wins, so an image keeps its own spelling of a tag it already holds.
      const tags = dedupeImageTags([...kept, ...add]);
      if (tags.length > MAX_IMAGE_TAGS) errors.push(`${asset.name}: this change would exceed ${MAX_IMAGE_TAGS} tags.`);
      if (tags.length !== asset.tags.length || tags.some((tag) => !asset.tags.includes(tag))) changes.tags = tags;
    }
    for (const field of BULK_TEXT_FIELDS) {
      if (draft[field].mode === "keep" || (field === "shootLocation" && !takesShootLocation(asset))) continue;
      const next = draft[field].mode === "clear" ? "" : draft[field].value.trim();
      if (next !== (asset[field] ?? "")) changes[field] = next || null;
    }
    return { asset, changes };
  });
  return { entries, errors: [...new Set(errors)], excluded };
}
