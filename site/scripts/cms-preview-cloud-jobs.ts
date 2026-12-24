import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { App } from "firebase-admin/app";
import type { Firestore } from "firebase-admin/firestore";
import type { createCmsPreviewCloudStorage } from "./cms-preview-cloud-storage.ts";
import type { startCmsPreviewSerializerService } from "./cms-preview-serializer-service.ts";
import { previewBackgroundReaders } from "./preview-background-readers.ts";
import type { PreviewStartup } from "./preview-diagnostics.ts";
import {
  buildPrivatePreview,
  previewRendererSettings,
  processCmsPreview,
  removePrivatePreviewJob,
  startPrivateRender,
} from "./process-cms-preview.ts";
import { uploadPrivatePreview } from "./upload-private-preview.mjs";

type ServiceDependencies = NonNullable<Parameters<typeof startCmsPreviewSerializerService>[0]["dependencies"]>;
// The files of one preview are small, so the round trips set the upload time.
const UPLOAD_CONCURRENCY = 24;

/** Keeps one renderer process ready for the next preview. Loading the templates
 * takes most of a short render, and it can happen before the preview is asked
 * for. A process that already ended is replaced, so a preview never depends on
 * the waiting one. */
export function waitingRenderer(stateDirectory: string, rendererSha: string, deploymentEnvironment?: string) {
  const start = async () => {
    const renderers = path.join(stateDirectory, "renderers");
    await mkdir(renderers, { recursive: true, mode: 0o700 });
    return startPrivateRender(
      previewRendererSettings(rendererSha, deploymentEnvironment),
      path.join(renderers, randomUUID()),
    );
  };
  let waiting: ReturnType<typeof start> | undefined;
  return {
    prepare: () => {
      waiting ??= start();
      void waiting.catch(() => undefined);
    },
    /** Hands the process to one preview. No later preview can get the same one. */
    take: async () => {
      const taken = waiting;
      waiting = undefined;
      const renderer = await taken?.catch(() => undefined);
      if (renderer && !renderer.ended()) return renderer;
      await renderer?.stop();
      return start();
    },
  };
}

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
  signal,
  backgroundBucket,
  app,
  stateDirectory,
  deploymentEnvironment,
}: {
  stateDirectory: string;
  deploymentEnvironment?: string;
  firestore: Firestore;
  storage: ReturnType<typeof createCmsPreviewCloudStorage>;
  rendererSha: string;
  startup?: () => PreviewStartup;
  signal: AbortSignal;
  backgroundBucket: string;
  app: App;
}): ServiceDependencies {
  const assertSource = async (requestedSha: string) => {
    if (requestedSha !== rendererSha) throw new Error("The preview job names another renderer source");
  };
  const renderer = waitingRenderer(stateDirectory, rendererSha, deploymentEnvironment);
  renderer.prepare();
  return {
    assertSource,
    process: async (options) => {
      try {
        return await processCmsPreview({
          ...options,
          inputStorage: storage,
          startup,
          signal,
          dependencies: {
            assertSource,
            build: (environment, outputDirectory) => buildPrivatePreview(environment, outputDirectory, renderer.take),
            readPublicContext: (onRefreshing) => storage.readEditorialPublicContext(firestore, onRefreshing),
            ...previewBackgroundReaders(firestore, backgroundBucket, app),
          },
        });
      } finally {
        renderer.prepare();
      }
    },
    upload: (artifact, options) =>
      uploadPrivatePreview(artifact, { ...options, client: storage.client, concurrency: UPLOAD_CONCURRENCY }),
    cleanup: async (stateDirectory, queueId) => {
      await storage.remove(queueId);
      await removePrivatePreviewJob(stateDirectory, queueId);
    },
  };
}
