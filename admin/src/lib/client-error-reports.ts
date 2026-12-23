import { fetchAdminBuildRevision } from "./admin-status";
import { safeString } from "./console-capture";
import { auth, emulatorMode } from "./firebase";
import { postFunction } from "./functions";
import { PageFileLoadError } from "./page-file-load";
import { adminPerf } from "./perf-receipts";

// Sends one compact report to the agents when a signed-in staff session hits an uncaught error, a
// route crash, a failed app file or a failed guide request (functions/client-error-report.js).
// Staff see nothing from this. Reporting never throws and never logs, so a failure in reporting
// cannot report itself.

export type ClientErrorKind = "window_error" | "unhandled_rejection" | "route_crash" | "asset_load" | "request_failed";

export interface ClientErrorInput {
  kind: ClientErrorKind;
  error?: unknown;
  message?: string;
  status?: number;
  path?: string;
  /** The file that the browser names for the error, when the error itself has no stack. */
  source?: string;
}

export interface ClientErrorReport {
  kind: ClientErrorKind;
  message: string;
  stack: string | null;
  route: string;
  status: number | null;
  path: string | null;
  build: string | null;
}

// One tab in an error loop would otherwise send a report for every repeat. The record survives a
// reload, so a crash that reloads the page reports once per window. A repeat after the window is
// sent again, so the server's check for an error that several staff hit sees each person within
// one window of their latest hit (CLIENT_REPEAT_WINDOW_MS in functions/client-error-report.js).
const REPORT_WINDOW_MS = 60 * 1_000;
const MAX_REPORTS_PER_WINDOW = 20;
const SENT_KEY = "njpbs:client-error-reports";
const ATTEMPTS_KEY = "njpbs:client-error-attempts";
const REQUEST_TIMEOUT_MS = 15_000;
// Browser and extension noise that no Boardwalk change can fix.
const NOISE =
  /ResizeObserver loop|chrome-extension:\/\/|moz-extension:\/\/|safari-(?:web-)?extension:\/\/|extension context invalidated/i;

// A device that lost its connection. The browser gives these errors with no stack, and the server
// counts them as a sign of an outage, not as an app fault (CONNECTION_LOST in
// functions/client-error-report.js).
const CONNECTION_LOST = /^TypeError: (?:Failed to fetch$|Load failed|NetworkError when attempting to fetch)/;

// The build puts every Boardwalk script under /assets/. An uncaught error that names none of them
// comes from a script someone else put on the page: a browser tool, a test or a bookmark. A page
// address alone does not count, because an injected script carries the address of its page.
function fromOwnFile(...places: (string | null | undefined)[]): boolean {
  return places.some((place) => place?.includes(`${window.location.origin}/assets/`));
}

