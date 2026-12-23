import { describe, expect, it } from "vitest";
import {
  datasetDownloadCsv, datasetDownloadHref, datasetDownloadJson, parseDatasetDownloadUrl,
} from "../packages/content-core/src/dataset-downloads";
import { datasetDownloadBeforeUse, datasetReleaseDownloadable, isDatasetDownloadRequest } from "../packages/content-core/src/datasets";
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
    expect(isDatasetDownloadRequest({ datasetId: 12, releaseId: "b", revision: null, format: "csv" })).toBe(false);
  });
  it("closes downloads only with denied export rights", () => {
    expect(datasetReleaseDownloadable({ exports: "allowed" })).toBe(true);
    expect(datasetReleaseDownloadable({ exports: "denied" })).toBe(false);
    expect(datasetReleaseDownloadable({ exports: "unknown" })).toBe(true);
    expect(datasetDownloadBeforeUse({ exports: "allowed", license: "CC BY 4.0" })).toBe(true);
    for (const license of [undefined, "", " "]) expect(datasetDownloadBeforeUse({ exports: "allowed", license })).toBe(false);
    expect(datasetDownloadBeforeUse({ exports: "unknown" })).toBe(false);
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
  it.each([undefined, "", " "])("writes null for a license that is not filled in (%o) and keeps the source", license => {
    const projection = downloadable();
    projection.release.reuse.license = license;
    expect(JSON.parse(datasetDownloadJson(projection))).toMatchObject({ license: null, source: { publisher: "Example agency", url: "https://example.test/data" } });
    const lines = datasetDownloadCsv(projection).trimEnd().split("\r\n");
    expect(lines.slice(1).every(line => line.includes('"https://example.test/data"') && line.endsWith(',""'))).toBe(true);
  });
  it("writes the headline and one CSV row per observation and per comparison, each with the source, dates, notes and license", () => {
    const projection = downloadable();
    projection.release.comparators = [{ label: "U.S.", unit: "percent", value: 3.9, adjustment: "seasonally_adjusted",
      period: { start: "2026-09-01", end: "2026-09-30", label: "September 2026" }, geography: { level: "nation", code: "US", label: "United States" },
      source: { publisher: "Example bureau", title: "National release", url: "https://example.test/us" }, comparisonNote: "Same table." }];
    const lines = datasetDownloadCsv(projection).split("\r\n");
    expect(lines[0]).toBe('"series","period_start","period","value","missing_reason","label","unit","geography","comparison_note","dataset_id","release_id","revision",' +
      '"source_publisher","source_title","source_url","released_on","verified_on","method_note","credit","license"');
    const tail = '"2026-10-15","2026-10-16","Synthetic monthly observations. No interpolation across missing data.","Example agency","CC BY 4.0"';
    expect(lines[1]).toBe('"headline","2026-09-01","2026-09-30","4.2","","Synthetic employment rate","percent","New Jersey","","synthetic-rate","september-2026","2",' +
      `"Example agency","Synthetic monthly release","https://example.test/data",${tail}`);
    expect(lines[2]).toBe('"release","","2026-07-31","4.1","","Synthetic employment rate","percent","New Jersey","","synthetic-rate","september-2026","2",' +
      `"Example agency","Synthetic monthly release","https://example.test/data",${tail}`);
    expect(lines[3]).toContain('"release","","2026-08-31","","Not reported"');
    expect(lines[5]).toBe('"comparison","2026-09-01","2026-09-30","3.9","","U.S.","percent","United States","Same table.","synthetic-rate","september-2026","2",' +
      `"Example bureau","National release","https://example.test/us",${tail}`);
    const quarter = downloadable();
    quarter.release.period = { start: "2026-07-01", end: "2026-09-30", label: "Third quarter 2026" };
    expect(datasetDownloadCsv(quarter).split("\r\n")[1]).toContain('"headline","2026-07-01","2026-09-30"');
    expect(lines).toHaveLength(7);
    expect(lines[6]).toBe("");
  });
  it("adds the categories only to the files of a release that has them", () => {
    const projection = downloadable();
    const before = { csv: datasetDownloadCsv(projection), json: datasetDownloadJson(projection) };
    expect(before.csv + before.json).not.toContain("breakdown");
    projection.release.breakdowns = [{ title: "By industry", rows: [{ label: "=Construction", value: 1.5 }, { label: "Government", value: 0 }] },
      { title: "By county", rows: [{ label: "Essex", value: 2 }] }];
    projection.release.nextReleaseOn = "2026-11-20";
    const [header, ...lines] = datasetDownloadCsv(projection).trimEnd().split("\r\n");
    expect(header.endsWith('"license","breakdown","next_release_on"')).toBe(true);
    const rows = lines.filter(line => line.startsWith('"breakdown"'));
    expect(rows).toHaveLength(3);
    expect(rows[0]).toContain('"breakdown","2026-09-01","2026-09-30","1.5","","\'=Construction","percent","New Jersey"');
    expect(rows[1]).toContain('"0","","Government"');
    expect(rows.map(line => line.split(",").slice(-3).join())).toEqual(["By industry", "By industry", "By county"].map(title => `"CC BY 4.0","${title}","2026-11-20"`));
    expect(lines.filter(line => !rows.includes(line)).every(line => line.endsWith('"CC BY 4.0","","2026-11-20"'))).toBe(true);
    expect(JSON.parse(datasetDownloadJson(projection)).release.breakdowns).toEqual(projection.release.breakdowns);
  });
  it("adds the margins of error only to the files of a release that has one", () => {
    const projection = downloadable();
    const { release } = projection;
    expect(datasetDownloadCsv(projection)).not.toContain("margin_of_error");
    release.marginOfError = 0;
    release.points[0].marginOfError = 0.3;
    release.breakdowns = [{ title: "By age", rows: [{ label: "Under 19", value: 3.1, marginOfError: 0.5 }, { label: "19 to 64", value: 9 }] }];
    release.comparators = [{ label: "Last year", unit: release.unit, value: 4, marginOfError: 0.1, period: release.period, geography: release.geography,
      adjustment: release.adjustment, source: release.source, comparisonNote: "" }];
    release.nextReleaseOn = "2026-11-20";
    const [header, ...lines] = datasetDownloadCsv(projection).trimEnd().split("\r\n");
    expect(header.endsWith('"license","breakdown","margin_of_error_90","next_release_on"')).toBe(true);
    const margin = (series: string) => lines.filter(line => line.startsWith(`"${series}"`)).map(line => line.split(",").at(-2));
    expect(margin("headline")).toEqual(['"0"']);
    expect(margin("release")).toEqual(['"0.3"', ...release.points.slice(1).map(() => '""')]);
    expect(margin("breakdown")).toEqual(['"0.5"', '""']);
    expect(margin("comparison")[0]).toBe('"0.1"');
    expect(JSON.parse(datasetDownloadJson(projection)).release.marginOfError).toBe(0);
  });
  it("adds the next release date only to the files of a release that has one", () => {
    const projection = downloadable();
    const before = { csv: datasetDownloadCsv(projection), json: datasetDownloadJson(projection) };
    expect(before.csv + before.json).not.toMatch(/next_?release/i);
    projection.release.nextReleaseOn = "2026-11-20";
    const [heading, ...rows] = datasetDownloadCsv(projection).trimEnd().split("\r\n");
    const [headingBefore, ...rowsBefore] = before.csv.trimEnd().split("\r\n");
    expect(heading).toBe(`${headingBefore},"next_release_on"`);
    expect(rows).toEqual(rowsBefore.map((row) => `${row},"2026-11-20"`));
    expect(JSON.parse(datasetDownloadJson(projection))).toMatchObject({ nextReleaseOn: "2026-11-20", release: { nextReleaseOn: "2026-11-20" } });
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
