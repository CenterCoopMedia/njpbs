import { validDatasetId, type DatasetRelease } from "./datasets.ts";

export type DataFigureVersion = { mode: "pinned"; releaseId: string } | { mode: "latestApproved" };

export const DATA_FIGURE_PARTS = ["number", "chart", "table"] as const;
/** The parts that a figure shows unless its options hide them. */
export const DATA_FIGURE_SWITCHES = ["comparisons", "breakdowns", "method", "downloads"] as const;
export const MAX_FIGURE_HEADING = 300;
export const MAX_FIGURE_INTRODUCTION = 1000;

/** Choices of one placed figure. A figure without a choice has no field for it, and shows its standard form. */
export interface DataFigureOptions {
  only?: (typeof DATA_FIGURE_PARTS)[number];
  heading?: string;
  introduction?: string;
  comparisons?: false;
  breakdowns?: false;
  method?: false;
  downloads?: false;
}

export interface DataFigureData {
  datasetId: string;
  version: DataFigureVersion;
  display: "compact" | "expanded";
  options?: DataFigureOptions;
}

export interface DatasetPublicProjection {
  datasetId: string;
  releaseId: string;
  revision: number;
  digest: string;
  approvedAt: string;
  release: Omit<DatasetRelease, "reuse" | "nextReviewOn"> & {
    reuse: {
      display: "allowed";
      exports: "unknown" | "allowed" | "denied";
      note: string;
      license?: string;
    };
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function hasOnlyFields(value: Record<string, unknown>, fields: readonly string[]): boolean {
  return Object.keys(value).every((key) => fields.includes(key));
}

function isDraftId(value: unknown, complete: boolean): value is string {
  return typeof value === "string" && ((!complete && value === "") || validDatasetId(value));
}

function isFigureOptions(value: unknown): value is DataFigureOptions {
  if (!isObject(value) || !Object.keys(value).length) return false;
  const { only, heading, introduction, ...switches } = value;
  const text = (item: unknown, limit: number) =>
    item === undefined || (typeof item === "string" && item.length > 0 && item.length <= limit);
  return (
    (only === undefined || DATA_FIGURE_PARTS.some((part) => part === only)) &&
    text(heading, MAX_FIGURE_HEADING) &&
    text(introduction, MAX_FIGURE_INTRODUCTION) &&
    hasOnlyFields(switches, DATA_FIGURE_SWITCHES) &&
    Object.values(switches).every((item) => item === false)
  );
}

/** The figure data with one option set, or removed when the value is empty. No options leave no field. */
export function withFigureOption<Key extends keyof DataFigureOptions>(
  data: DataFigureData,
  key: Key,
  value: DataFigureOptions[Key] | "" | undefined,
): DataFigureData {
  const { options, ...rest } = data;
  const next = { ...options };
  if (value === undefined || value === "") delete next[key];
  else next[key] = value;
  return Object.keys(next).length ? { ...rest, options: next } : rest;
}

/** Strict block-data boundary. Empty ids are retained only while a draft is incomplete. */
export function isDataFigureData(value: unknown, complete = false): value is DataFigureData {
  if (
    !isObject(value) ||
    !hasOnlyFields(value, ["datasetId", "version", "display", "options"]) ||
    (value.options !== undefined && !isFigureOptions(value.options)) ||
    !isDraftId(value.datasetId, complete) ||
    (value.display !== "compact" && value.display !== "expanded") ||
    !isObject(value.version)
  )
    return false;

  if (value.version.mode === "latestApproved") {
    return hasOnlyFields(value.version, ["mode"]);
  }
  if (value.version.mode === "pinned") {
    return hasOnlyFields(value.version, ["mode", "releaseId"]) && isDraftId(value.version.releaseId, complete);
  }
  return false;
}
