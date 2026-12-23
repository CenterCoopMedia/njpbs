import { isPublicPageId } from "../../../packages/content-core/src/public-pages";
import { isRecordKind } from "./content-vocab";
import type { MediaUsageItem } from "./functions-media-types";
import { adminSettingsPath, editPagePath, editRecordPath, postTemplatesPath, spotlightArchivePath } from "./routes";

/** Where staff open the content that uses a library file, or undefined when it has no page of its own. */
export function mediaUsagePath({
  collection,
  documentId,
  recordType,
}: Pick<MediaUsageItem, "collection" | "documentId" | "recordType">): string | undefined {
  if (collection === "cmsPosts" && recordType && isRecordKind(recordType))
    return editRecordPath(recordType, documentId);
  if (collection === "cmsPages" && isPublicPageId(documentId)) return editPagePath(documentId);
  if (collection === "cmsPostTemplates") return postTemplatesPath(documentId);
  if (collection === "cmsSettings") return adminSettingsPath();
  if (collection === "spotlightArchiveStories") return spotlightArchivePath();
  return undefined;
}
