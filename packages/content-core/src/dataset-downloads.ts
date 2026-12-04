import type { DatasetPublicProjection } from "./data-figure.ts";

/**
 * Public downloads of approved dataset releases (#1179), served by the public Worker under
 * /api/v1/datasets/<datasetId>/<releaseId>.json|.csv and /api/v1/datasets/<datasetId>/latest.json|.csv.
 * A file with ?revision=<n> names one approved revision and never changes; without it, the file follows corrections.
 */
export const DATASET_DOWNLOAD_PREFIX = "/api/v1/datasets/";
export type DatasetDownloadFormat = "json" | "csv";
export interface DatasetDownloadRequest {
  datasetId: string;
  /** null for the dataset's latest approved release. */
  releaseId: string | null;
  /** null for the release's current approved revision. */
  revision: number | null;
  format: DatasetDownloadFormat;
}

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const PATH = /^\/api\/v1\/datasets\/([A-Za-z0-9_-]{1,128})\/([A-Za-z0-9_-]{1,128})\.(json|csv)$/;

/** Public downloads need export rights and a license to state with them. */
export function datasetReleaseDownloadable(reuse: { exports: string; license?: string }): boolean {
  return reuse.exports === "allowed" && Boolean(reuse.license?.trim());
}

export function isDatasetDownloadPath(pathname: string): boolean {
  return pathname.startsWith(DATASET_DOWNLOAD_PREFIX);
}

/** The download a URL names, or null when the path or query is not one this API serves. */
export function parseDatasetDownloadUrl(url: URL): DatasetDownloadRequest | null {
  const match = PATH.exec(url.pathname);
  if (!match) return null;
  const [, datasetId, name, format] = match;
  const releaseId = name === "latest" ? null : name;
  if (!url.search) return { datasetId, releaseId, revision: null, format: format as DatasetDownloadFormat };
  // Only a dated file takes a revision, written one way, so each file has one cache key.
  const revision = /^\?revision=([1-9][0-9]{0,8})$/.exec(url.search)?.[1];
  if (releaseId === null || !revision) return null;
  return { datasetId, releaseId, revision: Number(revision), format: format as DatasetDownloadFormat };
}

export type DatasetDownloadReply = { kind: "missing" | "gone" } | { kind: "download"; projection: DatasetPublicProjection };

export function isDatasetDownloadRequest(value: unknown): value is DatasetDownloadRequest {
  const item = value as DatasetDownloadRequest;
  return Boolean(item) && typeof item === "object" && ID.test(item.datasetId) &&
    (item.releaseId === null ? item.revision === null : typeof item.releaseId === "string" && ID.test(item.releaseId) && item.releaseId !== "latest") &&
    (item.revision === null || Number.isSafeInteger(item.revision) && item.revision >= 1 && item.revision < 1e9) &&
    (item.format === "json" || item.format === "csv") && Object.keys(item).length === 4;
}

/** The immutable file of the revision a figure shows. */
export function datasetDownloadHref(projection: Pick<DatasetPublicProjection, "datasetId" | "releaseId" | "revision">, format: DatasetDownloadFormat): string {
  return `${DATASET_DOWNLOAD_PREFIX}${projection.datasetId}/${projection.releaseId}.${format}?revision=${projection.revision}`;
}

function license(projection: DatasetPublicProjection): string {
  return projection.release.reuse.license?.trim() ?? "";
}

/** The release as JSON: the public projection, with its source, dates and license first. */
export function datasetDownloadJson(projection: DatasetPublicProjection): string {
  const { release } = projection;
  return `${JSON.stringify({
    schemaVersion: 1, datasetId: projection.datasetId, releaseId: projection.releaseId, revision: projection.revision,
    digest: projection.digest, approvedAt: projection.approvedAt, license: license(projection), source: release.source,
    releasedOn: release.releasedOn, verifiedOn: release.verifiedOn, release,
  }, null, 2)}\n`;
}

export const DATASET_DOWNLOAD_CSV_COLUMNS = ["period", "value", "missing_reason", "label", "unit", "geography", "dataset_id", "release_id",
  "revision", "source_publisher", "source_title", "source_url", "released_on", "verified_on", "license"] as const;

// Text must not run as a spreadsheet formula; numbers keep their sign.
const text = (value: string) => value.replace(/^(?=\s*[=+@-]|[\t\r])/, "'");
const cell = (value: string | number | null | undefined) =>
  `"${(typeof value === "number" ? String(value) : text(value ?? "")).replace(/"/g, "\"\"")}"`;

/** One row per observation; every row carries the release's source, dates and license, so a shared CSV keeps them. */
export function datasetDownloadCsv(projection: DatasetPublicProjection): string {
  const { release } = projection;
  const rows = release.points.map(point => [point.period, point.value, point.missingReason ?? "", release.label, release.unit,
    release.geography.label, projection.datasetId, projection.releaseId, projection.revision, release.source.publisher,
    release.source.title, release.source.url, release.releasedOn, release.verifiedOn, license(projection)]);
  return [DATASET_DOWNLOAD_CSV_COLUMNS, ...rows].map(row => row.map(cell).join(",")).join("\r\n") + "\r\n";
}
