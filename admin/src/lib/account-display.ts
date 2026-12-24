import { doc, updateDoc } from "firebase/firestore";
import { useEffect, useMemo } from "react";
import { useOptionalShell } from "../routes/ShellContext";
import { db } from "./firebase";

/**
 * Display choices, kept on the staff account so they follow the person to another computer: how
 * each media tab looks, how many items a page holds, and the video window's player and columns.
 *
 * It has the shape of browser storage, so the readers that check stored values stay the same for
 * both. A read takes the newest choice made on this page, then one the account has not taken yet,
 * then the account, then this browser. The
 * browser copy answers only while the account has no value, so choices made before they moved to
 * the account still show. A reset is stored as null: an old copy in another browser must not come
 * back.
 *
 * The browser keeps each choice too, and lists the ones the account has not confirmed. When the
 * account cannot be saved, or the tab closes first, the choice still holds in this browser, nothing
 * interrupts the work, and the next page load saves it.
 */
export type DisplayStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export const IMAGES_PER_PAGE_KEY = "njpbs-admin:media-per-page:images";
export const VIDEO_PER_PAGE_KEY = "njpbs-admin:media-per-page:video";

/**
 * Each storage key and its field in the profile. media-display.ts and video-viewer-layout.ts own
 * their keys. They are written out here because an import of those files makes two built chunks
 * import each other; a test holds the two lists together.
 */
export const ACCOUNT_FIELDS: Readonly<Record<string, string>> = {
  "njpbs-admin:media-display:images": "images",
  "njpbs-admin:media-display:video": "video",
  "njpbs-admin:media-display:favorites": "favorites",
  "njpbs-admin:media-display:collections": "collections",
  [IMAGES_PER_PAGE_KEY]: "imagesPerPage",
  [VIDEO_PER_PAGE_KEY]: "videoPerPage",
  "cms.video-viewer.player": "videoPlayer",
  "cms.video-viewer.context-width": "videoColumn",
};

/** Moving the mini player stores a value for each step, so the account gets one write after it stops. */
const SAVE_DELAY_MS = 500;

/** The choices made on this page, by account. They answer until the page is loaded again. */
const chosen = new Map<string, Map<string, string | null>>();
const waiting = new Map<string, { fields: Record<string, unknown>; timer: ReturnType<typeof setTimeout> }>();

function browserStore(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

const unsavedKey = (userId: string) => `njpbs-admin:media-display-unsaved:${userId}`;

/** The choices in this browser that the account has not confirmed, by profile field. */
function unsavedChoices(userId: string): Record<string, unknown> {
  try {
    const stored: unknown = JSON.parse(browserStore()?.getItem(unsavedKey(userId)) ?? "{}");
    return stored && typeof stored === "object" && !Array.isArray(stored) ? (stored as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function writeUnsaved(userId: string, fields: Record<string, unknown>) {
  try {
    if (Object.keys(fields).length) browserStore()?.setItem(unsavedKey(userId), JSON.stringify(fields));
    else browserStore()?.removeItem(unsavedKey(userId));
  } catch {
    // A full or blocked browser store: the choice still holds on this page.
  }
}

/** A choice made while the save ran is newer, so it stays on the list. */
function confirmSaved(userId: string, saved: Record<string, unknown>) {
  const left = Object.entries(unsavedChoices(userId)).filter(
    ([field, value]) => !(field in saved) || JSON.stringify(saved[field]) !== JSON.stringify(value),
  );
  writeUnsaved(userId, Object.fromEntries(left));
}

function saveNow(userId: string) {
  const entry = waiting.get(userId);
  if (!entry) return;
  waiting.delete(userId);
  clearTimeout(entry.timer);
  const update = Object.fromEntries(
    Object.entries(entry.fields).map(([field, value]) => [`preferences.mediaDisplay.${field}`, value]),
  );
  // Called inside a promise so that an error thrown at once is handled like a refused save.
  void Promise.resolve()
    .then(() => updateDoc(doc(db, "users", userId), update))
    .then(() => confirmSaved(userId, entry.fields))
    .catch(() => undefined);
}

function saveSoon(userId: string, field: string, value: unknown) {
  const entry = waiting.get(userId);
  if (entry) clearTimeout(entry.timer);
  waiting.set(userId, {
    fields: { ...entry?.fields, [field]: value },
    timer: setTimeout(() => saveNow(userId), SAVE_DELAY_MS),
  });
}

const retried = new Set<string>();
/** Once for each page load, so an account that refuses the save is not asked again and again. */
function saveUnsavedChoices(userId: string) {
  if (retried.has(userId)) return;
  retried.add(userId);
  const known = new Set(Object.values(ACCOUNT_FIELDS));
  for (const [field, value] of Object.entries(unsavedChoices(userId)))
    if (known.has(field) && !(field in (waiting.get(userId)?.fields ?? {}))) saveSoon(userId, field, value);
}

function saveAllNow() {
  for (const userId of [...waiting.keys()]) saveNow(userId);
}

if (typeof document !== "undefined") {
  // The tab can close without another event after it is hidden.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") saveAllNow();
  });
}

function accountValue(preferences: unknown, field: string): unknown {
  const stored = (preferences as { mediaDisplay?: Record<string, unknown> } | null | undefined)?.mediaDisplay;
  return stored && typeof stored === "object" ? stored[field] : undefined;
}

/** The store for one account. Without an account, such as in the component gallery, the browser alone. */
export function displayStore(userId: string | null, preferences: unknown): DisplayStore {
  const keep = (key: string, raw: string | null) => {
    const field = ACCOUNT_FIELDS[key];
    if (userId && field) {
      const mine = chosen.get(userId) ?? new Map<string, string | null>();
      chosen.set(userId, mine.set(key, raw));
      const value: unknown = raw === null ? null : JSON.parse(raw);
      writeUnsaved(userId, { ...unsavedChoices(userId), [field]: value });
      saveSoon(userId, field, value);
    }
    if (raw === null) browserStore()?.removeItem(key);
    else browserStore()?.setItem(key, raw);
  };
  return {
    getItem(key) {
      const field = ACCOUNT_FIELDS[key];
      if (userId && field) {
        const mine = chosen.get(userId)?.get(key);
        if (mine !== undefined) return mine;
        const unsaved = unsavedChoices(userId);
        const saved = field in unsaved ? unsaved[field] : accountValue(preferences, field);
        if (saved !== undefined) return saved === null ? null : JSON.stringify(saved);
      }
      return browserStore()?.getItem(key) ?? null;
    },
    setItem: (key, raw) => keep(key, raw),
    removeItem: (key) => keep(key, null),
  };
}

export function useDisplayStore(): DisplayStore {
  const shell = useOptionalShell();
  const userId = shell?.user.uid ?? null;
  const preferences = shell?.userDoc?.preferences;
  useEffect(() => {
    if (userId) saveUnsavedChoices(userId);
  }, [userId]);
  return useMemo(() => displayStore(userId, preferences), [userId, preferences]);
}

/** Tests only: a page that has just loaded. */
export function forgetDisplayChoices() {
  for (const { timer } of waiting.values()) clearTimeout(timer);
  waiting.clear();
  chosen.clear();
  retried.clear();
}
