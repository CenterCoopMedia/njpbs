// @vitest-environment node
import { tmpdir } from "node:os";
import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ upload: vi.fn(), claim: vi.fn() }));
vi.mock("../scripts/upload-private-preview.mjs", () => ({ uploadPrivatePreview: mocks.upload }));
vi.mock("../scripts/process-cms-preview.ts", async (original) => ({
  ...(await original<typeof import("../scripts/process-cms-preview")>()),
  startPrivateRender: vi.fn(() => Promise.reject(new Error("no sandbox in this test"))),
}));
import { cloudPreviewJobs } from "../scripts/cms-preview-cloud-jobs";

const rendererSha = "a".repeat(40);
const client = { send: vi.fn() };
const jobs = () =>
  cloudPreviewJobs({
    stateDirectory: tmpdir(),
    firestore: { runTransaction: mocks.claim } as never,
    storage: { client, readEditorialPublicContext: vi.fn() } as never,
    rendererSha,
    signal: new AbortController().signal,
    backgroundBucket: "synthetic",
    app: {} as never,
  });
beforeEach(() => vi.clearAllMocks());

it("stops a job that names another commit before its claim", async () => {
  const claim = {
    queueId: "11111111111111111111",
    rendererSha: "b".repeat(40),
    serializerId: "preview-owner",
    claimToken: "22222222-2222-4222-8222-222222222222",
  };
  const job = {
    firestore: { runTransaction: mocks.claim } as never,
    claim,
    stateDirectory: "/unused",
    upload: vi.fn(),
  };
  await expect(jobs().process!(job)).rejects.toThrow("names another renderer source");
  expect(mocks.claim).not.toHaveBeenCalled();
  await expect(jobs().assertSource!("b".repeat(40))).rejects.toThrow("names another renderer source");
  await expect(jobs().assertSource!(rendererSha)).resolves.toBeUndefined();
});

it("uploads through the open storage connections of the container", async () => {
  const artifact = {} as never;
  const target = {} as never;
  await jobs().upload!(artifact, { target });
  expect(mocks.upload).toHaveBeenCalledExactlyOnceWith(artifact, { target, client, concurrency: 24 });
});
