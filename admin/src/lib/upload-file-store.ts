import type { UploadMediaMetadata } from "./functions";
import type { UploadCollection } from "./upload-batch-store";

// Photos, PDFs and audio that staff sent and that have not uploaded, kept in this browser so a reload
// or a crash loses none of them (#282). A file is kept from the moment its upload starts until it
// uploads, staff remove it, or its account signs out. Only the account that chose a file gets it back.
//
// Each tab holds a browser lock for as long as it is open, and each kept file names its tab. A tab
// takes over a file only when it can get the lock of the tab that kept it, so two open tabs never
// send the same file. A browser without storage or locks keeps nothing, and the reload warning stays.

export interface KeptUpload {
  uid: string;
  tab: string;
  /** What the server receives. Null when the details did not pass their check. */
  metadata: UploadMediaMetadata | null;
  /** What staff typed, for the upload form. */
  details: unknown;
  collection?: UploadCollection;
  /** Why the file did not upload. Unset while its upload had not ended. */
  message?: string;
  /** The server refused the file or its details, so staff must change something first. */
  needsChanges?: boolean;
}

export type RecoveredUpload = Omit<KeptUpload, "uid" | "tab"> & { file: File };

const DATABASE = "boardwalk-uploads-v1";
// The details change more often than the file, so they are apart: a new message does not rewrite 25 MB.
const FILES = "files";
const DETAILS = "details";

// Set before a sign-out deletes the files and removed after it did. While it is set, a delete is still
// owed: the next session change tries it again, and nothing is kept or brought back before it succeeds.
const DELETE_OWED = "njpbs-admin:uploads-delete-owed";
// Set before this browser keeps a file and removed once a sign-out deleted every file, so a delete that
// fails warns only on a computer that can hold files.
const MAY_HOLD_FILES = "njpbs-admin:uploads-kept";

const keys = new WeakMap<File, string>();
const saved = new WeakSet<File>();
let account: string | null = null;
let tab: { id: string; ready: Promise<unknown>; release: () => void } | null = null;
let changed = () => {};
let work: Promise<unknown> = Promise.resolve();
let leftBehind = false;
const leftBehindListeners = new Set<() => void>();

/** The upload list connects here, so it can say which files stay on this computer. */
export function onKeptUploadsChange(listener: () => void) {
  changed = listener;
}

export function subscribeUploadsLeftBehind(listener: () => void): () => void {
  leftBehindListeners.add(listener);
  return () => leftBehindListeners.delete(listener);
}

/** The last sign-out could not delete the files that stay on this computer. */
export function uploadsLeftBehind(): boolean {
  return leftBehind;
}

function setLeftBehind(next: boolean) {
  if (leftBehind === next) return;
  leftBehind = next;
  for (const listener of leftBehindListeners) listener();
}

/** Whether a reload keeps this file. */
export function uploadFileKept(file: File): boolean {
  return saved.has(file);
}

function supported(): boolean {
  return typeof indexedDB !== "undefined" && typeof navigator !== "undefined" && Boolean(navigator.locks);
}

function deleteOwed(): boolean {
  return localStorage.getItem(DELETE_OWED) !== null;
}

/** One step at a time, so a sign-out cannot pass a write that came before it. */
function inOrder<T>(step: () => Promise<T>, otherwise: T): Promise<T> {
  // Blocked or full site storage must not stop an upload, a sign-in or a sign-out.
  const result = work.then(step).catch(() => otherwise);
  work = result;
  return result;
}

function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(FILES);
      request.result.createObjectStore(DETAILS);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("Upload storage is unavailable"));
  });
}

async function change(action: (files: IDBObjectStore, details: IDBObjectStore) => void): Promise<void> {
  const db = await database();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction([FILES, DETAILS], "readwrite");
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
      transaction.onerror = () => reject(transaction.error);
      action(transaction.objectStore(FILES), transaction.objectStore(DETAILS));
    });
  } finally {
    db.close();
  }
}

/** Calls `each` for every kept file's details, inside the transaction that `details` belongs to. */
function eachKept(details: IDBObjectStore, each: (key: string, kept: KeptUpload) => void) {
  const names = details.getAllKeys();
  const values = details.getAll();
  values.onsuccess = () =>
    (values.result as KeptUpload[]).forEach((kept, index) => each(names.result[index] as string, kept));
}

const lockName = (id: string) => `boardwalk-uploads:${id}`;

function thisTab() {
  if (tab) return tab;
  const id = crypto.randomUUID();
  let release = () => {};
  const closed = new Promise<void>((resolve) => (release = resolve));
  const ready = new Promise<void>((resolve, reject) => {
    navigator.locks
      .request(lockName(id), {}, () => {
        resolve();
        return closed;
      })
      .catch(reject);
  });
  // A step that ends early never waits for the lock, and a refused lock must not be reported as a crash.
  ready.catch(() => {});
  tab = { id, ready, release };
  return tab;
}

