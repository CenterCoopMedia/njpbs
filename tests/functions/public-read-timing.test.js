import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import timing from "../../functions/lib/public-read-timing.js";
import content from "../../functions/public-content.js";

let now;
const pass = (ms) => {
  now += ms;
};
const log = () => ({ info: vi.fn(), error: vi.fn() });
const lines = (logger) => logger.info.mock.calls.map(([, fields]) => fields).filter((fields) => fields.slow);
beforeEach(() => {
  now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
});
afterEach(() => vi.restoreAllMocks());

describe("the timing line of a public read", () => {
  it("names the route, the source and the time of each stage of a slow read", async () => {
    const logger = log();
    const result = await timing.timePublicRead({ mode: "no-build-page-v1", path: "/schedule/" }, logger, async () => {
      timing.noteReadSource("rebuilt");
      await timing.timeStage("validator", async () => pass(100));
      await timing.timeStage("read", async () => pass(700));
      await timing.timeStage("read", async () => pass(300));
      return "reply";
    });
    expect(result).toBe("reply");
    expect(logger.info.mock.calls[0][0]).toBe("cmsGetPublicPage timing");
    expect(lines(logger)).toEqual([
      {
        slow: true,
        mode: "no-build-page-v1",
        path: "/schedule/",
        background: false,
        source: "rebuilt",
        stages: { validator: 100, read: 1000 },
        totalMs: 1100,
        busyMs: expect.any(Number),
        cpuMs: expect.any(Number),
        othersAtStart: 0,
        othersAtEnd: 0,
        instanceAgeSeconds: expect.any(Number),
        memoryMb: expect.any(Number),
      },
    ]);
  });

  it("marks a read that renews a stored answer, and only for a plain true", async () => {
    const logger = log();
    for (const background of [true, "yes"])
      await timing.timePublicRead({ path: "/", background }, logger, async () => pass(timing.SLOW_MS));
    expect(lines(logger).map((fields) => fields.background)).toEqual([true, false]);
  });

  it("writes one line for a small sample of the fast reads", async () => {
    const logger = log();
    for (let read = 0; read < 2 * timing.SAMPLE_EVERY; read++)
      await timing.timePublicRead({ path: "/" }, logger, async () => pass(timing.SLOW_MS - 1));
    expect(logger.info.mock.calls.map(([, fields]) => fields.slow)).toEqual([false, false]);
  });

  it("counts the other reads and keeps the stages of each read apart", async () => {
    const logger = log();
    let release;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    const first = timing.timePublicRead({ path: "/first/" }, logger, () => timing.timeStage("read", () => held));
    const second = timing.timePublicRead({ path: "/second/" }, logger, () =>
      timing.timeStage("shared", async () => pass(2_000)),
    );
    await second;
    release();
    await first;
    expect(
      lines(logger).map(({ path, stages, othersAtStart, othersAtEnd }) => [path, stages, othersAtStart, othersAtEnd]),
    ).toEqual([
      ["/second/", { shared: 2000 }, 1, 1],
      ["/first/", { read: 2000 }, 0, 0],
    ]);
  });

  it("times a failed read and leaves its error alone", async () => {
    const logger = log();
    const failure = new Error("Origin unavailable");
    await expect(
      timing.timePublicRead({ path: "/" }, logger, () =>
        timing.timeStage("read", async () => {
          pass(3_000);
          throw failure;
        }),
      ),
    ).rejects.toBe(failure);
    expect(lines(logger)[0].stages).toEqual({ read: 3000 });
    expect(await timing.timeStage("read", async () => "outside a read")).toBe("outside a read");
  });

  it("holds no query, header or address of the caller", async () => {
    const logger = log();
    const handler = content.createCmsGetPublicPageHandler({
      firestore: {},
      log: logger,
      readProjectionFn: async () => {
        pass(5_000);
        return { state: "unmanaged" };
      },
    });
    const res = { set: () => res, status: () => res, json: () => res };
    await handler(
      {
        method: "POST",
        body: { pageId: "contact", mode: { odd: true }, path: "/posts/?q=private words" },
        headers: { "user-agent": "private agent", "x-forwarded-for": "192.0.2.7" },
        ip: "192.0.2.7",
      },
      res,
    );
    const text = JSON.stringify(logger.info.mock.calls);
    expect(lines(logger)[0]).toMatchObject({ mode: null, path: "/posts/", source: "direct" });
    expect(text).not.toMatch(/private|192\.0\.2/);
  });
});
