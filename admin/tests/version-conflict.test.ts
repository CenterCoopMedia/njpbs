import { describe, expect, it } from "vitest";
import { isStaleVersionError, overwriteWarning, versionChange, versionChangeText } from "../src/lib/version-conflict";

const refusal = (currentChange?: unknown) => ({ status: 409, data: { versionConflict: true, currentChange } });

describe("what staff read about a version conflict", () => {
  it.each([
    [{ kind: "saved", by: "ben@example.org" }, "ben@example.org saved this page"],
    [{ kind: "restored", by: "ann@example.org", restoredVersion: 3 }, "ann@example.org restored version 3 of this page"],
    [{ kind: "restored", by: null }, "Someone else restored an earlier version of this page"],
    [{ kind: "published", by: "ann@example.org" }, "ann@example.org published this page"],
    [undefined, "Someone else saved this page"],
    [{ kind: "exploded", by: 4 }, "Someone else saved this page"],
  ])("reads %j as %s", (change, text) => {
    expect(versionChangeText(versionChange(refusal(change)), "page")).toBe(text);
  });

  it("promises the history only when the server named the saved version", () => {
    expect(overwriteWarning({ kind: "saved", by: null })).toContain("Their version stays in the version history.");
    expect(overwriteWarning(null)).not.toContain("history");
  });

  it("leaves other refusals alone", () => {
    expect(isStaleVersionError(refusal())).toBe(true);
    expect(isStaleVersionError({ status: 409, data: {} })).toBe(false);
    expect(isStaleVersionError(new Error("offline"))).toBe(false);
    expect(versionChange(null)).toBeNull();
  });
});
