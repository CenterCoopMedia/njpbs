import { liveBlogVideoBlocks } from "../../../packages/content-core/src/live-blog";
import { videosForPublication } from "./publication-video-set";
import { cmsSaveContent, type SaveContentRequest } from "./functions";
import { publishSourceVideo } from "./source-media";
import { failureMessage } from "./upload-failure";

export { videosForPublication, type PublicationVideo } from "./publication-video-set";

/** What staff read after a publish or a schedule. Captions never hold up a publication. */
export function captionsReminder(assetIds: readonly string[] | undefined): string | null {
  if (!assetIds?.length) return null;
  return assetIds.length === 1
    ? "This video has no approved captions."
    : `${assetIds.length} videos have no approved captions.`;
}

export const COPYING_VIDEO_MESSAGE = "Copying video to the public site…";

export interface PublicationVideoOptions {
  /** The stored blocks of the version to publish or schedule. */
  blocks?: unknown;
  leadMedia?: unknown;
  liveBlog?: unknown;
  onProgress?: (message: string) => void;
}

/**
 * Entry videos a direct live update must copy: those not already in the public live
 * blog. Existing public copies remain, and the copy endpoint needs Publish access.
 */
export function newLiveBlogVideoBlocks(liveBlog: unknown, publishedLiveBlog: unknown) {
  const published = new Set(liveBlogVideoBlocks(publishedLiveBlog).map((block) => block.data.assetId));
  return liveBlogVideoBlocks(liveBlog).filter((block) => !published.has(block.data.assetId));
}

export function videoAssetIdsForPublication(blocks: unknown, leadMedia?: unknown, liveBlog?: unknown): string[] {
  return videosForPublication(blocks, leadMedia, liveBlog).map((video) => video.assetId);
}

/**
 * A publish or schedule save. It first copies each visible video to the public site, one at
 * a time, and stops before the save when a copy fails. A draft save sends no copy request.
 * The result names the videos without approved captions.
 */
export async function saveContentWithPublicVideos(
  idToken: string,
  body: SaveContentRequest,
  options: PublicationVideoOptions = {},
) {
  const videosWithoutCaptions: string[] = [];
  if (body.publish === true || typeof body.scheduleAt === "string") {
    const assetIds = videoAssetIdsForPublication(options.blocks, options.leadMedia, options.liveBlog);
    if (!assetIds.length) return { ...(await cmsSaveContent(idToken, body)), videosWithoutCaptions };
    const { collection, id } = body;
    if (!id || (collection !== "cmsPages" && collection !== "cmsPosts")) {
      throw new Error("Save this content before publishing its videos.");
    }
    options.onProgress?.(COPYING_VIDEO_MESSAGE);
    for (const assetId of assetIds) {
      try {
        const { approvedCaptions } = await publishSourceVideo(idToken, assetId, { collection, id });
        if (approvedCaptions === false) videosWithoutCaptions.push(assetId);
      } catch (error) {
        const reason = failureMessage(error, "The request failed. Try again.");
        throw new Error(`The video could not be copied to the public site: ${reason}`);
      }
    }
    options.onProgress?.("");
  }
  return { ...(await cmsSaveContent(idToken, body)), videosWithoutCaptions };
}
