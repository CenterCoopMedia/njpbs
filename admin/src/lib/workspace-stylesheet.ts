import { useSyncExternalStore } from "react";
import { loadPageFile, reloadOncePerBuild } from "./page-file-load";

// The signed-in workspace stylesheet stays out of the signed-out entry. It starts loading as soon
// as a session exists, so it arrives during the bootstrap checks, and the shell first paints with
// it applied instead of laying out once without it and jumping. A failed or stalled load still
// opens the workspace, styled only by the shared sheet, as before this wait existed.
const WAIT_LIMIT_MS = 10_000;

let settled = false;
let pending: Promise<unknown> | null = null;
let bootstrapScreenShowing = false;

/** BootstrapView reports while it shows; no work or form is open on it. */
export function markBootstrapScreen(showing: boolean) {
  bootstrapScreenShowing = showing;
}
const listeners = new Set<() => void>();

function settle() {
  if (settled) return;
  settled = true;
  listeners.forEach((listener) => listener());
}

/** Resolves to the load error, or null once the stylesheet applies. Never rejects. */
export function loadWorkspaceStylesheet(): Promise<unknown> {
  if (!pending) {
    pending = loadPageFile(() => import("../cms-workspace.css")).then(
      () => null,
      (error: unknown) => {
        // A file removed by a release takes the once-per-build reload, but only on the bootstrap
        // screen: after the first paint the workspace never reloads itself (unsaved edits).
        if (bootstrapScreenShowing && reloadOncePerBuild(error)) return new Promise<never>(() => {});
        return error;
      },
    );
    void pending.then(settle);
    window.setTimeout(settle, WAIT_LIMIT_MS);
  }
  return pending;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useWorkspaceStylesheetSettled(): boolean {
  return useSyncExternalStore(subscribe, () => settled);
}
