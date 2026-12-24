import { describe, expect, it } from "vitest";
import dispatch from "../../functions/lib/cms-publish-dispatch.js";
import candidate from "../../functions/lib/public-worker-candidate.js";
import targetContract from "../../functions/lib/publication-target.js";

const versionId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const queueId = "A1b2C3d4E5f6G7h8I9j0";
const devActor = "njpbs-dev-publisher[bot]";
const payload = { queueId, triggeredBy: "editor" };
const devEnvironment = { CMS_DEPLOYMENT_ENVIRONMENT: "development", GCLOUD_PROJECT: "njpbs-site-dev", CMS_PUBLISH_TRANSPORT: "github" };
const request = { eventName: "repository_dispatch", action: "cms_dev_publish", ref: "refs/heads/main", sender: devActor, actor: devActor,
  payload: { ...payload, environment: "development", projectId: "njpbs-site-dev", transport: "github" } };

describe("development dispatch boundary", () => {
  it("selects the dev event only for the complete dev tuple", () => {
    expect(dispatch.buildDispatchPayload(payload, devEnvironment)).toEqual({ event_type: "cms_dev_publish", client_payload: request.payload });
    for (const change of [{ GCLOUD_PROJECT: "njpbs-site" }, { CMS_PUBLISH_TRANSPORT: "serializer" }, { GCLOUD_PROJECT: "" }]) {
      expect(() => dispatch.buildDispatchPayload(payload, { ...devEnvironment, ...change })).toThrow();
    }
    expect(() => dispatch.buildDispatchPayload(payload, { GCLOUD_PROJECT: "njpbs-site-dev" })).toThrow();
  });
  it("refuses to create a production GitHub payload", () => {
    expect(() => dispatch.buildDispatchPayload(payload, { GCLOUD_PROJECT: "njpbs-site" })).toThrow();
  });
  it("production rejects a dev event, sender or project even when the other fields look valid", () => {
    const production = { ...request, action: "cms_publish", sender: "fixture-user", actor: "fixture-user", payload };
    expect(() => dispatch.assertPublishDispatch(production, "production", devActor)).toThrow();
    for (const change of [{ action: "cms_dev_publish" }, { sender: devActor }, { actor: devActor },
      { payload: request.payload }, { ref: "refs/heads/feature" }]) {
      expect(() => dispatch.assertPublishDispatch({ ...production, ...change }, "production", devActor)).toThrow();
    }
  });
  it("dev requires its own identity, main, project and transport", () => {
    expect(() => dispatch.assertPublishDispatch(request, "development", devActor)).not.toThrow();
    for (const change of [{ sender: "fixture-user" }, { actor: "fixture-user" }, { action: "cms_publish" },
      { payload: { ...request.payload, projectId: "njpbs-site" } }, { payload: { ...request.payload, transport: "serializer" } },
      { payload: { ...request.payload, queueId: "../invalid" } }]) {
      expect(() => dispatch.assertPublishDispatch({ ...request, ...change }, "development", devActor)).toThrow();
    }
    expect(() => dispatch.assertPublishDispatch(request, "development", "fixture-user")).toThrow();
  });
});

describe("development publication target and receipts", () => {
  it("isolates development cache tags and refuses mixed targets or malformed slugs", () => {
    const target = targetContract.publicationTarget("development");
    for (const slug of ["pilot-story", "background"]) {
      expect(targetContract.publicationPostCacheTag(target, slug)).toBe(`njpbs-dev-post-${slug}`);
      expect(targetContract.publicationPostCacheTag(targetContract.publicationTarget("production"), slug)).toBe(`njpbs-post-${slug}`);
    }
    expect(() => targetContract.publicationPostCacheTag({ ...target, origin: "https://njpbs.org" }, "background")).toThrow();
    for (const slug of ["", "/posts/pilot/", "bad,tag", "bad--tag", "x".repeat(1001)]) {
      expect(() => targetContract.publicationPostCacheTag(target, slug)).toThrow();
    }
  });
  it("requires an exact dev worker, source and family capability in generic candidate evidence", () => {
    const sha = "a".repeat(40);
    const target = targetContract.publicationTarget("development");
    const receipt = { schemaVersion: 1, buildBatchId: "cms-" + queueId, generation: 1, commitSha: sha,
      workerName: "template-dev-public", workerVersionId: versionId, versionCreatedOn: "2026-10-10T00:00:00.000Z",
      artifactDigest: "b".repeat(64), artifactReceiptDigest: "c".repeat(64), publicationReceiptDigest: "d".repeat(64),
      mediaManifestDigest: "e".repeat(64), artifactFileCount: 3, artifactBytes: 300, wranglerVersion: "4.134.0",
      runtime: { owner: "cloudflare", release: sha },
      noBuildPost: { schemaVersion: 2, rendererSha: sha, families: ["posts"], enabled: true, authoritative: true } };
    receipt.workerVersionTag = candidate.publicWorkerCandidateTag(receipt);
    expect(candidate.projectPublicWorkerCandidateInput(receipt, { target })).toMatchObject(receipt);
    for (const change of [{ workerName: "njpbs-production" }, { workerVersionTag: "foreign" },
      { artifactReceiptDigest: "invalid" }, { mediaManifestDigest: "invalid" },
      { runtime: { owner: "cloudflare", release: "f".repeat(40) } },
      { noBuildPost: { ...receipt.noBuildPost, rendererSha: "f".repeat(40) } }]) {
      expect(() => candidate.projectPublicWorkerCandidateInput({ ...receipt, ...change }, { target })).toThrow();
    }
  });
});
