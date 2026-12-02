import { HttpError } from "./functions";

// A list continuation that expired (410), no longer fits the library or access (409), or whose
// store was unavailable (503) fails again on retry, so the list returns to its first page.
export function continuationRestartRequired(cursor: string | undefined, error: unknown): boolean {
  return Boolean(cursor) && error instanceof HttpError && [409, 410, 503].includes(error.status);
}
