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
// a network error. Opening the site signs the person in, so a failed read holds the next ones
// until they return to this tab. A lost connection looks the same, so the hold ends in a minute.
const READ_HOLD_MS = 60_000;
let heldUntil = 0;
let returns = 0;

function endHold(): void {
  returns += 1;
  heldUntil = 0;
}

// Registered when this module loads, so it runs before the listeners that start the next read.
if (import.meta.env.VITE_CMS_DEPLOYMENT_ENVIRONMENT === "development") {
  for (const name of ["focus", "online"]) window.addEventListener(name, endHold);
  window.addEventListener("visibilitychange", endHold, true);
}

async function readDevSite(url: string, options: RequestInit): Promise<Response> {
  const returnsAtStart = returns;
  try {
    const response = await fetch(url, options);
    heldUntil = 0;
    return response;
  } catch (error) {
    // A read from before the person returned says nothing about the sign-in they have now.
    if (error instanceof TypeError && !options.signal?.aborted && returns === returnsAtStart)
      heldUntil = Date.now() + READ_HOLD_MS;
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
  if (Date.now() < heldUntil) throw new Error("Open the development site, then return to this tab.");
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
