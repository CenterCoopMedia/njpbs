import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { MIGRATION_INPUTS, parseMigrationSelection, selectMigrations } from "../../scripts/lib/deployment-components.mjs";

describe("independent migration selection", () => {
  it.each(Object.keys(MIGRATION_INPUTS))("parses a %s selection on its own", key => {
    expect(parseMigrationSelection(key)).toEqual([key]);
  });

  it.each(["unknown", "author-profiles,author-profiles", "author-profiles,", " author-profiles", "__proto__", "author-profiles\nextra", null])("refuses invalid repair selection %j", value => {
    expect(() => parseMigrationSelection(value)).toThrow("Migration selection is invalid");
  });

  it("automatically selects edited repairs from immutable source without advancing a false done bit", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "migration-selection-"));
    const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    const commit = () => {
      git("add", ".");
      git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "fixture");
      return git("rev-parse", "HEAD");
    };
    try {
      git("init", "-q"); mkdirSync(join(cwd, "scripts"));
      for (const file of Object.values(MIGRATION_INPUTS)) writeFileSync(join(cwd, file), "before");
      const baseline = commit();
      writeFileSync(join(cwd, MIGRATION_INPUTS["content-sections"]), "after");
      const source = commit();
      expect(await selectMigrations(baseline, source, [], { cwd })).toEqual(["content-sections"]);
      expect(await selectMigrations(baseline, source, ["content-sections", "author-profiles"], { cwd }))
        .toEqual(["author-profiles", "content-sections"]);
      expect(await selectMigrations(baseline, source, [], { cwd })).toEqual(["content-sections"]);
      expect(await selectMigrations(source, source, [], { cwd })).toEqual([]);
      writeFileSync(join(cwd, MIGRATION_INPUTS["author-profiles"]), "uncommitted");
      expect(await selectMigrations(source, source, [], { cwd })).toEqual([]);
      await expect(selectMigrations("a".repeat(40), source, [], { cwd })).rejects.toThrow();
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  });

  it("selects an explicit or changed registry repair and runs it when source proof is unavailable", async () => {
    const baseline = "a".repeat(40), source = "b".repeat(40);
    const listTree = async (sha, paths) => paths.map(path => `${path}:${path === "functions/lib/public-page-contract.js" ? sha : "same"}`).join("\n");
    const deps = { functionsMutated: true, listTree };
    expect(await selectMigrations(baseline, source, ["media-categories"], deps))
      .toEqual(["media-categories", "content-sections"]);
    expect(await selectMigrations(baseline, source, [], deps)).toEqual(["content-sections"]);
    expect(await selectMigrations(source, source, [], deps)).toEqual([]);
    expect(await selectMigrations(undefined, source, [], deps)).toEqual(["media-categories", "content-sections"]);
  });

  it("rejects an unknown repair before credentials or provider inspection", () => {
    try {
      execFileSync(process.execPath, [new URL("../../scripts/component-runner.mjs", import.meta.url).pathname, "functions", "plan"], {
        env: { CMS_DEPLOY_MIGRATIONS: "unknown", FIREBASE_SERVICE_ACCOUNT: "synthetic-private-value" },
        stdio: ["ignore", "pipe", "pipe"],
      });
      expect.unreachable("unknown repair must fail");
    } catch (error) {
      expect(error.status).toBe(1);
      expect(error.stderr.toString()).toContain("Migration selection is invalid");
      expect(error.stderr.toString()).not.toContain("synthetic-private-value");
      expect(error.stderr.toString()).not.toContain("Firebase credentials");
    }
  });


});
