import { createRequire } from "node:module";
import type { App } from "firebase-admin/app";
import type { Firestore } from "firebase-admin/firestore";
import { capturePreviewSchedule } from "./preview-schedule-capture.ts";

const { createPostBackgroundStorage } = createRequire(import.meta.url)(
  "../../functions/lib/post-background-storage.js",
);

/** The private files that a preview reads for Schedule and Data Hub Pages. A
 * preview runtime starts a named Firebase app only, so each read must use it. */
export function previewBackgroundReaders(firestore: Firestore, bucket: string, app: App) {
  const storage = createPostBackgroundStorage(bucket, app);
  return {
    readSchedule: () => capturePreviewSchedule({ firestore, storage }),
    readReportingInput: (key: string): Promise<Buffer> =>
      storage.get(key, { signal: AbortSignal.timeout(10_000), maxBytes: 16 * 1024 * 1024 }),
  };
}
