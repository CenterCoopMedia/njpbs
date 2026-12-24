import { describe, expect, it } from "vitest";
import { base64Bytes } from "../workers/src/base64";

describe("base64 text to bytes in the Worker", () => {
  it("gives back every byte value, at each length of the last group", () => {
    for (const size of [0, 1, 2, 3, 256, 70_001]) {
      const source = Uint8Array.from({ length: size }, (_, index) => index % 256);
      expect(Buffer.from(base64Bytes(Buffer.from(source).toString("base64"))).equals(source), String(size)).toBe(true);
    }
  });

  it("refuses a text that is not base64", () => {
    expect(() => base64Bytes("not base64!")).toThrow();
  });
});
