import { vi } from "vitest";

// The part of IndexedDB the Admin uses: one version, out-of-line keys, and transactions that end
// when no request is left. Values keep their identity, because jsdom Files cannot be cloned.
export function installTestIndexedDb() {
  const databases = new Map<string, Map<string, Map<string, unknown>>>();
  let failure: Error | null = null;

  function open(name: string) {
    const request: Record<string, unknown> = {};
    queueMicrotask(() => {
      if (failure) {
        request.error = failure;
        (request.onerror as () => void)();
        return;
      }
      const isNew = !databases.has(name);
      const stores = databases.get(name) ?? new Map<string, Map<string, unknown>>();
      databases.set(name, stores);
      request.result = {
        close() {},
        createObjectStore: (store: string) => stores.set(store, new Map()),
        transaction: () => transaction(stores),
      };
      if (isNew) (request.onupgradeneeded as () => void)();
      (request.onsuccess as () => void)();
    });
    return request;
  }

  function transaction(stores: Map<string, Map<string, unknown>>) {
    const scope: { oncomplete?: () => void; objectStore: (name: string) => unknown } = {
      objectStore(name) {
        const values = stores.get(name)!;
        return {
          get: (key: string) => run(() => values.get(key)),
          getAll: () => run(() => [...values.values()]),
          getAllKeys: () => run(() => [...values.keys()]),
          put: (value: unknown, key: string) => run(() => void values.set(key, value)),
          delete: (key: string) => run(() => void values.delete(key)),
          clear: () => run(() => values.clear()),
        };
      },
    };
    let waiting = 0;
    function run(step: () => unknown) {
      const request: { result?: unknown; onsuccess?: () => void } = {};
      waiting += 1;
      queueMicrotask(() => {
        request.result = step();
        request.onsuccess?.();
        waiting -= 1;
        settle();
      });
      return request;
    }
    function settle() {
      queueMicrotask(() => {
        if (waiting === 0) scope.oncomplete?.();
      });
    }
    return scope;
  }

  vi.stubGlobal("indexedDB", { open });
  return {
    /** How many records a store holds. */
    count: (database: string, store: string) => databases.get(database)?.get(store)?.size ?? 0,
    failWith: (error: Error | null) => (failure = error),
  };
}
