import { describe, expect, it, vi } from "vitest";
import { createDatasetDownloadReader, DATASET_DOWNLOAD_CURRENT } from "../workers/src/public-dataset-download";
import { datasetDownloadCsv, datasetDownloadJson, type DatasetDownloadReply } from "../packages/content-core/src/dataset-downloads";
import { ReleaseRateRefusal } from "../cms-api/src/public-release-rate-control";
import { downloadableProjection } from "./fixtures/dataset-download";

const origin = "https://njpbs.org";
function harness(reply: () => Promise<DatasetDownloadReply>, admission: (request: Request) => Promise<void> = async () => {}) {
  const stored = new Map<string, Response>();
  const cache = { match: async (key: Request) => stored.get(key.url)?.clone(), put: async (key: Request, value: Response) => { stored.set(key.url, value); } };
  const tasks: Promise<unknown>[] = [];
  const admit = vi.fn(admission);
  const read = vi.fn(reply);
  const serve = createDatasetDownloadReader({ origin, cache, admit, read, waitUntil: task => tasks.push(task) });
  const get = async (path: string, method = "GET") => {
    const response = await serve(new Request(`${origin}${path}`, { method }));
    await Promise.all(tasks);
    return response;
  };
  return { admit, get, read, stored };
}

describe("public dataset downloads", () => {
  it("serves a revision's files from the edge cache after one read, as immutable", async () => {
    const { admit, get, read } = harness(async () => ({ kind: "download", projection: downloadableProjection() }));
    const csv = await get("/api/v1/datasets/synthetic-rate/september-2026.csv?revision=2");
    expect(csv!.status).toBe(200);
    expect(await csv!.text()).toBe(datasetDownloadCsv(downloadableProjection()));
    // One hour bounds how long a withdrawn file stays in any cache.
    expect(csv!.headers.get("cache-control")).toBe("public, max-age=3600, immutable");
    expect(csv!.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(csv!.headers.get("content-disposition")).toBe('attachment; filename="synthetic-rate-september-2026-revision-2.csv"');
    expect(csv!.headers.get("access-control-allow-origin")).toBe("*");
    const again = await get("/api/v1/datasets/synthetic-rate/september-2026.csv?revision=2");
    expect(await again!.text()).toBe(datasetDownloadCsv(downloadableProjection()));
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith({ datasetId: "synthetic-rate", releaseId: "september-2026", revision: 2, format: "csv" });
    expect(admit).toHaveBeenCalledTimes(1);
  });
  it("caches latest and a release's current revision briefly", async () => {
    const { get } = harness(async () => ({ kind: "download", projection: downloadableProjection() }));
    const latest = await get("/api/v1/datasets/synthetic-rate/latest.json");
    expect(await latest!.text()).toBe(datasetDownloadJson(downloadableProjection()));
    expect(latest!.headers.get("cache-control")).toBe(DATASET_DOWNLOAD_CURRENT);
    expect((await get("/api/v1/datasets/synthetic-rate/september-2026.json"))!.headers.get("cache-control")).toBe(DATASET_DOWNLOAD_CURRENT);
  });
  it("answers 404 and 410 briefly cached, and an unknown address with no read", async () => {
    const missing = harness(async () => ({ kind: "missing" }));
    expect((await missing.get("/api/v1/datasets/synthetic-rate/other.csv?revision=1"))!.status).toBe(404);
    expect((await missing.get("/api/v1/datasets/synthetic-rate/other.csv?revision=1"))!.headers.get("cache-control")).toBe(DATASET_DOWNLOAD_CURRENT);
    expect(missing.read).toHaveBeenCalledTimes(1);
    expect((await missing.get("/api/v1/datasets/synthetic-rate/other.csv?cache=bust"))!.status).toBe(404);
    expect(missing.read).toHaveBeenCalledTimes(1);
    expect(missing.admit).toHaveBeenCalledTimes(1);
    const gone = harness(async () => ({ kind: "gone" }));
    const response = await gone.get("/api/v1/datasets/synthetic-rate/latest.csv");
    expect(response!.status).toBe(410);
    expect(response!.headers.get("cache-control")).toBe(DATASET_DOWNLOAD_CURRENT);
  });
  it("stores nothing when the read fails, answers HEAD without a body and refuses other methods", async () => {
    const failing = harness(async () => { throw new Error("upstream"); });
    const failed = await failing.get("/api/v1/datasets/synthetic-rate/latest.csv");
    expect(failed!.status).toBe(503);
    expect(failed!.headers.get("cache-control")).toBe("no-store");
    expect(failing.stored.size).toBe(0);
    const ok = harness(async () => ({ kind: "download", projection: downloadableProjection() }));
    const head = await ok.get("/api/v1/datasets/synthetic-rate/latest.csv", "HEAD");
    expect(head!.status).toBe(200);
    expect(await head!.text()).toBe("");
    expect((await ok.get("/api/v1/datasets/synthetic-rate/latest.csv", "POST"))!.status).toBe(405);
    expect(await ok.get("/api/v1/content.json")).toBeNull();
    expect(ok.admit).toHaveBeenCalledTimes(1);
  });
  it("admits a cache miss before reading and preserves a bounded refusal without an authority read", async () => {
    const order: string[] = [];
    const accepted = harness(async () => { order.push("read"); return { kind: "missing" }; }, async request => {
      expect(new URL(request.url).pathname).toBe("/api/v1/datasets/synthetic-rate/latest.json");
      order.push("admit");
    });
    expect((await accepted.get("/api/v1/datasets/synthetic-rate/latest.json"))!.status).toBe(404);
    expect(order).toEqual(["admit", "read"]);

    const limited = harness(async () => ({ kind: "missing" }), async () => { throw new ReleaseRateRefusal(429, 2); });
    const refusal = await limited.get("/api/v1/datasets/unknown/latest.json");
    expect(refusal!.status).toBe(429);
    expect(refusal!.headers.get("retry-after")).toBe("2");
    expect(refusal!.headers.get("cache-control")).toBe("no-store");
    expect(refusal!.headers.get("access-control-allow-origin")).toBe("*");
    expect(limited.read).not.toHaveBeenCalled();
    expect(limited.stored.size).toBe(0);
  });
});
