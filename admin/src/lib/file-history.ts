import type { SourceMediaAssetSummary } from "./source-media";
import type { VideoReplacementStatus } from "./source-video-replacement";

/** One time that a file, or a viewing copy made from it, was in use. */
export interface FilePeriod {
  key: string;
  kind: "file" | "viewing_copy";
  /** Null for a first file whose name was not recorded. */
  name: string | null;
  sizeBytes: number | null;
  from: string | null;
  /** Null while it is in use. */
  to: string | null;
  by: string | null;
  /** An earlier file that came back into use. */
  restored: boolean;
}

/** The server returns this many of the newest history entries. */
const HISTORY_LIMIT = 20;

/**
 * The files of a video, newest first, with each new viewing copy between them. A history entry names
 * the file that went into use, so a file's end is the start of the next one. Requests are left out,
 * because a request alone puts nothing into use.
 */
export function videoFilePeriods(
  status: Pick<VideoReplacementStatus, "history" | "asset">,
  asset: Pick<SourceMediaAssetSummary, "createdAt" | "uploadedBy">,
): { periods: FilePeriod[]; older: boolean } {
  const changes = status.history.filter(({ action }) => action === "replace" || action === "rollback");
  const older = status.history.length >= HISTORY_LIMIT;
  const periods: FilePeriod[] = [];
  let next: (typeof changes)[number] | undefined;
  let nextCopy: (typeof changes)[number] | undefined;
  for (const change of changes) {
    const copy = change.scope === "viewing_copy";
    // A new file brings its own viewing copy, so it also ends the copy before it.
    const end = copy ? nextCopy : next;
    periods.push({
      key: `${change.at}-${periods.length}`,
      kind: copy ? "viewing_copy" : "file",
      name: change.originalName,
      sizeBytes: copy ? null : next ? (next.previousSizeBytes ?? null) : status.asset.sizeBytes,
      from: change.at,
      to: end?.at ?? null,
      by: change.by,
      restored: change.action === "rollback",
    });
    nextCopy = change;
    if (!copy) next = change;
  }
  // The oldest listed file has no row when its own start is not in the list. A video whose listed
  // changes never touched the file still shows the file in use.
  if (!older || !next) {
    periods.push({
      key: "first",
      kind: "file",
      name: next ? null : status.asset.originalName,
      sizeBytes: next ? (next.previousSizeBytes ?? null) : status.asset.sizeBytes,
      from: older ? null : asset.createdAt,
      to: next?.at ?? null,
      by: older ? null : (asset.uploadedBy?.name ?? null),
      restored: false,
    });
  }
  return { periods, older };
}
