// Kept apart from the upload code, because the shell shows these messages without loading that code.

export const OFFLINE_MESSAGE = "No internet connection. This upload continues when the connection returns.";
export const RECONNECTING_MESSAGE = "The connection failed. Trying again.";

/** True when an upload's message says that it waits for the connection. */
export function waitsForConnection(message: string | undefined): boolean {
  return message === OFFLINE_MESSAGE || message === RECONNECTING_MESSAGE;
}
