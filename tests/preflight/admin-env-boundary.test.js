import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ADMIN_SRC = fileURLToPath(new URL("../../admin/src/", import.meta.url));

function sourceFilesUnder(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFilesUnder(path);
    return /\.(?:ts|tsx)$/.test(entry.name) ? [path] : [];
  });
}

describe("admin public environment boundary", () => {

  it("never expands the whole Vite environment object into the client bundle", () => {
    const offenders = sourceFilesUnder(ADMIN_SRC)
      .filter((path) =>
        readFileSync(path, "utf8")
          .split("\n")
          .filter((line) => {
            const trimmed = line.trimStart();
            return !trimmed.startsWith("//") && !trimmed.startsWith("*");
          })
          .some((line) => /import\.meta\.env(?!\s*\.)/.test(line)),
      )
      .map((path) => path.slice(ADMIN_SRC.length));

    expect(
      offenders,
      "Whole-object import.meta.env reads serialize every VITE_* value, including " +
        "retired exact-email settings left in a shell or gitignored env file.",
    ).toEqual([]);
  });
});
