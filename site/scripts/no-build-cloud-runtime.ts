import path from "node:path";
import type { PreviewStorageCredential } from "./cms-preview-storage-credential";
import { createRequire } from "node:module";
import type { Firestore } from "firebase-admin/firestore";
import type { App } from "firebase-admin/app";
import { cloudExternalRefresh } from "./cloud-external-refresh";
import { createSpotlightImageStorage } from "./spotlight-image-cache.mjs";
import { cloudEditorialPreviewRetention } from "./cloud-editorial-preview-retention";
import { noBuildPostMaintenance } from "./no-build-post-background";
import { startNoBuildPostMaintenanceService } from "./no-build-post-maintenance-service";
import { buildNoBuildCloudBackground } from "./build-no-build-cloud-background";
import { startPublicWorkerDeploymentReconciliationOwner } from "./public-worker-deployment-reconciliation-owner";
import { runNoBuildCloudRelease } from "./no-build-cloud-release";
import { createCmsPublicationCloudStorage } from "./cms-publication-cloud-storage";
import { safeExternalErrorIdentity } from "./cms-publication-error-identity";
import type { MediaManagerCredential } from "./frozen-publication";
import type { PublicationTarget } from "../../functions/lib/publication-target";
import type { PublicationAccess } from "./activate-public-worker-candidate";

const require = createRequire(import.meta.url);
const { readNoBuildCloudWork, cloudBillingPaused } = require("../../functions/lib/no-build-cloud-work");
const { cloudDueQueries } = require("../../functions/lib/no-build-cloud-due-queries");

function reportBackgroundFailure(stage: "work discovery" | "maintenance" | "release", error: unknown) {
  const identity = safeExternalErrorIdentity(error);
  console.error(`Cloud background ${stage} failed${identity ? ` (${identity})` : ""}`);
}

