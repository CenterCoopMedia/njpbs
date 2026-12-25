import { OFFLINE_MESSAGE, RECONNECTING_MESSAGE } from "./upload-wait";
import { delay } from "./wait-for-turn";

// A video upload can take hours, so it outlives the connection that it started on (#2432). Two things can interrupt it:
// - "unreachable": Boardwalk did not answer. No file can go on, so the upload keeps its place and asks until Boardwalk
//   answers. There is no time limit: the wait ends with an answer, or when staff pause or cancel.
// - "failed": something answered and the work still did not get further. That can be this one file, and the files behind
//   it must not wait for ever. So after some tries without progress staff see the error.

export type Interruption = "unreachable" | "failed";

/** The last wait repeats, so the upload goes on at most 15 seconds after the connection returns. */
const UNREACHABLE_SECONDS = [2, 6, 15];
/** About six minutes, longer than a restart of the server. */
const FAILED_SECONDS = [2, 6, 15, 30, 60, 60, 60, 60, 60];
const INTERRUPTED_MESSAGE = "The upload was interrupted. Trying again.";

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

/** Runs the work, and runs it again after each interruption. Every other error is the answer. */
export async function throughInterruptions<T>(
  work: () => Promise<T>,
  {
    signal,
    interruption,
    gotFurther = () => false,
    onWait,
  }: {
    signal?: AbortSignal;
    interruption: (error: unknown) => Interruption | null;
    /** True when the work that just stopped did more than the one before it. */
    gotFurther?: () => boolean;
    onWait?: (message: string, error: unknown) => void;
  },
): Promise<T> {
  let unreachable = 0;
  let failed = 0;
  for (;;) {
    try {
      return await work();
    } catch (error) {
      const kind = signal?.aborted ? null : interruption(error);
      if (!kind) throw error;
      if (gotFurther()) failed = 0;
      if (navigator.onLine === false) {
        onWait?.(OFFLINE_MESSAGE, error);
        await waitUntilOnline(signal);
        unreachable = 0;
      } else if (kind === "unreachable") {
        onWait?.(RECONNECTING_MESSAGE, error);
        await delay(UNREACHABLE_SECONDS[Math.min(unreachable++, UNREACHABLE_SECONDS.length - 1)] * 1000, signal);
      } else {
        if (failed >= FAILED_SECONDS.length) throw error;
        unreachable = 0;
        onWait?.(INTERRUPTED_MESSAGE, error);
        await delay(FAILED_SECONDS[failed++] * 1000, signal);
      }
    }
  }
}
