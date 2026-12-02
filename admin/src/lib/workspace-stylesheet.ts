import { useSyncExternalStore } from "react";
import { loadPageFile, reloadOncePerBuild } from "./page-file-load";

// The signed-in workspace stylesheet stays out of the signed-out entry. It starts loading as soon
// as a session exists, so it arrives during the bootstrap checks, and the shell first paints with
// it applied instead of laying out once without it and jumping. A failed load still opens the
// workspace (after the once-per-build reload), styled only by the shared sheet.
let settled = false;
let pending: Promise<void> | null = null;
const listeners = new Set<() => void>();

export function loadWorkspaceStylesheet(): Promise<void> {
  pending ??= loadPageFile(() => import("../cms-workspace.css"))
    .then(() => undefined, (error: unknown) => { reloadOncePerBuild(error); })
    .finally(() => {
      settled = true;
      listeners.forEach(listener => listener());
    });
  return pending;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useWorkspaceStylesheetSettled(): boolean {
  return useSyncExternalStore(subscribe, () => settled);
}
