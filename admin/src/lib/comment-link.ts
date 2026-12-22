import type { MediaAssetRef } from "./media-identity";
import { mediaCommentLink } from "./media-permalink";
import { mediaImagesPath, mediaVideosPath, mediaVoiceoversPath } from "./routes";

export type CommentedItemKind = "image" | "document" | "audio" | "video";

/** Opens a library item at a comment. The server builds the same address for email (functions/lib/media-alert-link.js). */
export function itemCommentLink(ref: MediaAssetRef, itemKind: CommentedItemKind, commentId: string): string {
  const path =
    ref.backend === "s3"
      ? mediaVideosPath(ref.sourceId)
      : itemKind === "audio"
        ? mediaVoiceoversPath()
        : mediaImagesPath();
  return mediaCommentLink(path, ref.id, commentId);
}
