import { postFunction } from "./functions";
import type { SourceMediaAssetSummary } from "./source-media";

/** What a change covers: the original file, or only the viewing copy made from it. */
export type VideoReplacementScope = "file" | "viewing_copy";

export interface VideoReplacementStatus {
  asset: SourceMediaAssetSummary;
  scope?: VideoReplacementScope;
  state: string;
  errorCode: string | null;
  lastAction: "replace" | "rollback" | null;
  migrationPending: boolean;
  transcriptPending: boolean;
  previous: { id: string; scope?: VideoReplacementScope; originalName: string; expiresAt: string } | null;
  /** The 14 days to restore the previous version have ended. Its private files stay in storage. */
  previousExpired?: boolean;
  history: {
    action: string;
    scope?: VideoReplacementScope;
    at: string;
    by: string;
    originalName: string;
    /** Size of the file that was in use before this change. */
    previousSizeBytes?: number;
  }[];
  /** True when the video has older entries than the history holds. */
  olderHistory: boolean;
}
export function getVideoReplacement(token: string, assetId: string) {
  return postFunction<VideoReplacementStatus>(
    "cmsGetSourceVideoReplacement",
    token,
    { sourceId: "video-library", assetId },
    {},
    { appCheck: true },
  );
}
export function rollbackVideoReplacement(token: string, assetId: string, expectedVersion: number) {
  return postFunction<{ asset: SourceMediaAssetSummary }>(
    "cmsRollbackSourceVideoReplacement",
    token,
    { sourceId: "video-library", assetId, expectedVersion, confirmed: true },
    {},
    { appCheck: true },
  );
}
/** A repeated request joins the conversion that is already running. */
export function requestVideoViewingCopy(token: string, assetId: string, expectedVersion: number) {
  return postFunction<{ asset: SourceMediaAssetSummary }>(
    "cmsRequestVideoViewingCopy",
    token,
    { sourceId: "video-library", assetId, expectedVersion, confirmed: true },
    {},
    { appCheck: true },
  );
}
