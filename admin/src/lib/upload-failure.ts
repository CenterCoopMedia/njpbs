import { reportClientError } from "./client-error-reports";
import { CONNECTION_FAILED_MESSAGE, HttpError, RequestNotDispatchedError } from "./functions";

// What a failed upload or another media request tells staff, and whether sending the same file again can work
// (#282, #1652). Staff never see a browser's, parser's or sign-in library's own error text. Those errors
// carry a name of their own (TypeError, SyntaxError, DOMException, FirebaseError). Boardwalk's own
// messages are plain Errors or the server's answer, so any other error, also one nobody has seen yet,
// gets the caller's plain sentence.

export function connectionFailed(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { code, message, name } = error as { code?: unknown; message?: unknown; name?: unknown };
  return (
    message === CONNECTION_FAILED_MESSAGE ||
    code === "auth/network-request-failed" ||
    code === "appCheck/fetch-network-error" ||
    name === "NetworkError"
  );
}

export function failureMessage(error: unknown, fallback: string): string {
  if (error instanceof RequestNotDispatchedError) return failureMessage(error.cause, fallback);
  if (connectionFailed(error)) return CONNECTION_FAILED_MESSAGE;
  const written = error instanceof HttpError || (error instanceof Error && error.name === "Error");
  if (written && error.message) return error.message;
  // Staff see the plain sentence, so the agents need the real reason. A stopped or late request is no fault of the page.
  if (error instanceof Error && !["AbortError", "TimeoutError"].includes(error.name))
    reportClientError({ kind: "request_failed", error });
  return fallback;
}

/** "Try again" starts the upload again, so a failed cancel names its own button, whatever the reason is. */
export function cancelFailureMessage(error: unknown, button = "Cancel"): string {
  const connection = failureMessage(error, "") === CONNECTION_FAILED_MESSAGE;
  return `The upload was not canceled.${connection ? " Check your connection." : ""} Choose ${button} to try again.`;
}

/** No answer, or the server stopped while it worked: the file may or may not have been saved. */
export function uploadUnanswered(error: unknown): boolean {
  // Every 5xx, also the 520 to 524 of the network in front of the server.
  if (error instanceof HttpError) return error.status === 408 || error.status >= 500;
  return connectionFailed(error) || (error instanceof Error && error.name !== "Error" && error.name !== "AbortError");
}

/** The request left this browser, and no answer says what the server did with it. */
export function requestUnanswered(error: unknown): boolean {
  if (
    error instanceof RequestNotDispatchedError ||
    String((error as { code?: unknown } | null)?.code).startsWith("auth/")
  )
    return false;
  // The server's own words are an answer, also with a 5xx status. A 502 comes from the service in front of it, which
  // lost the server and does not know the result.
  if (error instanceof HttpError && error.status !== 502 && typeof error.data.error === "string") return false;
  return uploadUnanswered(error);
}

/** What staff read when a change of the public status got no answer. */
export function unansweredChange(label: string): { title: string; message: string } {
  return {
    title: `No answer came for “${label}”`,
    message:
      "It may be done already. Check your connection, then reload the content to see its status before you try again.",
  };
}

/** The server refused the file or its details, so staff must change something before it can upload. */
export function uploadNeedsChanges(error: unknown): boolean {
  return (
    error instanceof HttpError &&
    [400, 403, 404, 409, 413, 415, 422].includes(error.status) &&
    error.data.retryable !== true
  );
}