function pathOnly(value: string): string {
  try {
    return new URL(value, window.location.origin).pathname;
  } catch {
    return value.split(/[?#]/)[0];
  }
}

function describe(error: unknown, fallback: string): { message: string; stack: string | null } {
  if (error instanceof Error) {
    return { message: `${error.name}: ${error.message}`, stack: typeof error.stack === "string" ? error.stack : null };
  }
  if (typeof error === "string" && error) return { message: error, stack: null };
  return { message: fallback, stack: null };
}

/** The report for one error, or null when Boardwalk did not cause it. */
export function clientErrorReport(
  input: ClientErrorInput,
  route: string,
  build: string | null,
): ClientErrorReport | null {
  const { message, stack } = describe(input.error, input.message ?? "Unknown error");
  if (NOISE.test(message) || (stack && NOISE.test(stack))) return null;
  const uncaught = input.kind === "window_error" || input.kind === "unhandled_rejection";
  if (uncaught && !fromOwnFile(stack, message, input.source) && !CONNECTION_LOST.test(message)) return null;
  return {
    kind: input.kind,
    message: safeString(message, 500),
    stack: stack ? safeString(stack, 1_500) : null,
    // A path without its query or fragment carries no secret; the redaction would hide it whole.
    route: pathOnly(route).slice(0, 200),
    status: input.status ?? null,
    path: input.path ? pathOnly(input.path).slice(0, 300) : null,
    build,
  };
}

type SentReport = { key: string; at: number };

function sentReports(now: number): SentReport[] {
  const sent: unknown = JSON.parse(window.sessionStorage.getItem(SENT_KEY) ?? "[]");
  return Array.isArray(sent)
    ? sent.filter((entry): entry is SentReport => typeof entry?.key === "string" && now - entry.at < REPORT_WINDOW_MS)
    : [];
}

// Repeats while a report is in flight send once. Every attempt, whether it succeeds or fails,
// counts toward the per-minute limit, so a failing endpoint is not called without limit. The
// stored record is written only after the report is accepted or a newer build explains it, so a
// report that an automatic reload cancels is sent again by the reloaded page. The page keeps its
// own copies for when session storage is unavailable.
const inFlight = new Set<string>();
let pageRecord: SentReport[] = [];
let pageAttempts: number[] = [];

function recentAttempts(now: number): number[] {
  pageAttempts = pageAttempts.filter((at) => now - at < REPORT_WINDOW_MS);
  try {
    const stored: unknown = JSON.parse(window.sessionStorage.getItem(ATTEMPTS_KEY) ?? "[]");
    if (Array.isArray(stored)) {
      const recent = stored.filter((at): at is number => typeof at === "number" && now - at < REPORT_WINDOW_MS);
      return recent.length > pageAttempts.length ? recent : pageAttempts;
    }
  } catch {
    // The page copy still applies.
  }
  return pageAttempts;
}

function recordAttempt(now: number): void {
  const attempts = [...recentAttempts(now), now];
  pageAttempts = attempts;
  try {
    window.sessionStorage.setItem(ATTEMPTS_KEY, JSON.stringify(attempts));
  } catch {
    // The page copy still applies.
  }
}

function handledReports(now: number): SentReport[] {
  pageRecord = pageRecord.filter((entry) => now - entry.at < REPORT_WINDOW_MS);
  let stored: SentReport[] = [];
  try {
    stored = sentReports(now);
  } catch {
    // The page record still applies.
  }
  return [...stored, ...pageRecord.filter((entry) => !stored.some((item) => item.key === entry.key))];
}

function alreadyHandled(key: string, now: number): boolean {
  return (
    inFlight.has(key) ||
    handledReports(now).some((entry) => entry.key === key) ||
    recentAttempts(now).length >= MAX_REPORTS_PER_WINDOW
  );
}

// The record carries the time the report was sent, not when the reply arrived. The server stamps a
// report when it arrives, so a slow reply must not move the client's repeat window later than the
// server's spread window (CLIENT_REPEAT_WINDOW_MS in functions/client-error-report.js).
function recordHandled(key: string, now: number): void {
  pageRecord.push({ key, at: now });
  try {
    window.sessionStorage.setItem(SENT_KEY, JSON.stringify([...sentReports(now), { key, at: now }]));
  } catch {
    // The page record still applies.
  }
}

// A file that the deployed build no longer has is the expected result of a release, and
// Boardwalk already asks the person to reload. Only a newer deployment explains it: when the
// build cannot be read, the failure may be the outage itself, so it is reported.
async function newerBuildIsDeployed(build: string | null): Promise<boolean> {
  if (!build) return false;
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 8_000);
  try {
    const deployed = await fetchAdminBuildRevision(controller.signal);
    return deployed !== null && !deployed.startsWith(build);
  } catch {
    return false;
  } finally {
    window.clearTimeout(timeout);
  }
}

// Only a missing file can come from a release; a server error never does. A script or style
// file whose status could not be read counts as missing.
function fileFailure(input: ClientErrorInput): boolean {
  return (
    (input.kind === "asset_load" && !(input.status !== undefined && input.status >= 500)) ||
    (input.kind === "request_failed" && input.status === 404) ||
    (input.error instanceof PageFileLoadError && input.error.missingAfterRelease)
  );
}

// The page's own fetch, set when the response observer wraps it, so a probe is not reported again.
let fetchFile: typeof window.fetch = (input, init) => window.fetch(input, init);

// A failed script or style load carries no status, so a HEAD request for the same file reads it.
// A file that loads now has no error status to send; the report endpoint takes 400 to 599 only.
async function assetStatus(path: string): Promise<number | undefined> {
  try {
    const { status } = await fetchFile(path, { method: "HEAD", cache: "no-store", signal: AbortSignal.timeout(8_000) });
    return status >= 400 && status <= 599 ? status : undefined;
  } catch {
    return undefined;
  }
}

/** Sends one report. Exported for tests; the app calls reportClientError. */
export async function sendClientErrorReport(input: ClientErrorInput): Promise<void> {
  const user = auth.currentUser;
  if (!user) return;
  if (input.kind === "asset_load" && input.status === undefined && input.path) {
    input = { ...input, status: await assetStatus(input.path) };
  }
  const build = adminPerf.receipt().build;
  const report = clientErrorReport(input, window.location.pathname, build);
  if (!report) return;
  // A 404 and then a 5xx for the same path are two reports.
  const key = [build, report.kind, report.message, report.route, report.path, report.status].join("|");
  const now = Date.now();
  if (alreadyHandled(key, now)) return;
  inFlight.add(key);
  recordAttempt(now);
  try {
    if (!(fileFailure(input) && (await newerBuildIsDeployed(build)))) {
      // A hung token refresh or request must not hold its in-flight claim and block later reports,
      // so one time limit covers the whole send.
      const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
      const timedOut = new Promise<never>((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
      );
      await Promise.race([
        user
          .getIdToken()
          .then((token) => postFunction("cmsReportClientError", token, report, {}, { appCheck: true, signal })),
        timedOut,
      ]);
    }
    recordHandled(key, now);
  } catch {
    // Not recorded, so the next occurrence tries again.
  } finally {
    inFlight.delete(key);
  }
}

export function reportClientError(input: ClientErrorInput): void {
  if (import.meta.env.DEV || emulatorMode) return;
  sendClientErrorReport(input).catch(() => undefined);
}

let installed = false;

// Same-origin files that Boardwalk itself serves. A 404 or 5xx here is a missing or broken release
// file, never a person's mistake.
const SERVED_PATH = /^\/(?:guide-content|assets)\//;

// Observes every response from one place, so a new caller of these files is covered too. The
// response goes back to the caller unchanged.
function observeServedFileResponses(): void {
  const original = window.fetch.bind(window);
  fetchFile = original;
  window.fetch = async (input, init) => {
    const response = await original(input, init);
    try {
      const url = new URL(
        response.url || (input instanceof Request ? input.url : String(input)),
        window.location.origin,
      );
      if (
        url.origin === window.location.origin &&
        SERVED_PATH.test(url.pathname) &&
        (response.status === 404 || response.status >= 500)
      ) {
        reportClientError({
          kind: "request_failed",
          message: "A Boardwalk file request failed",
          status: response.status,
          path: url.pathname,
        });
      }
    } catch {
      // An unparseable address is not a served file.
    }
    return response;
  };
}

// Script and stylesheet load failures do not bubble, so the listener runs in the capture phase.
export function installClientErrorReports(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  observeServedFileResponses();
  window.addEventListener(
    "error",
    (event) => {
      const target = event.target;
      if (target instanceof HTMLScriptElement || target instanceof HTMLLinkElement) {
        const url = target instanceof HTMLScriptElement ? target.src : target.href;
        if (url && new URL(url, window.location.origin).origin === window.location.origin) {
          reportClientError({
            kind: "asset_load",
            message: `The ${target.tagName.toLowerCase()} file did not load`,
            path: url,
          });
        }
        return;
      }
      if (event instanceof ErrorEvent) {
        reportClientError({
          kind: "window_error",
          error: event.error,
          message: event.message || undefined,
          source: event.filename,
        });
      }
    },
    true,
  );
  window.addEventListener("unhandledrejection", (event) => {
    reportClientError({ kind: "unhandled_rejection", error: event.reason, message: "Unhandled promise rejection" });
  });
}
