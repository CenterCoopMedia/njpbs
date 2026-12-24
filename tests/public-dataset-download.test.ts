import { describe, expect, it, vi } from "vitest";
import { createDatasetDownloadReader, DATASET_DOWNLOAD_CURRENT, DATASET_LIST_CACHE } from "../workers/src/public-dataset-download";
import { datasetDownloadCsv, datasetDownloadJson, type DatasetDownloadReply } from "../packages/content-core/src/dataset-downloads";
import { ReleaseRateRefusal } from "../cms-api/src/public-release-rate-control";
import { datasetListEntry, type DatasetListEntry } from "../packages/content-core/src/datasets";
import { downloadableProjection } from "./fixtures/dataset-download";

const origin = "https://njpbs.org";
function harness(reply: () => Promise<DatasetDownloadReply>, admission: (request: Request) => Promise<void> = async () => {},
  datasets: () => Promise<DatasetListEntry[]> = async () => []) {
  const stored = new Map<string, Response>();
  // On the real site a copy comes back with the zone's Browser Cache TTL, one day (#2104).
  const match = async (key: Request) => {
    const copy = stored.get(key.url)?.clone();
    copy?.headers.set("cache-control", "public, max-age=86400");
    return copy;
  };
  const cache = { match, put: async (key: Request, value: Response) => { stored.set(key.url, value); } };
  const tasks: Promise<unknown>[] = [];
  const admit = vi.fn(admission);
  const read = vi.fn(reply);
  const list = vi.fn(datasets);
  const serve = createDatasetDownloadReader({ origin, cache, admit, read, list, waitUntil: task => tasks.push(task) });
  const get = async (path: string, method = "GET") => {
    const response = await serve(new Request(`${origin}${path}`, { method }));
    await Promise.all(tasks);
    return response;
  };
  return { admit, get, list, read, stored };
}

describe("public dataset downloads", () => {
  it("serves a revision's files from the edge cache after one read, for a minute", async () => {
    const { admit, get, read } = harness(async () => ({ kind: "download", projection: downloadableProjection() }));
    const csv = await get("/api/v1/datasets/synthetic-rate/september-2026.csv?revision=2");
    expect(csv!.status).toBe(200);
    expect(await csv!.text()).toBe(datasetDownloadCsv(downloadableProjection()));
    // An archive or a correction can withdraw a revision too, so no cache keeps it longer than the latest file.
    expect(csv!.headers.get("cache-control")).toBe("public, max-age=60");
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
  it.each([
    ["/api/v1/datasets/synthetic-rate/september-2026.csv?revision=2", "public, max-age=60"],
    ["/api/v1/datasets/synthetic-rate/latest.csv", "public, max-age=60"],
    ["/api/v1/datasets.json", "public, max-age=300"],
  ])("gives a browser the same time for %s from the edge copy as from the first read (#2104)", async (path, time) => {
    const { admit, get } = harness(async () => ({ kind: "download", projection: downloadableProjection() }));
    for (const method of ["GET", "GET", "HEAD"]) {
      const response = await get(path, method);
      expect(response!.status).toBe(200);
      expect(response!.headers.get("cache-control")).toBe(time);
    }
    expect(admit).toHaveBeenCalledTimes(1);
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
  it("lists the datasets with the addresses of their latest files from the edge cache after one read", async () => {
    const { release } = downloadableProjection();
    const { admit, get, list, read } = harness(async () => ({ kind: "missing" }), undefined, async () => [datasetListEntry("synthetic-rate", release)]);
    const response = await get("/api/v1/datasets.json");
    expect(response!.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(response!.headers.get("cache-control")).toBe(DATASET_LIST_CACHE);
    expect(response!.headers.get("access-control-allow-origin")).toBe("*");
    expect(await response!.json()).toEqual({ apiVersion: 1, datasets: [{ id: "synthetic-rate", title: "Synthetic employment rate",
      csvUrl: `${origin}/api/v1/datasets/synthetic-rate/latest.csv`, jsonUrl: `${origin}/api/v1/datasets/synthetic-rate/latest.json`,
      period: { start: "2026-09-01", end: "2026-09-30", label: "September 2026" }, place: "New Jersey", releasedOn: "2026-10-15", verifiedOn: "2026-10-16",
      license: "CC BY 4.0", source: { publisher: "Example agency", title: "Synthetic monthly release", url: "https://example.test/data" } }] });
    expect(await (await get("/api/v1/datasets.json", "HEAD"))!.text()).toBe("");
    expect((await get("/api/v1/datasets.json?page=2"))!.status).toBe(404);
    expect((await get("/api/v1/datasets.json", "POST"))!.status).toBe(405);
    expect([admit, list].map(call => call.mock.calls.length)).toEqual([1, 1]);
    expect(read).not.toHaveBeenCalled();
  });
  it("stores no list when the read fails and reads none after a refusal", async () => {
    const failing = harness(async () => ({ kind: "missing" }), undefined, async () => { throw new Error("upstream"); });
    expect((await failing.get("/api/v1/datasets.json"))!.status).toBe(503);
    expect(failing.stored.size).toBe(0);
    const limited = harness(async () => ({ kind: "missing" }), async () => { throw new ReleaseRateRefusal(429, 2); });
    expect((await limited.get("/api/v1/datasets.json"))!.status).toBe(429);
    expect(limited.list).not.toHaveBeenCalled();
  });
});
