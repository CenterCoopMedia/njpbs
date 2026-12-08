// Firestore boundary fake for focused media unit tests; no emulator or network.
export function memoryMediaStore() {
  const collections = new Map();
  const recordsOf = (name) => {
    if (!collections.has(name)) collections.set(name, new Map());
    return collections.get(name);
  };
  function docIn(records, id) {
    const ref = {
      id,
      async get() {
        const value = records.get(id);
        return { id, ref, exists: value !== undefined, data: () => structuredClone(value) };
      },
      async set(value) { records.set(id, structuredClone(value)); },
      async update(patch) { records.set(id, { ...records.get(id), ...structuredClone(patch) }); },
      async delete() { records.delete(id); },
    };
    return ref;
  }
  function query(records, cursor = null, count = 100, filters = []) {
    return {
      doc: (id) => docIn(records, id),
      orderBy() { return this; },
      where(field, op, value) {
        if (!["==", "<="].includes(op)) throw new Error(`Unsupported memoryMediaStore filter: ${op}`);
        return query(records, cursor, count, [...filters, [field, op, value]]);
      },
      limit(value) { return query(records, cursor, value, filters); },
      startAfter(value) { return query(records, value?.id ?? value, count, filters); },
      async get() {
        const ids = [...records.keys()].sort().filter((id) => cursor === null || id > cursor)
          .filter((id) => filters.every(([field, op, value]) => {
            const actual = records.get(id)[field];
            return op === "==" ? actual === value : actual !== undefined && actual <= value;
          })).slice(0, count);
        const docs = await Promise.all(ids.map((id) => docIn(records, id).get()));
        return { docs, size: docs.length, empty: docs.length === 0 };
      },
    };
  }
  return {
    collection: (name) => query(recordsOf(name)),
    getAll: (...refs) => Promise.all(refs.map((ref) => ref.get())),
    async runTransaction(run) {
      const writes = [];
      const result = await run({
        get: (ref) => ref.get(),
        set: (ref, value) => writes.push(() => ref.set(value)),
        update: (ref, patch) => writes.push(() => ref.update(patch)),
        delete: (ref) => writes.push(() => ref.delete()),
      });
      for (const write of writes) await write();
      return result;
    },
  };
}
