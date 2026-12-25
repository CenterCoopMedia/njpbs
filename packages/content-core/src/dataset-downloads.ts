import type { DatasetPublicProjection } from "./data-figure.ts";
import type {
  DatasetDownloadFormat,
  DatasetDownloadRequest,
  DatasetListEntry,
  PublicTableRelease,
} from "./datasets.ts";

/**
 * Public downloads of approved dataset releases (#1179), served by the public Worker under
 * /api/v1/datasets/<datasetId>/<releaseId>.json|.csv and /api/v1/datasets/<datasetId>/latest.json|.csv.
 * A file with ?revision=<n> names one approved revision and never changes; without it, the file follows corrections.
 */
export const DATASET_DOWNLOAD_PREFIX = "/api/v1/datasets/";
const PATH = /^\/api\/v1\/datasets\/([A-Za-z0-9_-]{1,128})\/([A-Za-z0-9_-]{1,128})\.(json|csv)$/;

/** The public list of the datasets that a published page uses. */
export const DATASET_LIST_PATH = "/api/v1/datasets.json";

/** The list as JSON, with the address of the latest files of each dataset. */
export function datasetListJson(datasets: DatasetListEntry[], origin: string): string {
  const latest = (id: string, format: DatasetDownloadFormat) =>
    `${origin}${DATASET_DOWNLOAD_PREFIX}${id}/latest.${format}`;
  return `${JSON.stringify(
    {
      apiVersion: 1,
      datasets: datasets.map(({ id, title, ...entry }) => ({
        id,
        title,
        csvUrl: latest(id, "csv"),
        jsonUrl: latest(id, "json"),
        ...entry,
      })),
    },
    null,
    2,
  )}\n`;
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

export type DatasetDownloadReply =
  { kind: "missing" | "gone" } | { kind: "download"; projection: DatasetPublicProjection | PublicTableRelease };

/** The immutable file of the revision a figure shows. */
export function datasetDownloadHref(
  projection: Pick<DatasetPublicProjection | PublicTableRelease, "datasetId" | "releaseId" | "revision">,
  format: DatasetDownloadFormat,
): string {
  return `${DATASET_DOWNLOAD_PREFIX}${projection.datasetId}/${projection.releaseId}.${format}?revision=${projection.revision}`;
}

function license(projection: DatasetPublicProjection): string {
  return projection.release.reuse.license?.trim() ?? "";
}

/** A table as JSON: its public fields, with the license and the version of the format. */
function tableDownloadJson(table: PublicTableRelease): string {
  return `${JSON.stringify({ schemaVersion: 1, license: table.reuse.license?.trim() || null, ...table }, null, 2)}\n`;
}

/** The release as JSON: the public projection, with its source, dates and license first. */
export function datasetDownloadJson(projection: DatasetPublicProjection | PublicTableRelease): string {
  if ("kind" in projection) return tableDownloadJson(projection);
  const { release } = projection;
  return `${JSON.stringify(
    {
      schemaVersion: 1,
      datasetId: projection.datasetId,
      releaseId: projection.releaseId,
      revision: projection.revision,
      digest: projection.digest,
      approvedAt: projection.approvedAt,
      license: license(projection) || null,
      source: release.source,
      releasedOn: release.releasedOn,
      verifiedOn: release.verifiedOn,
      ...(release.nextReleaseOn ? { nextReleaseOn: release.nextReleaseOn } : {}),
      release,
    },
    null,
    2,
  )}\n`;
}

export const DATASET_DOWNLOAD_CSV_COLUMNS = [
  "series",
  "period_start",
  "period",
  "value",
  "missing_reason",
  "label",
  "unit",
  "geography",
  "comparison_note",
  "dataset_id",
  "release_id",
  "revision",
  "source_publisher",
  "source_title",
  "source_url",
  "released_on",
  "verified_on",
  "method_note",
  "credit",
  "license",
] as const;

// Text must not run as a spreadsheet formula; numbers keep their sign.
const text = (value: string) => value.replace(/^(?=\s*[=+@-]|[\t\r])/, "'");
const cell = (value: string | number | null | undefined) =>
  `"${(typeof value === "number" ? String(value) : text(value ?? "")).replace(/"/g, '""')}"`;

/**
 * One line for each row, then the figures of each group and the total. `row_type` tells them apart. Each line repeats
 * the period, source, dates and license, so a CSV shared alone keeps them. The method note and the credit can be long, so they stand on the first line only: 3,000 copies would not fit in the memory of the Worker.
 */
function tableDownloadCsv(table: PublicTableRelease): string {
  const shared = [
    table.period.label,
    table.datasetId,
    table.releaseId,
    table.revision,
    table.source.publisher,
    table.source.title,
    table.source.url,
    table.releasedOn,
    table.verifiedOn,
    table.reuse.license?.trim() ?? "",
  ];
  const notes = [table.methodNote, table.reuse.note];
  const line = (type: string, id: string, name: string, group: string, values: (number | null)[]) => [
    type,
    id,
    name,
    group,
    ...values,
    ...shared,
  ];
  const lines: (string | number | null)[][] = [
    [
      "row_type",
      "code",
      table.rowLabel,
      table.groupLabel ?? "group",
      ...table.columns.map((column) => `${column.label} (${column.unit})`),
      "period",
      "dataset_id",
      "release_id",
      "revision",
      "source_publisher",
      "source_title",
      "source_url",
      "released_on",
      "verified_on",
      "license",
      "method_note",
      "credit",
    ],
    ...table.rows.map((row) => line("row", row.id, row.name, row.group ?? "", row.values)),
    ...(table.groups ?? []).map((group) => line("group", "", group.name, group.name, group.values)),
    ...(table.total ? [line("total", "", table.total.name, "", table.total.values)] : []),
  ];
  return (
    lines
      .map((row, index) => [...row, ...(index === 0 ? [] : index === 1 ? notes : ["", ""])].map(cell).join(","))
      .join("\r\n") + "\r\n"
  );
}

/**
 * The headline value first ("headline", with the start and end of its coverage), then one row per observation of the
 * release ("release", dated by its period alone), one per category of each list ("breakdown", with the headline's coverage and the title of its list in the last column of that name) and one per reviewed comparison ("comparison", with its coverage). Every row repeats the release, its source, dates, method note, credit and license, so a CSV shared alone keeps them.
 */
export function datasetDownloadCsv(projection: DatasetPublicProjection | PublicTableRelease): string {
  if ("kind" in projection) return tableDownloadCsv(projection);
  const { release } = projection;
  const shared = [projection.datasetId, projection.releaseId, projection.revision];
  const notes = [release.methodNote, release.reuse.note, license(projection)];
  const categories = (release.breakdowns ?? []).flatMap(({ title, rows }) => rows.map((row) => ({ title, row })));
  const rows = [
    // The headline value and its coverage, which the figure shows and which can differ from the history.
    [
      "headline",
      release.period.start,
      release.period.end,
      release.value,
      "",
      release.label,
      release.unit,
      release.geography.label,
      "",
      ...shared,
      release.source.publisher,
      release.source.title,
      release.source.url,
      release.releasedOn,
      release.verifiedOn,
      ...notes,
    ],
    ...release.points.map((point) => [
      "release",
      "",
      point.period,
      point.value,
      point.missingReason ?? "",
      release.label,
      release.unit,
      release.geography.label,
      "",
      ...shared,
      release.source.publisher,
      release.source.title,
      release.source.url,
      release.releasedOn,
      release.verifiedOn,
      ...notes,
    ]),
    ...categories.map(({ row }) => [
      "breakdown",
      release.period.start,
      release.period.end,
      row.value,
      "",
      row.label,
      release.unit,
      release.geography.label,
      "",
      ...shared,
      release.source.publisher,
      release.source.title,
      release.source.url,
      release.releasedOn,
      release.verifiedOn,
      ...notes,
    ]),
    ...release.comparators.map((item) => [
      "comparison",
      item.period.start,
      item.period.end,
      item.value,
      "",
      item.label,
      item.unit,
      item.geography.label,
      item.comparisonNote,
      ...shared,
      item.source.publisher,
      item.source.title,
      item.source.url,
      release.releasedOn,
      release.verifiedOn,
      ...notes,
    ]),
  ];
  const table: (string | number | null)[][] = [[...DATASET_DOWNLOAD_CSV_COLUMNS], ...rows];
  // Only a release that needs one of these last columns has it, so the files of earlier revisions keep their exact bytes.
  if (categories.length) {
    // The rows of the categories follow the header, the headline value and the observations.
    const first = 2 + release.points.length;
    for (const [index, row] of table.entries())
      row.push(index ? (categories[index - first]?.title ?? "") : "breakdown");
  }
  // The rows in their order: the headline value, the observations, the categories and the comparisons.
  const margins = [release, ...release.points, ...categories.map(({ row }) => row), ...release.comparators].map(
    (row) => row.marginOfError,
  );
  if (margins.some((margin) => margin !== undefined))
    for (const [index, row] of table.entries()) row.push(index ? (margins[index - 1] ?? "") : "margin_of_error_90");
  if (release.nextReleaseOn)
    for (const [index, row] of table.entries()) row.push(index ? release.nextReleaseOn : "next_release_on");
  return table.map((row) => row.map(cell).join(",")).join("\r\n") + "\r\n";
}
