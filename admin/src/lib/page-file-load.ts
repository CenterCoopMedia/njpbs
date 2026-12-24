import { adminPerf } from "./perf-receipts";

// A page file can be missing in two cases (#2064):
// - In the first seconds after a deploy, a new file can still answer 404. The loader waits for it.
// - A tab from an old build asks for a file that is gone. A deploy keeps the files of the last seven
//   days (scripts/lib/admin-earlier-files.mjs), so only an older tab gets here. It needs a reload.
// Browsers and Vite word the failure differently, so match each known form.
const MISSING_FILE_MESSAGES = [
  /error loading dynamically imported module/i, // Firefox
  /failed to fetch dynamically imported module/i, // Chromium
  /importing a module script failed/i, // Safari
  /unable to preload css/i, // Vite, when a lazy page's stylesheet is gone
];

const MARKER_PREFIX = "njpbs:page-file-reload:";

function isMissingPageFile(error: unknown): boolean {
  return error instanceof Error && MISSING_FILE_MESSAGES.some((pattern) => pattern.test(error.message));
}

// The one error a failed page or module load produces, so every boundary and handler can tell a
// file removed by a release (fixed by reloading) from any other load failure.
export class PageFileLoadError extends Error {
  readonly missingAfterRelease: boolean;

  constructor(cause: unknown) {
    const missing = isMissingPageFile(cause);
    super(
      missing
        ? "Boardwalk was updated while this page was open. Reload the page to load the new version."
        : `Part of Boardwalk could not be loaded: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
    this.name = "PageFileLoadError";
    this.missingAfterRelease = missing;
  }
}

const missingFile = (error: PageFileLoadError) =>
  (error.cause instanceof Error ? error.cause.message : "").match(/https?:\/\/\S+|\/assets\/\S+/)?.[0];

const WAIT_MS = 8_000;

// True when the server has the file, now or within the wait. A lost connection ends the wait at once.
async function pageFileArrives(file: string): Promise<boolean> {
  const url = new URL(file, window.location.href);
  if (url.origin !== window.location.origin) return false;
  for (const end = Date.now() + WAIT_MS; ;) {
    try {
      // A request that hangs must not hold the reload message past the wait.
      const signal = AbortSignal.timeout(Math.max(1_000, end - Date.now()));
      if ((await fetch(url, { method: "HEAD", cache: "no-store", signal })).ok) return true;
    } catch {
      return false;
    }
    if (Date.now() >= end) return false;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
}

// Every dynamic import in the admin goes through here.
export async function loadPageFile<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (error) {
    if (error instanceof PageFileLoadError) throw error;
    const failure = new PageFileLoadError(error);
    const file = failure.missingAfterRelease ? missingFile(failure) : undefined;
    const arrived = file !== undefined && (await pageFileArrives(file));
    // Vite does not ask for a failed stylesheet again, so a second try would open the page without it.
    if (!arrived || /\.css$/.test(file)) throw failure;
    try {
      // Chromium asks for the file again. Another browser can repeat its first answer, and then the
      // caller's reload finds the file.
      return await load();
    } catch {
      throw failure;
    }
  }
}

// Tests replace `now`; jsdom does not let them replace window.location.reload.
export const pageReload = { now: () => window.location.reload() };

function sessionStore(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

// Reloads once per loaded build and missing file when a release removed the file. The marker
// names the build that spent the reload: after it the tab runs the new build, so a later release
// or publish gets its own attempt, and a second failure of the same file in the same build shows
// the reload message instead of looping. The file name keeps a network failure on one file from
// spending the attempt a later release needs for another (Safari names no file, so it gets one
// attempt per build). Without a writable marker nothing would stop the loop, so no reload starts.
// Returns true when a reload started.
export function reloadOncePerBuild(
  error: unknown,
  reload: () => void = () => pageReload.now(),
  storage: Pick<Storage, "getItem" | "setItem"> | null = sessionStore(),
): boolean {
  if (!(error instanceof PageFileLoadError) || !error.missingAfterRelease || !storage) return false;
  const file = missingFile(error) ?? "unnamed";
  const key = `${MARKER_PREFIX}${adminPerf.receipt().build ?? "unknown"}:${file}`;
  try {
    if (storage.getItem(key) !== null) return false;
    storage.setItem(key, "1");
  } catch {
    return false;
  }
  reload();
  return true;
}
