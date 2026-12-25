import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REFUSAL_WRITE_WAITS_MS, settleRefusedDeployment } from "../../site/scripts/deployment-lease-hold.ts";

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
