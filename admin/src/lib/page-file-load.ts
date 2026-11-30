import { adminPerf } from "./perf-receipts";

// After a release, an open tab still asks for the previous build's page files, which no longer
// exist. Browsers and Vite word that failure differently, so match each known form.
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

// Every dynamic import in the admin goes through here.
export async function loadPageFile<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (error) {
    throw error instanceof PageFileLoadError ? error : new PageFileLoadError(error);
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

// Reloads once per loaded build when a release removed the file. The marker names the build that
// spent the reload: after it the tab runs the new build, so a later release or publish gets its
// own attempt, and a second failure in the same build shows the reload message instead of
// looping. Without a writable marker nothing would stop that loop, so no reload starts.
// Returns true when a reload started.
export function reloadOncePerBuild(
  error: unknown,
  reload: () => void = () => pageReload.now(),
  storage: Pick<Storage, "getItem" | "setItem"> | null = sessionStore(),
): boolean {
  if (!(error instanceof PageFileLoadError) || !error.missingAfterRelease || !storage) return false;
  const key = `${MARKER_PREFIX}${adminPerf.receipt().build ?? "unknown"}`;
  try {
    if (storage.getItem(key) !== null) return false;
    storage.setItem(key, "1");
  } catch {
    return false;
  }
  reload();
  return true;
}
