// Keeps the files of earlier Boardwalk builds online after a deploy (#2064).
//
// A Pages deploy replaces every file. A tab from before it still asks for the old names when staff open a screen,
// a dialog, an editor part or the search worker for the first time. So each deploy adds the files of the builds of
// the last days to its own upload. `admin-files.json` beside them lists every file with its checksum, and the next
// deploy reads that list from the live Admin. It needs no other storage.
//
// This is a comfort step. A list or a file that cannot be read never stops a release: a broken Admin must stay
// repairable. The tab then uses its own recovery (admin/src/lib/page-file-load.ts).
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { failureText, httpFault, permanentFault, providerCall } from "./provider-call.mjs";

export const ADMIN_FILES_LIST = "admin-files.json";
// Seven days: a tab that stays open over a weekend or a short absence keeps working. An older tab still has the
// recovery of page-file-load.ts, which reloads a screen and asks an editor to save first.
export const KEEP_MS = 7 * 24 * 60 * 60_000;
// Measured on the busiest week, 17 to 23 December 2026: 21 releases gave 1,980 files and 97 MB, against 199 files and
// 21 MB for one build, because about half of the files keep their name from one build to the next.
// Cloudflare Pages takes at most 20,000 files in one upload, so half of that leaves room for the rest of the Admin.
export const MAX_KEPT_FILES = 10_000;
const NAME = /^[\w.-]+-[\w-]{8}\.[A-Za-z0-9]+$/;
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** The files of this checkout's own build. A repeated deploy step finds earlier files beside them. */
export function ownAdminFiles(dist) {
  const folder = join(dist, "assets");
  if (!existsSync(folder)) return [];
  const list = join(dist, ADMIN_FILES_LIST);
  const listed = existsSync(list) ? JSON.parse(readFileSync(list, "utf8")).files : {};
  return readdirSync(folder)
    .filter((name) => listed[name]?.keepUntil === undefined)
    .sort();
}

function parseList(value) {
  if (value?.schemaVersion !== 1 || !value.files || typeof value.files !== "object") throw new Error("invalid list");
  for (const [name, file] of Object.entries(value.files))
    if (
      !NAME.test(name) ||
      !/^[0-9a-f]{64}$/.test(file?.sha256 ?? "") ||
      !(file.keepUntil === undefined || Number.isSafeInteger(file.keepUntil))
    )
      throw new Error("invalid list");
  return value.files;
}

/** Adds earlier files and the new list to `dist`. Returns what it kept. */
export async function keepEarlierAdminFiles({
  dist,
  origin,
  headers = {},
  request = fetch,
  now = Date.now(),
  call = providerCall,
  note = console.log,
}) {
  const read = (path, absent) =>
    call(
      `Admin file ${path}`,
      async () => {
        const response = await request(`${origin}/${path}`, {
          headers,
          redirect: "manual",
          signal: AbortSignal.timeout(30_000),
        });
        if (absent && response.status === 404) return null;
        if (response.status !== 200) throw httpFault(response);
        return Buffer.from(await response.arrayBuffer());
      },
      { permanent: permanentFault },
    );
  const own = ownAdminFiles(dist);
  const files = Object.fromEntries(
    own.map((name) => [name, { sha256: digest(readFileSync(join(dist, "assets", name))) }]),
  );
  let earlier = {};
  try {
    const list = await read(ADMIN_FILES_LIST, true);
    if (list) earlier = parseList(JSON.parse(list.toString("utf8")));
    else note("The live Admin has no file list yet, so this deploy keeps no earlier files.");
  } catch (error) {
    note(
      `Warning: the file list of the live Admin was not read (${failureText(error)}). This deploy keeps no earlier files; open tabs use their own recovery.`,
    );
  }
  // The live build ends now; a file that was already kept keeps its own end.
  const wanted = Object.entries(earlier)
    .map(([name, file]) => ({ name, sha256: file.sha256, keepUntil: file.keepUntil ?? now + KEEP_MS }))
    .filter(({ name, keepUntil }) => !files[name] && keepUntil > now)
    .sort((left, right) => right.keepUntil - left.keepUntil);
  if (wanted.length > MAX_KEPT_FILES)
    note(`Warning: ${wanted.length} earlier Admin files; only the newest ${MAX_KEPT_FILES} are kept.`);
  const queue = wanted.slice(0, MAX_KEPT_FILES);
  mkdirSync(join(dist, "assets"), { recursive: true });
  let bytes = 0;
  const lost = [];
  const kept = [];
  // Ten at a time, so the step does not open one connection for each file.
  await Promise.all(
    Array.from({ length: 10 }, async () => {
      for (let file = queue.shift(); file; file = queue.shift()) {
        try {
          const path = join(dist, "assets", file.name);
          // A repeated step has the file already.
          const body = existsSync(path) ? readFileSync(path) : await read(`assets/${file.name}`);
          if (digest(body) !== file.sha256) throw new Error("checksum differs");
          writeFileSync(path, body);
          bytes += body.length;
          kept.push(file);
        } catch {
          lost.push(file.name);
        }
      }
    }),
  );
  for (const { name, sha256, keepUntil } of kept.sort((a, b) => (a.name < b.name ? -1 : 1)))
    files[name] = { sha256, keepUntil };
  if (lost.length)
    note(`Warning: ${lost.length} earlier Admin files were not read: ${lost.sort().slice(0, 5).join(", ")}`);
  writeFileSync(join(dist, ADMIN_FILES_LIST), `${JSON.stringify({ schemaVersion: 1, files })}\n`);
  note(
    `Admin files: ${own.length} of this build and ${kept.length} of earlier builds (${(bytes / 1024 / 1024).toFixed(1)} MB)`,
  );
  return { own: own.length, kept: kept.length, bytes, lost };
}
