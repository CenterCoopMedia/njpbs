import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

const source = resolve(__dirname, "../src/design-system");

// A value changed only in the generated file comes back at the next run of the generator.
it("keeps the generated token styles equal to their source files", () => {
  const copy = mkdtempSync(join(tmpdir(), "boardwalk-tokens-"));
  try {
    for (const file of ["generate-tokens.mjs", "tokens.json", "alias-map.json"])
      cpSync(join(source, file), join(copy, file));
    execFileSync(process.execPath, [join(copy, "generate-tokens.mjs")]);
    for (const file of ["tokens.css", "legacy-aliases.css"])
      expect(readFileSync(join(source, file), "utf8"), file).toBe(readFileSync(join(copy, file), "utf8"));
  } finally {
    rmSync(copy, { recursive: true });
  }
});
