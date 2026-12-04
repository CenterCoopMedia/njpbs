import { describe, expect, it, vi } from "vitest";
import { readBackWorkerVersion } from "../../scripts/lib/cloudflare-worker-readback.mjs";
import { WriteNotReadBack } from "../../scripts/lib/provider-call.mjs";

const OLD = "11111111-1111-4111-8111-111111111111";
const NEW = "22222222-2222-4222-8222-222222222222";
const serving = version => ({ success: true, result: { deployments: [{ id: "d1", versions: [{ version_id: version, percentage: 100 }] }] } });

describe("Worker version readback", () => {
  it("completes when the provider serves the printed version to all traffic", async () => {
    const readDeployment = vi.fn().mockResolvedValueOnce(serving(OLD)).mockResolvedValue(serving(NEW));
    const wait = vi.fn().mockResolvedValue();
    await expect(readBackWorkerVersion({ script: "njpbs-cms-api", version: NEW, readDeployment, wait })).resolves.toBe(true);
    expect(readDeployment).toHaveBeenCalledTimes(2);
    expect(wait.mock.calls).toEqual([[5_000]]);
  });

  it("fails by name when the provider keeps serving another version", async () => {
    const failure = readBackWorkerVersion({ script: "njpbs-cms-api", version: NEW, readDeployment: async () => serving(OLD), wait: async () => {} });
    await expect(failure).rejects.toThrow(WriteNotReadBack);
    await expect(failure).rejects.toThrow(`Worker njpbs-cms-api version ${NEW}: the write was sent but the provider did not show it`);
  });

  it("refuses a deploy whose output named no version, before any read", async () => {
    const readDeployment = vi.fn();
    await expect(readBackWorkerVersion({ script: "njpbs-cms-api", version: null, readDeployment })).rejects.toThrow("njpbs-cms-api versionId");
    expect(readDeployment).not.toHaveBeenCalled();
  });
});
