import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const ADMIN_SRC = fileURLToPath(new URL("../../admin/src/", import.meta.url));

function sourceFilesUnder(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFilesUnder(path);
    return /\.(?:ts|tsx)$/.test(entry.name) ? [path] : [];
  });
}

describe("admin public environment boundary", () => {
  it("connects the reviewed author-release switch to the Admin build, defaulting off", () => {
    const workflow = parse(readFileSync(new URL("../../.github/workflows/cms-staging-deploy.yml", import.meta.url), "utf8"));
    const build = workflow.jobs["admin-build"].steps.find((step) => step.name === "Build admin app");
    expect(build.env.VITE_AUTHOR_PAGES_LIVE).toBe("${{ vars.AUTHOR_PAGES_LIVE || 'false' }}");
  });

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
