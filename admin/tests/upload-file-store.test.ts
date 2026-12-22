import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installTestIndexedDb } from "./helpers/indexed-db";

// Each import of the store is one browser tab. Tabs share the database and the locks.
type Tab = typeof import("../src/lib/upload-file-store");

let storage: ReturnType<typeof installTestIndexedDb>;

function installLocks() {
  const held = new Set<string>();
  const request = async (name: string, options: LockOptions, callback: (lock: Lock | null) => unknown) => {
    if (held.has(name)) {
      if (options.ifAvailable) return callback(null);
      throw new Error("This test does not wait for locks.");
    }
    held.add(name);
    try {
      return await callback({ name, mode: "exclusive" });
    } finally {
      held.delete(name);
    }
  };
  Object.defineProperty(navigator, "locks", { configurable: true, value: { request } });
}

async function openTab(uid: string | null): Promise<Tab> {
  vi.resetModules();
  const tab = await import("../src/lib/upload-file-store");
  if (uid) await tab.pruneKeptUploads(uid);
  return tab;
}

const photo = (name = "harbor.jpg") => new File(["harbor"], name, { type: "image/jpeg" });
const kept = { metadata: { category: "news", name: "Harbor" }, details: { name: "Harbor" } };
const filesStored = () => storage.count("boardwalk-uploads-v1", "files");

beforeEach(() => {
  storage = installTestIndexedDb();
  installLocks();
});

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "locks");
});

