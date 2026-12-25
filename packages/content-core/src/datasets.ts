import { validDatasetId } from "./dataset-id.ts";
export { validDatasetId };

/** Private dataset input contract. Approved revisions and digests are server-owned. */
export const DATASET_COLLECTION = "cmsDatasets";
export const MAX_DATASET_BYTES = 200 * 1024;
/** A release can split its value into categories, such as industries. */
export const MAX_BREAKDOWNS = 4;
export const MAX_BREAKDOWN_ROWS = 24;
export const MAX_BREAKDOWN_LABEL = 160;
export const MAX_ROW_LABEL = 60;
export const DATASET_UNITS = [
  "percent",
  "percent_change",
  "percentage_points",
  "number",
  "jobs",
  "people",
  "usd",
  "usd_month",
  "usd_hour",
  "usd_billion",
  "cents_kwh",
  "inches",
  "fahrenheit",
] as const;
export const DATASET_ADJUSTMENTS = ["seasonally_adjusted", "not_seasonally_adjusted", "not_applicable"] as const;
export const DATASET_GEOGRAPHIES = ["nation", "state", "county", "municipality", "metro"] as const;
export const DATASET_RIGHTS = ["unknown", "allowed", "denied"] as const;
export type DatasetUnit = (typeof DATASET_UNITS)[number];
export interface DatasetPeriod {
  start: string;
  end: string;
  label: string;
}
export interface DatasetGeography {
  level: (typeof DATASET_GEOGRAPHIES)[number];
  code: string;
  label: string;
}
export interface DatasetSource {
  publisher: string;
  title: string;
  url: string;
  seriesId?: string;
}
/** The margin of error of an estimate at the 90% confidence level: a number of 0 or more in the unit of the value. For a
 * percent it counts percentage points. An estimate without a published margin has no field. */
export interface DatasetMargin {
  marginOfError?: number;
}
export interface DatasetPoint extends DatasetMargin {
  period: string;
  value: number | null;
  missingReason?: string;
}
export interface DatasetComparator extends DatasetMargin {
  label: string;
  unit: DatasetUnit;
  value: number;
  period: DatasetPeriod;
  geography: DatasetGeography;
  adjustment: (typeof DATASET_ADJUSTMENTS)[number];
  source: DatasetSource;
  comparisonNote: string;
}
/** Category values with the unit, period and source of their release. They need not add up to its value. */
export interface DatasetBreakdown {
  title: string;
  /** What one row is, such as "County": the title of the column. */
  rowLabel?: string;
  /** The chart starts with the highest value. Without this field it keeps the order of the rows, which months and
   * school grades need. The table always keeps that order. */
  order?: "highest";
  /** The value of the release is the same measure for the whole place, so the chart marks it with a line. A total of the
   * rows is not. */
  markValue?: true;
  rows: ({ label: string; value: number } & DatasetMargin)[];
}
export interface DatasetRelease extends DatasetMargin {
  label: string;
  unit: DatasetUnit;
  value: number;
  period: DatasetPeriod;
  geography: DatasetGeography;
  adjustment: (typeof DATASET_ADJUSTMENTS)[number];
  points: DatasetPoint[];
  /** The measure split into categories, one list for each way to split it. A release without a split has no list. */
  breakdowns?: DatasetBreakdown[];
  chartText: string;
  methodNote: string;
  comparators: DatasetComparator[];
  source: DatasetSource;
  releasedOn: string;
  verifiedOn: string;
  /** Staff reminder. Never public. */
  nextReviewOn?: string;
  /** When the source publishes next. Public when set. */
  nextReleaseOn?: string;
  changeKind: "new_release" | "correction";
  changeNote: string;
  reuse: {
    display: (typeof DATASET_RIGHTS)[number];
    exports: (typeof DATASET_RIGHTS)[number];
    evidence: string;
    note: string;
    license?: string;
  };
}
export interface DatasetRecord {
  id: string;
  title: string;
  ownerUid: string;
  version: number;
  archived: boolean;
  ownerName?: string;
  state: "draft" | "review" | "approved";
  workingRelease: DatasetRelease;
  workingReleaseId: string;
  approvedReleaseId: string | null;
  discardedDraftCount?: number;
  updatedAt: string;
  updatedBy: string;
  canEdit: boolean;
  canApprove: boolean;
  /** Archiving removes public figures and downloads, so it always needs the publisher right. */
  canArchive?: boolean;
  /** Discarding a dataset that was never approved archives it. */
  canDiscard?: boolean;
  /** An approver can bring back an archived dataset that was never approved. */
  canRestore?: boolean;
  refreshJobId?: string;
}
export class DatasetError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export type DatasetDownloadFormat = "json" | "csv";
export interface DatasetDownloadRequest {
  datasetId: string;
  releaseId: string | null;
  revision: number | null;
  format: DatasetDownloadFormat;
}

