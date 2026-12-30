// Functions test group: unit
import { afterEach, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import encoder from "../../functions/lib/video-encoder.js";

afterEach(() => vi.unstubAllGlobals());

it("ships the engine that the locked packages give, so its vectors equal those of the browser", () => {
  execFileSync(process.execPath, ["scripts/build-video-encoder-engine.mjs", "--check"], { stdio: "pipe" });
});
it("refuses a changed or missing model file and reads it again on the next try", async () => {
  const fetch = vi.fn(async () => new Response("other bytes"));
  vi.stubGlobal("fetch", fetch);
  const encode = encoder.createVideoEncoder();
  await expect(encode(["Budget"])).rejects.toThrow("video_encoder_model_changed");
  fetch.mockImplementation(async () => new Response("", { status: 503 }));
  await expect(encode(["Budget"])).rejects.toThrow("video_encoder_model_unavailable");
  expect(fetch).toHaveBeenCalledTimes(2 * Object.keys(encoder.MODEL_FILES).length);
  expect(fetch.mock.calls.every(([url]) => url.includes(`/resolve/${encoder.MODEL_REVISION}/`))).toBe(true);
});
