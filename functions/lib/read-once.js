"use strict";

/**
 * A transaction that reads each document at most once. Several checks that need the same records can share it.
 * It never writes: `wrote` tells that a check asked for a write.
 */
function readOnce(transaction) {
  const rows = new Map();
  const getAll = (...refs) => {
    const missing = [...new Map(refs.map((ref) => [ref.path, ref])).values()].filter((ref) => !rows.has(ref.path));
    if (missing.length) {
      const read = transaction.getAll(...missing);
      missing.forEach((ref, index) =>
        rows.set(
          ref.path,
          read.then((found) => found[index]),
        ),
      );
    }
    return Promise.all(refs.map((ref) => rows.get(ref.path)));
  };
  const view = { wrote: false, getAll, get: async (ref) => (await getAll(ref))[0] };
  const write = () => {
    view.wrote = true;
    return view;
  };
  return Object.assign(view, { set: write, update: write });
}

module.exports = { readOnce };