describe("files kept in the browser until they upload", () => {
  it("gives a closed tab's file, details and reason to the next page load", async () => {
    const before = await openTab("ana");
    const file = photo();
    await before.keepUploadFile(file, { ...kept, collection: { id: "c1", name: "Election night" } });
    expect(before.uploadFileKept(file)).toBe(true);
    await before.noteUploadFailure(file, "The connection dropped.", false);
    before.releaseKeptUploads();

    const after = await openTab("ana");
    const recovered = await after.recoverUploads("ana");
    expect(recovered).toEqual([
      {
        ...kept,
        collection: { id: "c1", name: "Election night" },
        file,
        message: "The connection dropped.",
        needsChanges: false,
      },
    ]);
    expect(after.uploadFileKept(recovered[0].file)).toBe(true);
    // A second request, as a remount makes, finds nothing new.
    expect(await after.recoverUploads("ana")).toEqual([]);
  });

  it("leaves the files of a tab that is still open, and gives a closed tab's file to one tab", async () => {
    const open = await openTab("ana");
    await open.keepUploadFile(photo(), kept);
    const second = await openTab("ana");
    const third = await openTab("ana");
    expect(await second.recoverUploads("ana")).toEqual([]);

    open.releaseKeptUploads();
    const both = await Promise.all([second.recoverUploads("ana"), third.recoverUploads("ana")]);
    expect(both.flat()).toHaveLength(1);
  });

  it("deletes a file that uploaded or that staff removed", async () => {
    const tab = await openTab("ana");
    const file = photo();
    await tab.keepUploadFile(file, kept);
    await tab.dropUploadFile(file);
    expect(filesStored()).toBe(0);
    expect(tab.uploadFileKept(file)).toBe(false);
    // The answer of an upload that ends later does not bring the record back.
    await tab.noteUploadFailure(file, "Too late.", false);
    expect(storage.count("boardwalk-uploads-v1", "details")).toBe(0);
  });

  it("deletes every file at sign-out, also one whose write was still waiting", async () => {
    const tab = await openTab("ana");
    void tab.keepUploadFile(photo("one.jpg"), kept);
    void tab.keepUploadFile(photo("two.jpg"), kept);
    await tab.pruneKeptUploads(null);
    expect(filesStored()).toBe(0);
    // Work that ends after the sign-out keeps nothing.
    await tab.keepUploadFile(photo("three.jpg"), kept);
    expect(filesStored()).toBe(0);
  });

  it("never gives one account's file to another, and deletes it when the other signs in", async () => {
    const ana = await openTab("ana");
    await ana.keepUploadFile(photo(), kept);
    ana.releaseKeptUploads();
    const early = await openTab(null);
    expect(await early.recoverUploads("ben")).toEqual([]);
    expect(filesStored()).toBe(1);
    const ben = await openTab("ben");
    expect(await ben.recoverUploads("ben")).toEqual([]);
    expect(filesStored()).toBe(0);
  });

  it("gives the files back to the same account after its session ended", async () => {
    const tab = await openTab("ana");
    await tab.keepUploadFile(photo(), kept);
    tab.releaseKeptUploads();
    await tab.pruneKeptUploads("ana");
    expect(await tab.recoverUploads("ana")).toHaveLength(1);
  });

  it("finds a file whose write was still waiting when the session ended", async () => {
    const tab = await openTab("ana");
    const writes = [photo("one.jpg"), photo("two.jpg")].map((file) => tab.keepUploadFile(file, kept));
    tab.releaseKeptUploads();
    await Promise.all(writes);
    await tab.pruneKeptUploads("ana");
    expect(await tab.recoverUploads("ana")).toHaveLength(2);
  });

  it("finds a file that a recovery was still claiming when its session ended", async () => {
    const before = await openTab("ana");
    await before.keepUploadFile(photo(), kept);
    before.releaseKeptUploads();

    const after = await openTab("ana");
    const late = after.recoverUploads("ana");
    after.releaseKeptUploads();
    await late;
    expect(await after.recoverUploads("ana")).toHaveLength(1);
  });

  it("owes a delete that failed at sign-out, and brings nothing back before it succeeds", async () => {
    const tab = await openTab("ana");
    await tab.keepUploadFile(photo(), kept);
    tab.releaseKeptUploads();
    storage.failWith(new Error("Storage is unavailable."));
    const heard = vi.fn();
    tab.subscribeUploadsLeftBehind(heard);
    await tab.pruneKeptUploads(null);
    expect(filesStored()).toBe(1);
    // The sign-in page says so, and stops saying so once a new try succeeds.
    expect(tab.uploadsLeftBehind()).toBe(true);
    expect(heard).toHaveBeenCalledOnce();

    const failing = await openTab("ana");
    storage.failWith(null);
    expect(await failing.recoverUploads("ana")).toEqual([]);
    const after = await openTab("ana");
    expect(filesStored()).toBe(0);
    const file = photo();
    await after.keepUploadFile(file, kept);
    expect(after.uploadFileKept(file)).toBe(true);
  });

  it("stops the warning when a new try deletes the files, and gives none where no file was kept", async () => {
    const tab = await openTab("ana");
    storage.failWith(new Error("Storage is unavailable."));
    await tab.pruneKeptUploads(null);
    expect(tab.uploadsLeftBehind()).toBe(false);
    storage.failWith(null);
    await tab.pruneKeptUploads("ana");
    await tab.keepUploadFile(photo(), kept);
    storage.failWith(new Error("Storage is unavailable."));
    await tab.pruneKeptUploads(null);
    expect(tab.uploadsLeftBehind()).toBe(true);
    storage.failWith(null);
    await tab.pruneKeptUploads(null);
    expect(tab.uploadsLeftBehind()).toBe(false);
    expect(filesStored()).toBe(0);
  });

  it("reports a file as not kept when browser storage is full or blocked", async () => {
    const tab = await openTab("ana");
    storage.failWith(new Error("QuotaExceededError"));
    const file = photo();
    await tab.keepUploadFile(file, kept);
    expect(tab.uploadFileKept(file)).toBe(false);
    await expect(tab.pruneKeptUploads(null)).resolves.toBeUndefined();
    storage.failWith(null);
    await tab.pruneKeptUploads("ana");
    await tab.keepUploadFile(file, kept);
    expect(tab.uploadFileKept(file)).toBe(true);
  });

  it("keeps nothing in a browser without locks", async () => {
    Reflect.deleteProperty(navigator, "locks");
    const tab = await openTab("ana");
    const file = photo();
    await tab.keepUploadFile(file, kept);
    expect(tab.uploadFileKept(file)).toBe(false);
    expect(await tab.recoverUploads("ana")).toEqual([]);
  });
});
