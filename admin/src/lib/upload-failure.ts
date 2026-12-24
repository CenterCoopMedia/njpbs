import { CONNECTION_FAILED_MESSAGE, HttpError, RequestNotDispatchedError } from "./functions";

// What a failed upload or another media request tells staff, and whether sending the same file again can work
// (#282, #1652). Staff never see a browser's, parser's or sign-in library's own error text. Those errors
// carry a name of their own (TypeError, SyntaxError, DOMException, FirebaseError). Boardwalk's own
// messages are plain Errors or the server's answer, so any other error, also one nobody has seen yet,
// gets the caller's plain sentence.

function connectionFailed(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { code, message, name } = error as { code?: unknown; message?: unknown; name?: unknown };
  return message === CONNECTION_FAILED_MESSAGE || code === "auth/network-request-failed" || name === "NetworkError";
}

export function failureMessage(error: unknown, fallback: string): string {
  if (error instanceof RequestNotDispatchedError) return failureMessage(error.cause, fallback);
  if (connectionFailed(error)) return CONNECTION_FAILED_MESSAGE;
  const written = error instanceof HttpError || (error instanceof Error && error.name === "Error");
  return (written && error.message) || fallback;
}

/** No answer, or the server stopped while it worked: the file may or may not have been saved. */
export function uploadUnanswered(error: unknown): boolean {
  // Every 5xx, also the 520 to 524 of the network in front of the server.
  if (error instanceof HttpError) return error.status === 408 || error.status >= 500;
  return connectionFailed(error) || (error instanceof Error && error.name !== "Error" && error.name !== "AbortError");
}

/** The server refused the file or its details, so staff must change something before it can upload. */
export function uploadNeedsChanges(error: unknown): boolean {
  return (
    error instanceof HttpError &&
    [400, 403, 404, 409, 413, 415, 422].includes(error.status) &&
    error.data.retryable !== true
  );
}
