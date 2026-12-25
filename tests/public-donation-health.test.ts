import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDonationHealthReader } from "../workers/src/public-donation-fallback";

const origin = "https://njpbs.org";

function dataCenter() {
  const entries = new Map<string, Response>();
  const cache = {
    match: async (key: RequestInfo | URL) => entries.get(String(key))?.clone(),
    put: async (key: RequestInfo | URL, response: Response) => { entries.set(String(key), response); },
  };
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (task: Promise<unknown>) => { pending.push(task); } };
  /** Each reader is a new Worker copy with an empty memory. */
  const copy = () => {
    const read = createDonationHealthReader("fixture", origin, () => cache as Cache);
    return async () => {
      const signal = read(ctx);
      await Promise.all(pending.splice(0));
      return signal;
    };
  };
  return { copy };
}

let answer: () => Response;
const upstream = vi.fn(async () => answer());
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: 1_000_000 });
  vi.stubGlobal("fetch", upstream);
  answer = () => Response.json({ status: "reachable", validMs: 60_000 });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); upstream.mockClear(); });

it("asks once for all Worker copies of a data center while the answer is valid", async () => {
  const { copy } = dataCenter();
  for (let second = 0; second < 60; second += 5) {
    const read = copy();
    await read();
    expect(await read()).toEqual({ kind: "reachable" });
    vi.advanceTimersByTime(5_000);
  }
  expect(upstream).toHaveBeenCalledOnce();
  await copy()();
  expect(upstream).toHaveBeenCalledTimes(2);
});

it("keeps an outage only for the time that the function keeps it", async () => {
  answer = () => Response.json({ status: "timeout", validMs: 4_000 });
  const read = dataCenter().copy();
  expect(await read()).toBeNull();
  expect(await read()).toEqual({ kind: "outage", status: "timeout" });
  answer = () => Response.json({ status: "reachable", validMs: 60_000 });
  vi.advanceTimersByTime(4_000);
  // The ended observation answers the request that starts the next read.
  expect(await read()).toEqual({ kind: "outage", status: "timeout" });
  expect(await read()).toEqual({ kind: "reachable" });
  expect(upstream).toHaveBeenCalledTimes(2);
});

it("shares no answer from a failed health service", async () => {
  answer = () => new Response(null, { status: 503 });
  const { copy } = dataCenter();
  await copy()();
  const read = copy();
  await read();
  expect(await read()).toBeNull();
  expect(upstream).toHaveBeenCalledTimes(2);
});