/** The cloud runtime never constructs a legacy serializer or claims its queue. */
export function startNoBuildCloudRuntime({
  firestore,
  firebaseApp,
  commitSha,
  serializerId,
  stateDirectory,
  buildEnvironment,
  cloudflareApiToken,
  storage,
  previewStorageCredential,
  mediaManagerCredential,
  spotlightImageStorageFactory,
  target,
  publicationAccess,
}: {
  firestore: Firestore;
  firebaseApp: App;
  commitSha: string;
  serializerId: string;
  target?: PublicationTarget;
  publicationAccess?: PublicationAccess;
  stateDirectory: string;
  buildEnvironment: Record<string, string | undefined>;
  cloudflareApiToken: string;
  previewStorageCredential: PreviewStorageCredential;
  mediaManagerCredential: MediaManagerCredential;
  spotlightImageStorageFactory?: (signal: AbortSignal) => ReturnType<typeof createSpotlightImageStorage>;
  storage: ReturnType<typeof createCmsPublicationCloudStorage>;
}) {
  const runtime = { owner: "cloudflare" as const, release: commitSha };
  const paused = () =>
    cloudBillingPaused({
      runtime,
      read: async (document: string) => (await firestore.doc(document).get()).data() ?? null,
    });
  if (target !== undefined && target.environment !== storage.target.environment)
    throw new Error("Cloud runtime storage belongs to another publication target");
  const access = publicationAccess ? { publicationAccess } : {};
  const owner = startPublicWorkerDeploymentReconciliationOwner({
    firestore,
    cloudflareApiToken,
    runtime,
    ...(target ? { target } : {}),
    ...access,
  });
  const distDirectory = path.join(stateDirectory, "background", "dist");
  const maintain = noBuildPostMaintenance({
    firestore,
    firebaseApp,
    commitSha,
    stateDirectory,
    distDirectory,
    buildEnvironment,
    runtime,
    serializerId,
    mediaManagerCredential,
    backgroundBucket: storage.target.backgroundBucket,
    onPreviewProjection: () => kickPreview(),
    buildPublication: (input, recordTimings) => buildNoBuildCloudBackground(input, distDirectory, recordTimings),
  });
  const refresh = cloudExternalRefresh({
    firestore,
    firebaseApp,
    runtime,
    serializerId,
    backgroundBucket: storage.target.backgroundBucket,
    stateDirectory,
    buildEnvironment,
    mediaManagerCredential,
    spotlightImageStorageFactory,
  });
  const retainPreview = cloudEditorialPreviewRetention({
    firestore,
    firebaseApp,
    runtime,
    serializerId,
    backgroundBucket: storage.target.backgroundBucket,
    stateDirectory,
    previewStorageCredential,
    ...(target ? { target } : {}),
    ...access,
  });
  let stopped = false;
  let refreshWork: Promise<void> | null = null;
  let previewWork: Promise<void> | null = null;
  let releaseWork: Promise<void> | null = null;
  let failRelease!: (error: unknown) => void;
  const releaseFailed = new Promise<never>((_, no) => {
    failRelease = no;
  });
  // A release waits for Cloudflare's answer with no clock (#1030), so it runs
  // beside the maintenance drain: staff publication passes go on while it
  // waits. A failed release still ends the runtime, as it did in the drain.
  const kickRelease = () => {
    if (!stopped && !releaseWork) {
      releaseWork = runNoBuildCloudRelease({
        firestore,
        storage,
        serializerId,
        commitSha,
        stateDirectory,
        cloudflareApiToken,
        previewStorageCredential,
        ...(target ? { target } : {}),
        ...access,
      })
        .catch((error) => {
          reportBackgroundFailure("release", error);
          failRelease(error);
        })
        .finally(() => {
          releaseWork = null;
        });
    }
  };
  const kickPreview = () => {
    if (!stopped && !previewWork) {
      previewWork = Promise.resolve()
        .then(async () => ((await paused()) || stopped ? false : retainPreview()))
        .then(() => {})
        .catch(() => {
          console.error("Editorial preview retention failed; durable preview health remains authoritative");
        })
        .finally(() => {
          previewWork = null;
        });
    }
  };
  const kickRefresh = () => {
    if (!stopped && !refreshWork) {
      refreshWork = Promise.resolve()
        .then(async () => {
          if (!(await paused()) && !stopped) await refresh();
        })
        .catch(() => {
          console.error("Cloud external refresh failed; durable refresh health remains authoritative");
        })
        .finally(() => {
          refreshWork = null;
        });
    }
  };
  const service = startNoBuildPostMaintenanceService({
    firestore,
    onWake: kickRefresh,
    maintain: async () => {
      if ((await paused()) || stopped) return;
      const work = await readNoBuildCloudWork({
        runtime,
        read: async (document: string) => (await firestore.doc(document).get()).data() ?? null,
        ...cloudDueQueries(firestore),
      }).catch((error: unknown) => {
        reportBackgroundFailure("work discovery", error);
        // Retention checks its own selector, source and checkpoint before it claims work.
        kickPreview();
      });
      if (work?.previewContext) kickPreview();
      if (work?.maintenance) {
        await maintain().catch((error) => reportBackgroundFailure("maintenance", error));
      }
      const pointer = (await firestore.doc("system/publicDeployment").get()).data();
      if (pointer?.state === "idle") kickRelease();
    },
  });
  const stop = () => {
    stopped = true;
    service.stop();
    owner.stop();
  };
  const closed = (async () => {
    try {
      await Promise.race([service.closed, owner.closed, releaseFailed]);
    } finally {
      stop();
      await Promise.allSettled([service.closed, owner.closed, refreshWork, previewWork, releaseWork]);
    }
    return { reason: "stopped" as const };
  })();
  return {
    stop,
    closed,
    wake: service.wake,
    isRunning: () => service.isRunning() || refreshWork !== null || previewWork !== null || releaseWork !== null,
  };
}