/** Keeps a file whose upload starts now. A file that is already kept gets its new details. */
export function keepUploadFile(file: File, kept: Omit<KeptUpload, "uid" | "tab">): Promise<void> {
  if (!supported()) return Promise.resolve();
  const uid = account;
  if (uid === null) return Promise.resolve();
  // Taken now, not when the write runs: a session that ends in between releases this tab's lock, and
  // the write then belongs to a closed tab, where the next session finds it.
  const { id, ready } = thisTab();
  return inOrder(async () => {
    if (uid !== account || deleteOwed()) return;
    await ready;
    localStorage.setItem(MAY_HOLD_FILES, "1");
    const key = keys.get(file) ?? crypto.randomUUID();
    await change((files, details) => {
      if (!saved.has(file)) files.put(file, key);
      details.put({ ...kept, uid, tab: id } satisfies KeptUpload, key);
    });
    keys.set(file, key);
    saved.add(file);
    changed();
  }, undefined);
}

/** Records why a kept file did not upload. A file that is no longer kept stays gone. */
export function noteUploadFailure(file: File, message: string, needsChanges: boolean): Promise<void> {
  if (!supported()) return Promise.resolve();
  return inOrder(async () => {
    const key = keys.get(file);
    if (!key) return;
    await change((_files, details) => {
      const read = details.get(key);
      read.onsuccess = () => {
        if (read.result) details.put({ ...(read.result as KeptUpload), message, needsChanges }, key);
      };
    });
  }, undefined);
}

/** The file uploaded, or staff removed it. */
export function dropUploadFile(file: File): Promise<void> {
  if (!supported()) return Promise.resolve();
  return inOrder(async () => {
    const key = keys.get(file);
    if (!key) return;
    await change((files, details) => {
      files.delete(key);
      details.delete(key);
    });
    keys.delete(file);
    saved.delete(file);
    changed();
  }, undefined);
}

/**
 * Follows the account, beside pruneBrowserRecoveredWork. A sign-out (null) deletes every kept file in
 * this browser, and a sign-in deletes the files of every other account.
 */
export function pruneKeptUploads(uid: string | null): Promise<void> {
  account = uid;
  if (!supported()) return Promise.resolve();
  if (uid === null) {
    try {
      localStorage.setItem(DELETE_OWED, "1");
    } catch {
      // A browser that blocks this storage blocks the files' storage too.
    }
  }
  return inOrder(async () => {
    const all = uid === null || deleteOwed();
    try {
      await change((files, details) => {
        if (all) {
          files.clear();
          details.clear();
          return;
        }
        eachKept(details, (key, kept) => {
          if (kept.uid === uid) return;
          files.delete(key);
          details.delete(key);
        });
      });
    } catch (error) {
      if (all) setLeftBehind(localStorage.getItem(MAY_HOLD_FILES) !== null);
      throw error;
    }
    if (!all) return;
    localStorage.removeItem(DELETE_OWED);
    localStorage.removeItem(MAY_HOLD_FILES);
    setLeftBehind(false);
  }, undefined);
}

/** This tab shows none of its kept files any more, so the next page load or session can take them. */
export function releaseKeptUploads() {
  tab?.release();
  tab = null;
}

/** Takes over the account's files from tabs that have closed. Each file goes to one tab. */
export function recoverUploads(uid: string): Promise<RecoveredUpload[]> {
  if (!supported()) return Promise.resolve([]);
  // Taken now, as in keepUploadFile: files claimed after the session ended belong to a closed tab, so
  // the next session finds them.
  const { id, ready } = thisTab();
  return inOrder(async () => {
    if (uid !== account || deleteOwed()) return [];
    const tabs = new Set<string>();
    await change((_files, details) =>
      eachKept(details, (_key, kept) => {
        if (kept.uid === uid && kept.tab !== id) tabs.add(kept.tab);
      }),
    );
    if (tabs.size === 0) return [];
    localStorage.setItem(MAY_HOLD_FILES, "1");
    await ready;
    const recovered: RecoveredUpload[] = [];
    for (const closedTab of tabs) {
      await navigator.locks.request(lockName(closedTab), { ifAvailable: true }, async (lock) => {
        if (!lock) return;
        const taken: { key: string; upload: RecoveredUpload }[] = [];
        await change((files, details) =>
          eachKept(details, (key, kept) => {
            if (kept.uid !== uid || kept.tab !== closedTab) return;
            const read = files.get(key);
            read.onsuccess = () => {
              if (!read.result) return void details.delete(key);
              const { metadata, details: typed, collection, message, needsChanges } = kept;
              const file = read.result as File;
              taken.push({ key, upload: { file, metadata, details: typed, collection, message, needsChanges } });
              details.put({ ...kept, tab: id }, key);
            };
          }),
        );
        for (const { key, upload } of taken) {
          keys.set(upload.file, key);
          saved.add(upload.file);
          recovered.push(upload);
        }
      });
    }
    return recovered;
  }, []);
}
