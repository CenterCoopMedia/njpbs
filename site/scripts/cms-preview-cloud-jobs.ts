import type { App } from "firebase-admin/app";
import type { Firestore } from "firebase-admin/firestore";
import type { createCmsPreviewCloudStorage } from "./cms-preview-cloud-storage.ts";
import type { startCmsPreviewSerializerService } from "./cms-preview-serializer-service.ts";
import { previewBackgroundReaders } from "./preview-background-readers.ts";
import type { PreviewStartup } from "./preview-diagnostics.ts";
import { processCmsPreview, removePrivatePreviewJob } from "./process-cms-preview.ts";
import { uploadPrivatePreview } from "./upload-private-preview.mjs";

type ServiceDependencies = NonNullable<Parameters<typeof startCmsPreviewSerializerService>[0]["dependencies"]>;
// The files of one preview are small, so the round trips set the upload time.
const UPLOAD_CONCURRENCY = 24;

/** The job steps of a cloud container, for the single and the paired runtime.
 *
 * The launcher proves the exact clean checkout, the sealed templates and the
 * sandbox once, before it loads this module. The image is disposable, and each
 * render mounts the source read-only and checks every sealed template again.
 * A job therefore only has to name the commit that was proven at start.
 */
export function cloudPreviewJobs({
  firestore,
  storage,
  rendererSha,
  startup,
  backgroundBucket,
  app,
}: {
  firestore: Firestore;
  storage: ReturnType<typeof createCmsPreviewCloudStorage>;
  rendererSha: string;
  startup?: () => PreviewStartup;
  backgroundBucket: string;
  app: App;
}): ServiceDependencies {
  const assertSource = async (requestedSha: string) => {
    if (requestedSha !== rendererSha) throw new Error("The preview job names another renderer source");
  };
  return {
    assertSource,
    process: (options) =>
      processCmsPreview({
        ...options,
        inputStorage: storage,
        startup,
        dependencies: {
          assertSource,
          readPublicContext: (onRefreshing) => storage.readEditorialPublicContext(firestore, onRefreshing),
          ...previewBackgroundReaders(firestore, backgroundBucket, app),
        },
      }),
    upload: (artifact, options) =>
      uploadPrivatePreview(artifact, { ...options, client: storage.client, concurrency: UPLOAD_CONCURRENCY }),
    cleanup: async (stateDirectory, queueId) => {
      await storage.remove(queueId);
      await removePrivatePreviewJob(stateDirectory, queueId);
    },
  };
}
