// Kept apart from the upload code, because the shell shows these messages without loading that code, and because the
// photo upload and the video upload are in different chunks that both need this file.

export const OFFLINE_MESSAGE = "No internet connection. This upload continues when the connection returns.";
export const RECONNECTING_MESSAGE = "The connection failed. Trying again.";

/** True when an upload's message says that it waits for the connection. */
export function waitsForConnection(message: string | undefined): boolean {
  return message === OFFLINE_MESSAGE || message === RECONNECTING_MESSAGE;
}

/** Resolves when the browser reports a connection, or rejects with the signal's reason. */
export function waitUntilOnline(signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = () => {
      window.removeEventListener("online", done);
      signal?.removeEventListener("abort", done);
      if (signal?.aborted) reject(signal.reason);
      else resolve();
    };
    window.addEventListener("online", done);
    signal?.addEventListener("abort", done);
    if (signal?.aborted) done();
  });
}
