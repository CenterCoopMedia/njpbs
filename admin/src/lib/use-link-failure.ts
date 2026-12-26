import { useCallback, useEffect, useRef, useState } from "react";
import { HttpError } from "./functions";
import { unavailableMediaMessage } from "./media-permalink";

/** Why the file of a link did not open. After a lost connection, `retry` or the same link opens it. */
export function useLinkFailure(routeKey: string, address: string) {
  const [message, setMessage] = useState("");
  const [retryable, setRetryable] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  const say = useCallback((next: string) => {
    setMessage(next);
    setRetryable(false);
  }, []);
  /** Only an answer about access or existence says that the file is unavailable. */
  const fail = useCallback((error: unknown) => {
    const unavailable = error instanceof HttpError && [401, 403, 404].includes(error.status);
    setMessage(unavailable ? unavailableMediaMessage : "This file could not be opened. Try again.");
    setRetryable(!unavailable);
  }, []);
  // Open in the Uploads tray leads to the same address again, which changes only the key. A search or a filter
  // changes the address too, and must not open the file over the work of the person.
  const opened = useRef({ routeKey, address });
  useEffect(() => {
    const before = opened.current;
    opened.current = { routeKey, address };
    if (retryable && before.routeKey !== routeKey && before.address === address) retry();
  }, [address, retry, retryable, routeKey]);
  return { message, attempt, say, fail, retry: retryable ? retry : undefined };
}