export function isDatasetDownloadRequest(value: unknown): value is DatasetDownloadRequest {
  if (!value || typeof value !== "object" || Object.keys(value).length !== 4) return false;
  const item = value as DatasetDownloadRequest;
  return (
    validDatasetId(item.datasetId) &&
    (item.format === "json" || item.format === "csv") &&
    (item.releaseId === null
      ? item.revision === null
      : validDatasetId(item.releaseId) &&
        item.releaseId !== "latest" &&
        (item.revision === null || (Number.isSafeInteger(item.revision) && item.revision >= 1 && item.revision < 1e9)))
  );
}

/** Only denied export rights stop the public downloads. A release without a license says so in its files. */
export function datasetReleaseDownloadable(reuse: Pick<DatasetRelease["reuse"], "exports">): boolean {
  return reuse.exports !== "denied";
}
/**
 * Allowed export rights with a license open the downloads at approval, so that approval needs the publisher right.
 * Without either, the files of a revision wait until a published figure shows it. Staff without that right may have approved such
 * a release while it had no public file, and nothing records whether they had it.
 */
export function datasetDownloadBeforeUse(reuse: Pick<DatasetRelease["reuse"], "exports" | "license">): boolean {
  return reuse.exports === "allowed" && Boolean(reuse.license?.trim());
}

/** One dataset in the public list: the latest approved release, without its numbers. */
export interface DatasetListEntry {
  id: string;
  title: string;
  period: DatasetPeriod;
  place: string;
  releasedOn: string;
  verifiedOn: string;
  nextReleaseOn?: string;
  license: string | null;
  source: { publisher: string; title: string; url: string };
}
export const MAX_LISTED_DATASETS = 200;
export function datasetListEntry(id: string, release: Omit<DatasetRelease, "reuse"> & { reuse: { license?: string } }) {
  const { publisher, title, url } = release.source;
  return {
    id,
    title: release.label,
    period: release.period,
    place: release.geography.label,
    releasedOn: release.releasedOn,
    verifiedOn: release.verifiedOn,
    ...(release.nextReleaseOn ? { nextReleaseOn: release.nextReleaseOn } : {}),
    license: release.reuse.license?.trim() || null,
    source: { publisher, title, url },
  } satisfies DatasetListEntry;
}
export function isDatasetList(value: unknown): value is DatasetListEntry[] {
  const strings = (item: unknown, keys: string[]) =>
    Boolean(item) && keys.every((key) => typeof (item as Record<string, unknown>)[key] === "string");
  return (
    Array.isArray(value) &&
    value.length <= MAX_LISTED_DATASETS &&
    value.every(
      (item: DatasetListEntry) =>
        validDatasetId(item?.id) &&
        strings(item, ["title", "place", "releasedOn", "verifiedOn"]) &&
        strings(item.period, ["start", "end", "label"]) &&
        strings(item.source, ["publisher", "title", "url"]) &&
        (item.license === null || typeof item.license === "string") &&
        (item.nextReleaseOn === undefined || typeof item.nextReleaseOn === "string"),
    )
  );
}

