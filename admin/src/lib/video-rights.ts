import { useEffect, useRef, useState } from "react";
import { VIDEO_BLOCK_SOURCE_ID } from "../../../packages/content-core/src/video-block";
import { useOptionalShell } from "../routes/ShellContext";
import { listSourceMedia, type SourceMediaAssetSummary } from "./source-media";

/** The reminder on the video's own page. Rights and license are optional and never block a publish (#2012). */
export function videoRightsReminder(asset: Pick<SourceMediaAssetSummary, "rightsStatus" | "license">): string | null {
  if (asset.rightsStatus === "pending") return "Rights are not confirmed for this video yet.";
  if (!asset.license?.trim()) return "This video has no license recorded yet.";
  return null;
}

export const VIDEO_MISSING_WARNING = "This video is no longer in the media library. Choose another video.";

/**
 * First reads that start within this window share one request. Every video block editor
 * mounts together on an open, so one read per video serves all of them. A refresh always
 * starts a new read, and first reads that start soon after it share that new read.
 */
const SHARE_READ_MS = 2_000;
const reads = new Map<string, { startedAt: number; result: Promise<boolean> }>();

/** Empties the shared reads. Tests call this so one test's library does not leak into the next. */
export function clearVideoReads(): void {
  reads.clear();
}

/** A failed read is no evidence that the video is gone, so it counts as present. */
function readVideoMissing(token: string, assetId: string, refresh: boolean): Promise<boolean> {
  const shared = reads.get(assetId);
  if (!refresh && shared && Date.now() - shared.startedAt < SHARE_READ_MS) return shared.result;
  const result = listSourceMedia(token, { sourceId: VIDEO_BLOCK_SOURCE_ID, assetId })
    .then((page) => !page.records.some((record) => record.id === assetId))
    .catch(() => false);
  reads.set(assetId, { startedAt: Date.now(), result });
  return result;
}

/** True when the library no longer has this video. A new `refresh` value reads it again. Nothing here blocks. */
export function useVideoMissing(assetId: string, refresh = 0): boolean {
  const getIdToken = useOptionalShell()?.getIdToken;
  const [state, setState] = useState({ assetId: "", missing: false });
  const lastRefresh = useRef<{ assetId: string; refresh: number } | null>(null);

  useEffect(() => {
    if (!assetId || !getIdToken) return;
    let current = true;
    const prior = lastRefresh.current;
    const force = refresh > 0 && (prior?.assetId !== assetId || prior.refresh !== refresh);
    lastRefresh.current = { assetId, refresh };
    void getIdToken()
      .then((token) => readVideoMissing(token, assetId, force))
      .catch(() => false)
      .then((missing) => {
        if (current) setState({ assetId, missing });
      });
    return () => {
      current = false;
    };
  }, [assetId, refresh, getIdToken]);

  // A different video never shows the old result.
  return state.assetId === assetId && state.missing;
}
