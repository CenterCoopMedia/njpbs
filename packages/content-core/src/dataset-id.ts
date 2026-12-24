// Kept apart from datasets.ts so that a dataset link does not load the dataset rules (#2229).
export function validDatasetId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}
