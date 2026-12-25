import { auth } from "./firebase";

/** The saved version that made the server refuse a save or a restore. Mirrors functions/lib/version-conflict.js. */
export interface VersionChange {
  kind: "saved" | "restored" | "published" | "changed";
  /** The name of the person, or the address when there is no name. */
  by: string | null;
  /** The person who reads this saved it, in another tab, window or device. */
  self?: boolean;
  /** The number of the earlier version that a restore brought back. */
  restoredVersion?: number;
}

const KINDS = new Set<unknown>(["saved", "restored", "published", "changed"]);

/** The content has a newer saved version. Other 409 refusals keep their own message. */
export function isStaleVersionError(error: unknown): boolean {
  const { status, data } = (error ?? {}) as { status?: unknown; data?: { versionConflict?: unknown } };
  return status === 409 && data?.versionConflict === true;
}

/** What changed the content, when the refusal names it. Read by shape, as isConflictError is. */
export function versionChange(error: unknown): VersionChange | null {
  const change = (error as { data?: { currentChange?: Partial<VersionChange> & { byId?: unknown } } } | null)?.data
    ?.currentChange;
  if (typeof change !== "object" || change === null || !KINDS.has(change.kind)) return null;
  return {
    kind: change.kind as VersionChange["kind"],
    by: typeof change.by === "string" && change.by ? change.by : null,
    ...(typeof change.byId === "string" && change.byId === auth.currentUser?.uid ? { self: true } : {}),
    ...(Number.isSafeInteger(change.restoredVersion) ? { restoredVersion: change.restoredVersion } : {}),
  };
}

/** "Ann Reyes restored version 3 of this page". An unknown change reads as a save by someone else. */
export function versionChangeText(change: VersionChange | null, noun: "page" | "record"): string {
  const who = change?.self ? "You" : (change?.by ?? "Someone else");
  const where = change?.self ? " in another tab, window or device" : "";
  if (change?.kind !== "restored") return `${who} ${change?.kind ?? "saved"} this ${noun}${where}`;
  return `${who} restored ${change.restoredVersion ? `version ${change.restoredVersion}` : "an earlier version"} of this ${noun}${where}`;
}

/** What happens to the unsaved edits, and to the version that somebody else saved. */
export function overwriteWarning(change: VersionChange | null): string {
  if (change?.self)
    return "Your changes here are not saved yet. Saving now would replace the version that you saved there. That version stays in the version history.";
  return change
    ? "Your changes are still here and have not been saved. Saving now would overwrite their work. Their version stays in the version history."
    : "Your changes are still here and have not been saved. Saving now would overwrite their work.";
}

/** The button that saves over the newer version. */
export function overwriteLabel(change: VersionChange | null): string {
  return change?.self ? "Save anyway, replacing that version" : "Save anyway, overwriting their changes";
}
