// Tells an editing session whose page is gone from one that is still open in this browser.
//
// A page gives its reservation back when it closes. A crash, a lost connection or a stopped browser
// drops that last request, and the reservation then outlives the page: the same person came back
// and read that they were editing in another tab. Each visit therefore holds a Web Lock with the
// name of its session, and the browser frees that lock whatever ends the page. A session id starts
// with an id of this browser, because a lock says nothing about a session on another device.

const BROWSER_KEY = "njpbs-admin:editor-browser";

const lockName = (sessionId: string) => `boardwalk-editor:${sessionId}`;

function browserId(): string | null {
  // Blocked site storage only costs the person the automatic return of their own reservation.
  try {
    const known = localStorage.getItem(BROWSER_KEY);
    if (known) return known;
    const created = crypto.randomUUID();
    localStorage.setItem(BROWSER_KEY, created);
    return created;
  } catch {
    return null;
  }
}

export function newEditorSessionId(): string {
  const browser = navigator.locks ? browserId() : null;
  const visit = crypto.randomUUID();
  return browser ? `${browser}.${visit}` : visit;
}

/** Marks a session as open until the returned function runs or the page goes away. */
export function holdEditorSession(sessionId: string): () => void {
  let release = () => {};
  const closed = new Promise<void>((resolve) => (release = resolve));
  navigator.locks?.request(lockName(sessionId), {}, () => closed).catch(() => {});
  return release;
}

/**
 * Reports whether a session is still open, and again when it ends. A session of another browser
 * always counts as open. Returns the function that stops the reports.
 */
export function watchEditorSession(sessionId: string, report: (open: boolean) => void): () => void {
  const browser = navigator.locks ? browserId() : null;
  if (!browser || !sessionId.startsWith(`${browser}.`)) {
    report(true);
    return () => {};
  }
  const stopped = new AbortController();
  const { signal } = stopped;
  const tell = (open: boolean) => {
    if (!signal.aborted) report(open);
  };
  void (async () => {
    const ended = await navigator.locks.request(lockName(sessionId), { ifAvailable: true }, (lock) => lock !== null);
    tell(!ended);
    if (ended || signal.aborted) return;
    await navigator.locks.request(lockName(sessionId), { signal }, () => {});
    tell(false);
  })().catch(() => tell(true));
  return () => stopped.abort();
}