/** The reminder on the dataset page while the optional rights details are open. */
export function datasetRightsReminder(
  reuse: Pick<DatasetRelease["reuse"], "display" | "exports" | "evidence" | "license">,
): string | null {
  if (reuse.display === "denied") return null;
  const open = [
    ...(reuse.display === "unknown" ? ["display rights"] : []),
    ...(reuse.exports === "unknown" ? ["export rights"] : []),
    ...(reuse.evidence.trim() ? [] : ["the permission evidence"]),
    ...(reuse.exports === "denied" || reuse.license?.trim() ? [] : ["the public download license"]),
  ];
  const names = open.length > 1 ? `${open.slice(0, -1).join(", ")} and ${open.at(-1)}` : open[0];
  return names ? `Not filled in yet: ${names}. You can add this at any time.` : null;
}

function fail(path: string, message: string): never {
  throw new DatasetError(`${path}: ${message}`);
}
function fields(value: unknown, keys: string[], path: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(path, "Use an object.");
  const unknown = Object.keys(value).find((key) => !keys.includes(key));
  if (unknown !== undefined) fail(`${path}.${unknown.slice(0, 60)}`, "Unknown field.");
}
function text(value: unknown, limit: number, path: string, required = true): asserts value is string {
  if (required && (typeof value !== "string" || !value.trim())) fail(path, "Fill in this field.");
  if (typeof value !== "string" || value.length > limit) fail(path, `Use up to ${limit} characters.`);
}
function choice(value: unknown, choices: readonly string[], path: string) {
  if (typeof value !== "string" || !choices.includes(value)) fail(path, "Choose a listed value.");
}
function date(value: unknown, path: string, required: boolean) {
  if (value === "" && !required) return;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) fail(path, "Enter a date.");
  const parsed = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) fail(path, "Enter a date.");
}
/** A draft can hold an empty number: NaN in the form, null in the stored draft. Approval needs every number. */
function number(value: unknown, unit: unknown, path: string, complete = true) {
  if (value === null || Number.isNaN(value)) {
    if (!complete) return;
    fail(path, "Enter a number.");
  }
  if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > 1e15)
    fail(path, "Use a finite number within 1 quadrillion.");
  if (unit === "percent" && (value < 0 || value > 100)) fail(path, "A proportion must be between 0 and 100.");
}
function margin(value: unknown, unit: unknown, path: string) {
  if (value === undefined) return;
  number(value, unit, path);
  if (Number(value) < 0) fail(path, "Use 0 or more.");
}
function period(value: unknown, path: string, complete: boolean) {
  fields(value, ["start", "end", "label"], path);
  date(value.start, `${path}.start`, complete);
  date(value.end, `${path}.end`, complete);
  text(value.label, 120, `${path}.label`, complete);
  if (value.start && value.end && String(value.start) > String(value.end))
    fail(path, "Start must be on or before end.");
}
function geography(value: unknown, path: string, complete: boolean) {
  fields(value, ["level", "code", "label"], path);
  choice(value.level, DATASET_GEOGRAPHIES, `${path}.level`);
  text(value.code, 32, `${path}.code`, complete);
  text(value.label, 240, `${path}.label`, complete);
  const patterns: Record<string, RegExp> = {
    nation: /^[A-Z]{2}$/,
    state: /^[A-Z]{2}$/,
    county: /^\d{5}$/,
    municipality: /^\d{10}$/,
    metro: /^[A-Z0-9]+(?:-[A-Z0-9]+)*$/,
  };
  if (value.code && !patterns[String(value.level)].test(String(value.code)))
    fail(`${path}.code`, "Use the geographic identifier for this level.");
}
function source(value: unknown, path: string, complete: boolean) {
  fields(value, ["publisher", "title", "url", "seriesId"], path);
  text(value.publisher, 300, `${path}.publisher`, complete);
  text(value.title, 300, `${path}.title`, complete);
  text(value.url, 2000, `${path}.url`, complete);
  if (value.url) {
    let url: URL;
    try {
      url = new URL(value.url);
    } catch {
      fail(`${path}.url`, "Use an HTTPS address.");
    }
    if (url.protocol !== "https:" || url.username || url.password || /[\s\\\u0000-\u001f\u007f]/.test(value.url))
      fail(`${path}.url`, "Use a credential-free HTTPS address.");
  }
  if (value.seriesId !== undefined) text(value.seriesId, 120, `${path}.seriesId`, false);
}
function breakdown(value: unknown, unit: unknown, list: string, complete: boolean) {
  fields(value, ["title", "rowLabel", "order", "markValue", "rows"], list);
  text(value.title, 300, `${list}.title`, complete);
  if (value.rowLabel !== undefined) text(value.rowLabel, MAX_ROW_LABEL, `${list}.rowLabel`);
  if (value.order !== undefined) choice(value.order, ["highest"], `${list}.order`);
  if (value.markValue !== undefined && value.markValue !== true)
    fail(`${list}.markValue`, "Use true, or leave this field out.");
  if (!Array.isArray(value.rows) || !value.rows.length || value.rows.length > MAX_BREAKDOWN_ROWS)
    fail(list, `Use 1 to ${MAX_BREAKDOWN_ROWS} categories.`);
  const labels = new Set<string>();
  for (const [index, row] of value.rows.entries()) {
    const path = `${list}.rows.${index}`;
    fields(row, ["label", "value", "marginOfError"], path);
    text(row.label, MAX_BREAKDOWN_LABEL, `${path}.label`, complete);
    number(row.value, unit, `${path}.value`, complete);
    margin(row.marginOfError, unit, `${path}.marginOfError`);
    const label = row.label.trim();
    if (label && labels.has(label)) fail(`${path}.label`, "Use each category once.");
    labels.add(label);
  }
}
function breakdowns(value: unknown, unit: unknown, complete: boolean) {
  if (!Array.isArray(value) || !value.length || value.length > MAX_BREAKDOWNS)
    fail("breakdowns", `Use 1 to ${MAX_BREAKDOWNS} lists of categories, or none.`);
  const titles = new Set<string>();
  for (const [index, item] of value.entries()) {
    const list = `breakdowns.${index}`;
    breakdown(item, unit, list, complete);
    const title = item.title.trim();
    if (title && titles.has(title)) fail(`${list}.title`, "Give each list its own title.");
    titles.add(title);
  }
}
/** The same strict input boundary is used by the form and the trusted API. */
export function validateDatasetRelease(
  value: unknown,
  { complete = false }: { complete?: boolean } = {},
): asserts value is DatasetRelease {
  fields(
    value,
    [
      "label",
      "unit",
      "value",
      "marginOfError",
      "period",
      "geography",
      "adjustment",
      "points",
      "breakdowns",
      "chartText",
      "methodNote",
      "comparators",
      "source",
      "releasedOn",
      "verifiedOn",
      "nextReviewOn",
      "nextReleaseOn",
      "changeKind",
      "changeNote",
      "reuse",
    ],
    "release",
  );
  if (new TextEncoder().encode(JSON.stringify(value)).length > MAX_DATASET_BYTES)
    fail("release", "The release exceeds 200 KiB.");
  text(value.label, 300, "label", complete);
  choice(value.unit, DATASET_UNITS, "unit");
  number(value.value, value.unit, "value", complete);
  margin(value.marginOfError, value.unit, "marginOfError");
  period(value.period, "period", complete);
  geography(value.geography, "geography", complete);
  choice(value.adjustment, DATASET_ADJUSTMENTS, "adjustment");
  source(value.source, "source", complete);
  text(value.chartText, 2000, "chartText", complete);
  text(value.methodNote, 4000, "methodNote", complete);
  date(value.releasedOn, "releasedOn", complete);
  date(value.verifiedOn, "verifiedOn", complete);
  if (value.nextReviewOn !== undefined) date(value.nextReviewOn, "nextReviewOn", false);
  if (value.nextReleaseOn !== undefined) date(value.nextReleaseOn, "nextReleaseOn", false);
  if (value.nextReleaseOn && value.releasedOn && String(value.nextReleaseOn) <= String(value.releasedOn))
    fail("nextReleaseOn", "The next release must be after this release.");
  if (value.verifiedOn && value.releasedOn && String(value.verifiedOn) < String(value.releasedOn))
    fail("verifiedOn", "Verification cannot precede the release.");
  choice(value.changeKind, ["new_release", "correction"], "changeKind");
  text(value.changeNote, 2000, "changeNote", complete && value.changeKind === "correction");
  if (!Array.isArray(value.points) || value.points.length > 240 || (complete && !value.points.length))
    fail("points", "Add 1 to 240 observations.");
  let previous = "";
  for (const [index, point] of value.points.entries()) {
    const path = `points.${index}`;
    fields(point, ["period", "value", "marginOfError", "missingReason"], path);
    date(point.period, `${path}.period`, true);
    if (String(point.period) <= previous) fail(path, "Periods must be unique and in date order.");
    previous = String(point.period);
    if (point.value === null) {
      text(point.missingReason, 500, `${path}.missingReason`);
      if (point.marginOfError !== undefined) fail(path, "A missing observation has no margin of error.");
    } else {
      number(point.value, value.unit, `${path}.value`);
      margin(point.marginOfError, value.unit, `${path}.marginOfError`);
      if (point.missingReason !== undefined) fail(path, "Only a missing observation has a missing-data reason.");
    }
  }
  if (value.breakdowns !== undefined) breakdowns(value.breakdowns, value.unit, complete);
  if (!Array.isArray(value.comparators) || value.comparators.length > 3)
    fail("comparators", "Use at most three comparisons.");
  for (const [index, comparator] of value.comparators.entries()) {
    const path = `comparators.${index}`;
    fields(
      comparator,
      ["label", "unit", "value", "marginOfError", "period", "geography", "adjustment", "source", "comparisonNote"],
      path,
    );
    text(comparator.label, 300, `${path}.label`, complete);
    if (comparator.unit !== value.unit) fail(path, "Comparisons must use the same unit.");
    number(comparator.value, comparator.unit, `${path}.value`, complete);
    margin(comparator.marginOfError, comparator.unit, `${path}.marginOfError`);
    period(comparator.period, `${path}.period`, complete);
    geography(comparator.geography, `${path}.geography`, complete);
    source(comparator.source, `${path}.source`, complete);
    choice(comparator.adjustment, DATASET_ADJUSTMENTS, `${path}.adjustment`);
    const primaryPeriod = value.period as unknown as DatasetPeriod;
    const comparisonPeriod = comparator.period as unknown as DatasetPeriod;
    const mismatch =
      comparator.adjustment !== value.adjustment ||
      (comparator.geography as unknown as DatasetGeography).code !==
        (value.geography as unknown as DatasetGeography).code ||
      (comparator.geography as unknown as DatasetGeography).level !==
        (value.geography as unknown as DatasetGeography).level ||
      comparisonPeriod.start !== primaryPeriod.start ||
      comparisonPeriod.end !== primaryPeriod.end;
    text(comparator.comparisonNote, 2000, `${path}.comparisonNote`, complete && mismatch);
  }
  fields(value.reuse, ["display", "exports", "evidence", "note", "license"], "reuse");
  choice(value.reuse.display, DATASET_RIGHTS, "reuse.display");
  choice(value.reuse.exports, DATASET_RIGHTS, "reuse.exports");
  text(value.reuse.evidence, 2000, "reuse.evidence", false);
  text(value.reuse.note, 2000, "reuse.note", false);
  if (value.reuse.license !== undefined) text(value.reuse.license, 300, "reuse.license", false);
  // Open rights details are a reminder on the dataset page. A person's "denied" is a decision and stops the release.
  if (complete && value.reuse.display === "denied")
    fail("reuse.display", "Display rights are set to denied, so this dataset cannot be used.");
}
export function emptyDatasetRelease(): DatasetRelease {
  return {
    label: "",
    unit: "number",
    value: NaN,
    period: { start: "", end: "", label: "" },
    geography: { level: "state", code: "NJ", label: "New Jersey" },
    adjustment: "not_applicable",
    points: [],
    chartText: "",
    methodNote: "",
    comparators: [],
    source: { publisher: "", title: "", url: "" },
    releasedOn: "",
    verifiedOn: "",
    changeKind: "new_release",
    changeNote: "",
    reuse: { display: "unknown", exports: "unknown", evidence: "", note: "", license: "" },
  };
}
