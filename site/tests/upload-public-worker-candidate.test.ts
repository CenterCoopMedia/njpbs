// @vitest-environment node

import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  main,
  retryWorkerVersionReceipt,
  uploadCloudflareReleaseCandidate,
} from "../scripts/upload-public-worker-candidate";
import { findExactRecentWorkerVersion } from "../src/lib/public-worker-version-recovery";
import {
  publicPostRendererRelease,
  publicWorkerCandidateRendererContract,
} from "../scripts/public-post-renderer-release";
import { privatePairReaderCapabilities } from "../../packages/content-core/src/private-pair-http.mjs";

const { projectCloudflareWorkerVersion } = createRequire(import.meta.url)(
  "../../functions/lib/public-worker-candidate.js",
);
const VERSION_ID = "11111111-1111-4111-8111-111111111111";
const TAG = "cms-g8-aaaaaaaaaaaaaaaa";
const MESSAGE = "exact candidate";

afterEach(() => vi.unstubAllEnvs());

function version(overrides: Record<string, unknown> = {}) {
  return {
    id: VERSION_ID,
    annotations: {
      "workers/tag": TAG,
      "workers/message": MESSAGE,
    },
    ...overrides,
  };
}

it("projects the renderer seal into the Post candidate and private pair capability", () => {
  const sha = "a".repeat(40);
  const seal = publicPostRendererRelease(sha, "production", {});
  const { variables, pageReaderVersion } = publicWorkerCandidateRendererContract(seal, sha);
  const candidate = projectCloudflareWorkerVersion(
    version({
      metadata: { source: "wrangler", created_on: "2026-08-27T20:00:00.000Z" },
      annotations: { "workers/tag": TAG, "workers/message": MESSAGE, "workers/triggered_by": "version_upload" },
      resources: {
        script: {},
        script_runtime: { assets: { run_worker_first: true } },
        bindings: [
          ...Object.entries(variables).map(([name, text]) => ({ name, text, type: "plain_text" })),
          { name: "ASSETS", type: "assets" },
          { name: "CMS_API", type: "service", service: "njpbs-cms-api", entrypoint: "PublicContentEntrypoint" },
        ],
      },
    }),
    { tag: TAG, message: MESSAGE },
  );

  const spanishPost = seal.spanishPostVersion === 1 ? { spanishPostVersion: 1 } : {};
  expect(candidate.noBuildPost).toEqual({
    schemaVersion: 2,
    families: ["posts"],
    rendererSha: sha,
    enabled: true,
    authoritative: true,
    dataFigureVersion: 1,
    electionResultsVersion: 2,
    liveBlogVersion: 1,
    ...spanishPost,
  });
  expect(variables.SPANISH_POST_VERSION).toBe(seal.spanishPostVersion === 1 ? "1" : "0");
  expect(pageReaderVersion).toBe(seal.pageReaderVersion);
  expect(privatePairReaderCapabilities(sha).post).toEqual({
    dataFigureVersion: 1,
    electionResultsVersion: 2,
    liveBlogVersion: 1,
    ...spanishPost,
  });
});

it("refuses a runner upload whose Firebase account belongs to another project before reading the artifact", async () => {
  const account = (projectId: string) =>
    JSON.stringify({
      type: "service_account",
      project_id: projectId,
      client_email: "uploader@example.invalid",
      private_key: "-----BEGIN PRIVATE KEY-----\nx\n-----END PRIVATE KEY-----\n",
    });
  const upload = (projectId: string) =>
    uploadCloudflareReleaseCandidate({
      artifactReceiptPath: "/missing/artifact-inventory.json",
      preparedArtifactPath: "/missing/prepared-worker.json",
      environment: {
        CMS_DEPLOYMENT_ENVIRONMENT: "development",
        CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
        CMS_DEV_CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
      },
      credentials: {
        cloudflareApiToken: "t".repeat(40),
        firebaseServiceAccount: account(projectId),
        previewStorage: JSON.stringify({ accessKeyId: "k".repeat(32), secretAccessKey: "s".repeat(64) }),
      },
    });
  await expect(upload("njpbs-site")).rejects.toThrow("Firebase credential");
  // The development account passes the credential checks and stops only at the missing artifact.
  await expect(upload("njpbs-site-dev")).rejects.toThrow("prepared public Worker artifact");
});

describe("public Worker candidate recovery", () => {
  it("validates the CLI pilot environment before credentials or upload", async () => {
    vi.stubEnv("NO_BUILD_POST_ID", "pilot-post");
    vi.stubEnv("NO_BUILD_POST_ENABLED", "true");
    vi.stubEnv("NO_BUILD_POST_BACKGROUND_BUCKET", undefined);
    await expect(main(["/unused/artifact.json", "/unused/prepared.json"])).rejects.toThrow(
      "The instant publication configuration is invalid",
    );
  });

  it("retries a delayed Cloudflare version receipt without another upload", async () => {
    let attempts = 0;
    const delays: number[] = [];
    const receipt = await retryWorkerVersionReceipt(
      async () => {
        attempts += 1;
        if (attempts < 3) throw new Error("version receipt is not ready");
        return { workerVersionId: VERSION_ID };
      },
      async (delayMs) => {
        delays.push(delayMs);
      },
    );

    expect(receipt).toEqual({ workerVersionId: VERSION_ID });
    expect(attempts).toBe(3);
    expect(delays).toEqual([2_000, 5_000]);
  });

  it("reuses one version with the exact deterministic annotations", () => {
    expect(
      findExactRecentWorkerVersion(
        [
          version({ id: VERSION_ID.toUpperCase() }),
          version({
            id: "22222222-2222-4222-8222-222222222222",
            annotations: {
              "workers/tag": "another-tag",
              "workers/message": "another candidate",
            },
          }),
        ],
        TAG,
        MESSAGE,
      ),
    ).toBe(VERSION_ID);
  });

  it("returns null when no recent version has the candidate tag", () => {
    expect(findExactRecentWorkerVersion([], TAG, MESSAGE)).toBeNull();
  });

  it.each([
    ["a non-list receipt", {}],
    [
      "a conflicting message",
      [
        version({
          annotations: {
            "workers/tag": TAG,
            "workers/message": "wrong candidate",
          },
        }),
      ],
    ],
    ["an invalid version id", [version({ id: "latest" })]],
    [
      "a duplicate tag",
      [
        version(),
        version({
          id: "22222222-2222-4222-8222-222222222222",
        }),
      ],
    ],
  ])("rejects %s", (_label, receipt) => {
    expect(() => findExactRecentWorkerVersion(receipt, TAG, MESSAGE)).toThrow();
  });
});
