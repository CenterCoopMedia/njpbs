import { openStaffSiteSession } from "./staff-site";
import { loadPageFile } from "./page-file-load";
import { publicSiteOrigin } from "./dev-origins";

let pendingSession: Promise<void> | undefined;

async function openDevSession(): Promise<void> {
  const { auth } = await loadPageFile(() => import("./firebase"));
  const user = auth.currentUser;
  if (!user) throw new Error("Sign in to read the development site.");
  const result = await openStaffSiteSession(
    publicSiteOrigin,
    user.getIdToken(true).then((token) => {
      if (auth.currentUser !== user) throw new Error("The CMS session changed.");
      return token;
    }),
  );
  if (auth.currentUser !== user) throw new Error("The CMS session changed.");
  if (!result.ok) throw new Error("The development site could not be opened.");
}

async function waitForSession(session: Promise<void>, signal?: AbortSignal | null): Promise<void> {
  if (!signal) return session;
  signal.throwIfAborted();
  let onAbort!: () => void;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    await Promise.race([session, aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

// Without a site sign-in, the development site redirects each read, and the browser reports only
// a network error. Another poll cannot change that. Reads wait until the person comes back to
// this tab, where opening the site has signed them in, or until the connection returns.
let readsPaused = false;
const RESUME_EVENTS = ["focus", "online", "visibilitychange"];

function resumeReads(): void {
  readsPaused = false;
  for (const name of RESUME_EVENTS) window.removeEventListener(name, resumeReads, true);
}

async function readDevSite(url: string, options: RequestInit): Promise<Response> {
  try {
    return await fetch(url, options);
  } catch (error) {
    if (error instanceof TypeError && !options.signal?.aborted) {
      readsPaused = true;
      // The capture phase runs before the listeners that start the next read.
      for (const name of RESUME_EVENTS) window.addEventListener(name, resumeReads, true);
    }
    throw error;
  }
}

// Production forwards the exact original request options. Dev renews only on
// a 401 and shares an in-flight exchange across simultaneous receipt reads.
export async function fetchStaffSiteRead(url: string, options: RequestInit): Promise<Response> {
  if (import.meta.env.VITE_CMS_DEPLOYMENT_ENVIRONMENT !== "development") return fetch(url, options);
  if (window.location.origin !== "https://dev-admin.example.org" || new URL(url).origin !== publicSiteOrigin) {
    throw new Error("The development site origin was refused.");
  }
  if (readsPaused) throw new Error("Open the development site, then return to this tab.");
  const devOptions: RequestInit = { ...options, credentials: "include", redirect: "error" };
  const result = await readDevSite(url, devOptions);
  if (result.status !== 401) return result;
  await result.body?.cancel();
  options.signal?.throwIfAborted();
  pendingSession ??= openDevSession().finally(() => {
    pendingSession = undefined;
  });
  await waitForSession(pendingSession, options.signal);
  options.signal?.throwIfAborted();
  return readDevSite(url, devOptions);
}
