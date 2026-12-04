import { describe, expect, it } from "vitest";
import {
  datasetDownloadCsv, datasetDownloadHref, datasetDownloadJson, datasetReleaseDownloadable, isDatasetDownloadRequest, parseDatasetDownloadUrl,
} from "../packages/content-core/src/dataset-downloads";
import { downloadableProjection as downloadable } from "./fixtures/dataset-download";

const parse = (path: string) => parseDatasetDownloadUrl(new URL(`https://njpbs.org${path}`));

describe("dataset download addresses", () => {
  it("names the latest release, a release's current revision and one revision", () => {
    expect(parse("/api/v1/datasets/synthetic-rate/latest.csv")).toEqual({ datasetId: "synthetic-rate", releaseId: null, revision: null, format: "csv" });
    expect(parse("/api/v1/datasets/synthetic-rate/september-2026.json")).toEqual({ datasetId: "synthetic-rate", releaseId: "september-2026", revision: null, format: "json" });
    expect(parse("/api/v1/datasets/synthetic-rate/september-2026.json?revision=2")).toEqual({ datasetId: "synthetic-rate", releaseId: "september-2026", revision: 2, format: "json" });
    expect(datasetDownloadHref(downloadable(), "csv")).toBe("/api/v1/datasets/synthetic-rate/september-2026.csv?revision=2");
    expect(parse(datasetDownloadHref(downloadable(), "json"))?.revision).toBe(2);
  });
  it.each([
    "/api/v1/datasets/synthetic-rate/latest.csv?revision=2", "/api/v1/datasets/synthetic-rate/september-2026.csv?revision=02",
    "/api/v1/datasets/synthetic-rate/september-2026.csv?revision=2&x=1", "/api/v1/datasets/synthetic-rate/september-2026.csv?x=1",
    "/api/v1/datasets/synthetic-rate/september-2026.xml",
    "/api/v1/datasets/synthetic-rate/", "/api/v1/datasets/a.b/latest.csv", "/api/v1/datasets/synthetic-rate/september-2026.csv?revision=0",
  ])("refuses %s, so each file has one cache key", path => expect(parse(path)).toBeNull());
  it("accepts only well-formed requests across the RPC boundary", () => {
    expect(isDatasetDownloadRequest({ datasetId: "a", releaseId: null, revision: null, format: "csv" })).toBe(true);
    expect(isDatasetDownloadRequest({ datasetId: "a", releaseId: null, revision: 2, format: "csv" })).toBe(false);
    expect(isDatasetDownloadRequest({ datasetId: "a", releaseId: "latest", revision: null, format: "csv" })).toBe(false);
    expect(isDatasetDownloadRequest({ datasetId: "a", releaseId: "b", revision: null, format: "csv", extra: 1 })).toBe(false);
  });
  it("offers downloads only with export rights and a license", () => {
    expect(datasetReleaseDownloadable({ exports: "allowed" })).toBe(false);
    expect(datasetReleaseDownloadable({ exports: "allowed", license: " " })).toBe(false);
    expect(datasetReleaseDownloadable({ exports: "denied", license: "CC BY 4.0" })).toBe(false);
    expect(datasetReleaseDownloadable({ exports: "allowed", license: "CC BY 4.0" })).toBe(true);
  });
});

describe("dataset download files", () => {
  it("writes the JSON with source, dates and license, and the same bytes each time", () => {
    const json = datasetDownloadJson(downloadable());
    const value = JSON.parse(json);
    expect(Object.keys(value)).toEqual(["schemaVersion", "datasetId", "releaseId", "revision", "digest", "approvedAt", "license", "source", "releasedOn", "verifiedOn", "release"]);
    expect(value).toMatchObject({ license: "CC BY 4.0", releasedOn: "2026-10-15", verifiedOn: "2026-10-16", source: { publisher: "Example agency" } });
    expect(value.release).toEqual(downloadable().release);
    expect(json.endsWith("}\n")).toBe(true);
    expect(datasetDownloadJson(downloadable())).toBe(json);
  });
  it("writes one CSV row per observation, each with the source, dates and license", () => {
    const csv = datasetDownloadCsv(downloadable());
    const lines = csv.split("\r\n");
    expect(lines[0]).toBe('"period","value","missing_reason","label","unit","geography","dataset_id","release_id","revision","source_publisher","source_title","source_url","released_on","verified_on","license"');
    expect(lines[1]).toBe('"2026-07-31","4.1","","Synthetic employment rate","percent","New Jersey","synthetic-rate","september-2026","2","Example agency","Synthetic monthly release","https://example.test/data","2026-10-15","2026-10-16","CC BY 4.0"');
    expect(lines[2]).toContain('"2026-08-31","","Not reported"');
    expect(lines).toHaveLength(5);
    expect(lines[4]).toBe("");
  });
  it("keeps staff text from running as a spreadsheet formula and leaves negative numbers as they are", () => {
    const projection = downloadable();
    projection.release.points = [{ period: "2026-07-31", value: -4.1 }];
    projection.release.source.publisher = "=HYPERLINK(\"x\")";
    const csv = datasetDownloadCsv(projection);
    expect(csv).toContain('"-4.1"');
    expect(csv).toContain('"\'=HYPERLINK(""x"")"');
  });
});
