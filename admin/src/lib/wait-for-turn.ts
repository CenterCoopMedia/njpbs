// Some server work has a fixed number of places, for example two viewing copies per person. The server decides when a
// place is free. Until then it refuses with the code "wait_for_turn" (functions/lib/wait-for-turn.js), which changes
// nothing on the server. So this asks again until the server accepts, and there is no time limit here: the wait ends
// when a place is free, when another answer comes, or when staff pause or cancel (#2275).

const ASK_AGAIN_MS = 15_000;

function mustWait(error: unknown): boolean {
  return (error as { data?: { code?: unknown } } | null)?.data?.code === "wait_for_turn";
}

/** Resolves after `ms`, or rejects with the signal's reason when the work is stopped. */
export function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Sends the request, and sends it again for as long as the server has no free place. `onWait` runs once. */
export async function whenItsTurn<T>(
  request: () => Promise<T>,
  { signal, onWait }: { signal?: AbortSignal; onWait?: () => void } = {},
): Promise<T> {
  for (let waiting = false; ; waiting = true) {
    try {
      return await request();
    } catch (error) {
      if (!mustWait(error)) throw error;
      if (!waiting) onWait?.();
      await delay(ASK_AGAIN_MS, signal);
    }
  }
}
