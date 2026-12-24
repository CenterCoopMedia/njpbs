// The CMS gateway refuses a request over its limit before it forwards it, so nothing ran and
// the same request can be sent again. It marks that refusal with X-Rate-Limit-Scope. A 429
// without the mark is a Function's own answer, such as a daily limit, and keeps its own words.

const AUTOMATIC_RETRIES = 3;
const LONGEST_AUTOMATIC_WAIT_SECONDS = 30;
const LONGEST_COUNTDOWN_SECONDS = 120;

export function tooManyTries(seconds: number): string {
  const [amount, unit] =
    seconds <= 120
      ? [Math.max(1, Math.ceil(seconds)), "second"]
      : seconds <= 7_200
        ? [Math.ceil(seconds / 60), "minute"]
        : [Math.ceil(seconds / 3_600), "hour"];
  return `Too many tries. Try again in ${amount} ${unit}${amount === 1 ? "" : "s"}.`;
}

/** The answer's own wait, and whether the gateway refused it before anything ran. */
export function rateLimitData(response: Response): { retryAfterSeconds?: number; rateLimited?: true } {
  const seconds = Number(response.headers?.get?.("retry-after"));
  if (response.status !== 429 || !Number.isFinite(seconds) || seconds <= 0) return {};
  return {
    retryAfterSeconds: seconds,
    ...(response.headers.get("x-rate-limit-scope") ? { rateLimited: true as const } : {}),
  };
}

function gatewayWait(error: unknown): number | null {
  if (typeof error !== "object" || error === null || (error as { status?: unknown }).status !== 429) return null;
  const data = (error as { data?: { rateLimited?: unknown; retryAfterSeconds?: unknown } }).data;
  return data?.rateLimited === true && typeof data.retryAfterSeconds === "number" ? data.retryAfterSeconds : null;
}

/** "Too many tries. Try again in N seconds." for a gateway refusal; null for every other error. */
export function rateLimitMessage(error: unknown): string | null {
  const seconds = gatewayWait(error);
  return seconds === null ? null : tooManyTries(seconds);
}

export interface RateLimitPause {
  readonly until: number;
  readonly seconds: number;
  /** True while Boardwalk waits and sends the request again without a click. */
  readonly automatic: boolean;
}

let pause: RateLimitPause | null = null;
const listeners = new Set<() => void>();

function setPause(next: RateLimitPause | null) {
  pause = next;
  for (const listener of listeners) listener();
}

export const rateLimitPause = {
  get: () => pause,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  clear: () => setPause(null),
};

function announcePause(seconds: number, automatic: boolean) {
  const until = Date.now() + seconds * 1_000;
  // Several requests can wait at once. Keep the one that ends last.
  if (!pause || pause.until < until) setPause({ until, seconds: Math.ceil(seconds), automatic });
}

function wait(seconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const abort = () => {
      clearTimeout(timer);
      reject(signal!.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, seconds * 1_000);
    signal?.addEventListener("abort", abort, { once: true });
  });
}

/**
 * Sends a request again after each gateway refusal, up to three times and only for short waits.
 * `onWait` replaces the shared notice for a caller with its own screen.
 */
export async function retryAfterRateLimit<T>(
  send: () => Promise<T>,
  signal?: AbortSignal,
  onWait: (seconds: number) => void = (seconds) => announcePause(seconds, true),
): Promise<T> {
  for (let retry = 0; ; retry++) {
    try {
      return await send();
    } catch (error) {
      const seconds = gatewayWait(error);
      if (seconds === null || seconds > LONGEST_AUTOMATIC_WAIT_SECONDS || retry === AUTOMATIC_RETRIES) throw error;
      onWait(seconds);
      await wait(seconds, signal);
    }
  }
}

/** Counts down for an action that staff must start again themselves. */
export async function countDownAfterRateLimit<T>(send: () => Promise<T>): Promise<T> {
  try {
    return await send();
  } catch (error) {
    const seconds = gatewayWait(error);
    if (seconds !== null && seconds <= LONGEST_COUNTDOWN_SECONDS) announcePause(seconds, false);
    throw error;
  }
}

const WAITS_FOR_A_CLICK = new Set([
  "cmsPublish",
  "cmsPublishSettings",
  "cmsTransitionContent",
  "cmsBulkArchiveContent",
  "cmsPurgeBinnedImage",
]);

/**
 * Reads and draft saves try again by themselves. Publishing, unpublishing and deleting wait for a
 * click, because the story can change while staff wait. Preview and uploads wait on their own screens.
 */
export function rateLimitMode(endpoint: string, body: unknown, operation: string): "automatic" | "click" | null {
  if (WAITS_FOR_A_CLICK.has(endpoint)) return "click";
  if (endpoint === "cmsSaveContent") return (body as { publish?: unknown } | null)?.publish ? "click" : "automatic";
  if (endpoint === "cmsSaveSettings") return "automatic";
  if (endpoint === "cmsPreview" || endpoint === "cmsPreviewStatus") return null;
  return operation === "content-list" || operation.endsWith("-read") ? "automatic" : null;
}
