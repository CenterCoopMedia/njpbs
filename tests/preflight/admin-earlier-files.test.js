import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KEEP_MS, keepEarlierAdminFiles, ownAdminFiles } from "../../scripts/lib/admin-earlier-files.mjs";
import { providerCall } from "../../scripts/lib/provider-call.mjs";

const origin = "https://admin.example.org";
const start = Date.parse("2026-12-23T22:00:00Z");
const day = 24 * 60 * 60_000;
let folder, live, notes;

/** A new build with these files, deployed at this time. The live site is then exactly its upload. */
async function deploy(files, now, options = {}) {
  const dist = mkdtempSync(join(folder, "dist-"));
  mkdirSync(join(dist, "assets"));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dist, "assets", name), text);
  const keep = () => keepEarlierAdminFiles({
    dist, origin, now, note: (line) => notes.push(line),
    call: (label, call, settings) => providerCall(label, call, { ...settings, wait: () => {}, log: () => {} }),
    request: async (url) => {
      const path = url.slice(origin.length + 1);
      if (options.answer?.(path)) return options.answer(path);
      return live?.has(path) ? new Response(live.get(path)) : new Response("Page not found", { status: 404 });
    },
  });
  const result = await keep();
  const upload = new Map(readdirSync(join(dist, "assets")).map((name) => [`assets/${name}`, readFileSync(join(dist, "assets", name), "utf8")]));
  upload.set("admin-files.json", readFileSync(join(dist, "admin-files.json"), "utf8"));
  return { dist, keep, result, upload };
}
const names = (upload) => [...upload.keys()].filter((path) => path.startsWith("assets/")).map((path) => path.slice(7)).sort();

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "admin-earlier-files-"));
  live = null;
  notes = [];
});
afterEach(() => rmSync(folder, { recursive: true }));

describe("files of earlier Boardwalk builds", () => {
  it("stay online for seven days after the deploy that replaced them", async () => {
    live = (await deploy({ "Desk-aaaaaaaa.js": "desk 1", "react-rrrrrrrr.js": "react" }, start)).upload;
    expect(notes).toEqual([expect.stringContaining("no file list yet"), "Admin files: 2 of this build and 0 of earlier builds (0.0 MB)"]);
    // The first build was live for three days, so its seven days start now.
    live = (await deploy({ "Desk-bbbbbbbb.js": "desk 2", "react-rrrrrrrr.js": "react" }, start + 3 * day)).upload;
    expect(names(live)).toEqual(["Desk-aaaaaaaa.js", "Desk-bbbbbbbb.js", "react-rrrrrrrr.js"]);
    expect(live.get("assets/Desk-aaaaaaaa.js")).toBe("desk 1");
    // Later deploys do not start its time again.
    live = (await deploy({ "Desk-cccccccc.js": "desk 3" }, start + 9 * day)).upload;
    expect(names(live)).toEqual(["Desk-aaaaaaaa.js", "Desk-bbbbbbbb.js", "Desk-cccccccc.js", "react-rrrrrrrr.js"]);
    live = (await deploy({ "Desk-dddddddd.js": "desk 4" }, start + 3 * day + KEEP_MS)).upload;
    expect(names(live)).toEqual(["Desk-bbbbbbbb.js", "Desk-cccccccc.js", "Desk-dddddddd.js", "react-rrrrrrrr.js"]);
  });

  it("gives the same upload when the step runs again, and names only its own files as the build", async () => {
    live = (await deploy({ "Desk-aaaaaaaa.js": "desk 1" }, start)).upload;
    const again = await deploy({ "Desk-bbbbbbbb.js": "desk 2" }, start + day);
    const before = readFileSync(join(again.dist, "admin-files.json"), "utf8");
    expect(await again.keep()).toMatchObject({ own: 1, kept: 1 });
    expect(readFileSync(join(again.dist, "admin-files.json"), "utf8")).toBe(before);
    expect(ownAdminFiles(again.dist)).toEqual(["Desk-bbbbbbbb.js"]);
  });

  it.each([
    ["an error", () => new Response("", { status: 503 }), "HTTP 503"],
    ["a sign-in redirect", () => new Response(null, { status: 302 }), "HTTP 302"],
    ["a page in place of the list", () => new Response("<!doctype html>"), "SyntaxError"],
    ["a file name that leaves the folder", () => Response.json({ schemaVersion: 1, files: { "../x-aaaaaaaa.js": { sha256: "a".repeat(64) } } }), "invalid list"],
  ])("goes on with one warning when the live list is %s", async (_name, answer, reason) => {
    const { result, upload } = await deploy({ "Desk-bbbbbbbb.js": "desk 2" }, start, { answer: (path) => path === "admin-files.json" && answer() });
    expect(result).toMatchObject({ own: 1, kept: 0 });
    expect(names(upload)).toEqual(["Desk-bbbbbbbb.js"]);
    expect(notes.filter((line) => line.startsWith("Warning"))).toEqual([expect.stringContaining(reason)]);
  });

  it("leaves out an earlier file that is gone or has other bytes, and says so", async () => {
    live = (await deploy({ "A-aaaaaaaa.js": "a", "B-bbbbbbbb.js": "b", "C-cccccccc.js": "c" }, start)).upload;
    live.delete("assets/A-aaaaaaaa.js");
    live.set("assets/B-bbbbbbbb.js", "other");
    const { dist, result } = await deploy({ "Desk-bbbbbbbb.js": "desk 2" }, start + day);
    expect(result).toMatchObject({ kept: 1, lost: ["A-aaaaaaaa.js", "B-bbbbbbbb.js"] });
    expect(existsSync(join(dist, "assets/B-bbbbbbbb.js"))).toBe(false);
    expect(Object.keys(JSON.parse(readFileSync(join(dist, "admin-files.json"), "utf8")).files)).toEqual(["Desk-bbbbbbbb.js", "C-cccccccc.js"]);
    expect(notes).toContain("Warning: 2 earlier Admin files were not read: A-aaaaaaaa.js, B-bbbbbbbb.js");
  });

  it("lists each file with the checksum of its bytes", async () => {
    const { upload } = await deploy({ "Desk-aaaaaaaa.js": "desk 1" }, start);
    expect(JSON.parse(upload.get("admin-files.json"))).toEqual({ schemaVersion: 1,
      files: { "Desk-aaaaaaaa.js": { sha256: createHash("sha256").update("desk 1").digest("hex") } } });
  });
});
