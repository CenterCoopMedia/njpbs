// Vitest's generic deep equality walks a Buffer or Uint8Array one element at a
// time, about 6 s for a pair of 1.2 MB buffers. Comparing the bytes gives the
// same answer for two byte arrays of the same type in a fraction of a
// millisecond. Any other pair, including Buffer against plain Uint8Array,
// still goes through Vitest's own equality.
import { expect } from "vitest";

expect.addEqualityTesters([
  function byteArrayEquality(a: unknown, b: unknown) {
    if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array)) return undefined;
    if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return undefined;
    return Buffer.compare(a, b) === 0;
  },
]);
