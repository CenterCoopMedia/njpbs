import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REFUSAL_WRITE_WAITS_MS, devLeaseError, settleRefusedDeployment } from "../../site/scripts/deployment-lease-hold.ts";

describe("settling a refused deployment", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("gives up with the last error after every wait", async () => {
    const settle = vi.fn(async () => { throw new Error("Firestore is unavailable"); });
    const result = settleRefusedDeployment(settle, { onFault: () => {} }).catch((error) => error);
    await vi.runAllTimersAsync();
    expect(await result).toEqual(new Error("Firestore is unavailable"));
    expect(settle).toHaveBeenCalledTimes(REFUSAL_WRITE_WAITS_MS.length + 1);
  });

  it("does not try again when the stored outcome contradicts the refusal", async () => {
    const settle = vi.fn(async () => { throw new TypeError("contradiction"); });
    await expect(settleRefusedDeployment(settle, { onFault: () => {}, isFinal: (error) => error instanceof TypeError }))
      .rejects.toThrow("contradiction");
    expect(settle).toHaveBeenCalledTimes(1);
  });
});

describe("the development lease error", () => {
  const check = "Check it again with: node scripts/check-release-drift.mjs development";

  it.each(["sent", "unknown"])("names the held batch and its %s write", (reconcilingWrite) => {
    expect(devLeaseError({ outcome: "busy", reconcilingWrite, reconcilingBuildBatchId: "cms-held" })).toBe(
      `The generic dev deployment lease is busy. Batch cms-held holds it, and its deployment write is ${reconcilingWrite}. ${check}`,
    );
  });

  it("names the publisher's job when that holds the lease", () => {
    expect(devLeaseError({ outcome: "busy", journal: { queueId: "queue-held" } })).toBe(
      `The generic dev deployment lease is busy. The publisher's job for queue queue-held holds it. ${check}`,
    );
  });

  it("gives no check for a lease that is not held", () => {
    expect(devLeaseError({ outcome: "superseded" })).toBe("The generic dev deployment lease is superseded");
  });
});
