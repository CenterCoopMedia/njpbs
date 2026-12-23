// The renderer stops after three minutes without work. A minute between requests
// leaves at least two minutes on the renderer after any save, and one busy
// editor sends no more than one request a minute.
const WAKE_INTERVAL_MS = 60_000;

/** One tab asks for one shared renderer, whichever story or page is open. */
export function createPreviewRendererWake(now: () => number = () => performance.now()) {
  let askedAt = Number.NEGATIVE_INFINITY;
  return (send: () => Promise<unknown>): void => {
    if (now() - askedAt < WAKE_INTERVAL_MS) return;
    askedAt = now();
    // A lost request costs only the head start: the Preview click still wakes
    // the renderer. The editor never waits for this and shows no error.
    void Promise.resolve()
      .then(send)
      .catch(() => {});
  };
}

export const wakePreviewRendererOnce = createPreviewRendererWake();
