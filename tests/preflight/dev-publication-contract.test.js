import { describe, expect, it } from "vitest";
import candidate from "../../functions/lib/public-worker-candidate.js";
import targetContract from "../../functions/lib/publication-target.js";

const versionId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const queueId = "A1b2C3d4E5f6G7h8I9j0";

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
