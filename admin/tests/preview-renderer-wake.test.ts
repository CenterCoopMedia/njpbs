import { expect, it, vi } from "vitest";
import { createPreviewRendererWake } from "../src/lib/preview-renderer-wake";

it("sends at most one request a minute and never fails its caller", async () => {
  let now = 0;
  const wake = createPreviewRendererWake(() => now);
  const send = vi.fn(async () => {
    throw new Error("Unavailable");
  });
  wake(send);
  now = 59_999;
  wake(send);
  await Promise.resolve();
  expect(send).toHaveBeenCalledTimes(1);
  now = 60_000;
  wake(send);
  await Promise.resolve();
  expect(send).toHaveBeenCalledTimes(2);
  now = 200_000;
  expect(() =>
    wake(() => {
      throw new Error("No sign-in token");
    }),
  ).not.toThrow();
});
