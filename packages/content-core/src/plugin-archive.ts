/** Host checks on a built plugin archive: checks 2, 3, 4 and 6 in docs/cms/plugins.md. Pure; the caller unzips. */
import { PluginError, pluginAccessIncrease, readPluginFeed, readPluginManifest, type PluginManifest } from "./plugins.ts";

/** Keeps intake inside one workflow job and one upload. */
export const MAX_PLUGIN_ARCHIVE_BYTES = 5 * 1024 * 1024;
/** Stops a small compressed archive from expanding past the Function's memory. */
export const MAX_PLUGIN_UNPACKED_BYTES = 25 * 1024 * 1024;

export type PluginArchiveCheckName = "manifest" | "static" | "data";
export interface PluginArchiveProblem { check: PluginArchiveCheckName; path: string; message: string }
export interface PluginArchiveResult {
  manifest: PluginManifest | null;
  problems: PluginArchiveProblem[];
  /** Each access increase from the active version; a non-empty list waits for an admin. */
  accessIncrease: string[];
}

const BLOCK = 512;
const decoder = new TextDecoder();
function field(header: Uint8Array, start: number, length: number): string {
  const end = header.subarray(start, start + length).indexOf(0);
  return decoder.decode(header.subarray(start, end === -1 ? start + length : start + end));
}

/**
 * Regular files of a ustar archive (the intake workflow packs with `tar --format=ustar`), keyed by
 * path without a leading `./`. Links, devices, extension headers and paths that leave the root are refused.
 */
export function readPluginTar(bytes: Uint8Array): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  let offset = 0;
  let unpacked = 0;
  while (offset + BLOCK <= bytes.length) {
    const header = bytes.subarray(offset, offset + BLOCK);
    if (header.every(byte => byte === 0)) return files;
    if (field(header, 257, 5) !== "ustar") throw new PluginError("archive: Use a ustar archive.");
    const size = Number.parseInt(field(header, 124, 12).trim() || "0", 8);
    if (!Number.isSafeInteger(size) || size < 0) throw new PluginError("archive: A file size is not valid.");
    const prefix = field(header, 345, 155);
    const name = (prefix ? `${prefix}/` : "") + field(header, 0, 100);
    const type = String.fromCharCode(header[156] || 48);
    const path = name.replace(/^\.\//, "").replace(/\/$/, "");
    offset += BLOCK;
    if (type === "5") continue;
    if (type !== "0") throw new PluginError(`archive: ${name} is not a regular file.`);
    if (!path || path.startsWith("/") || path.split("/").some(part => part === ".." || part === "." || part === "")) {
      throw new PluginError(`archive: ${name} leaves the archive root.`);
    }
    unpacked += size;
    if (unpacked > MAX_PLUGIN_UNPACKED_BYTES) throw new PluginError("archive: The unpacked files exceed 25 MiB.");
    if (offset + size > bytes.length) throw new PluginError("archive: The archive ends inside a file.");
    if (files.has(path)) throw new PluginError(`archive: ${path} appears twice.`);
    files.set(path, bytes.slice(offset, offset + size));
    offset += Math.ceil(size / BLOCK) * BLOCK;
  }
  throw new PluginError("archive: The archive has no end marker.");
}

const SCHEME_OR_HOST = String.raw`(?:\/\/|(?!data:)[a-z][a-z0-9+.-]*:)`;
const REMOTE_HTML = new RegExp(String.raw`<(?:script|link|img|iframe|frame|source|video|audio|track|embed|object|image|use)\b[^>]*?\s(?:src|href|xlink:href|srcset|data|poster)\s*=\s*["']?\s*${SCHEME_OR_HOST}`, "i");
const REMOTE_CSS = new RegExp(String.raw`(?:url\(\s*["']?\s*|@import\s+["']\s*)${SCHEME_OR_HOST}`, "i");
const REMOTE_JS = new RegExp(String.raw`(?:\bimport\s*(?:[\w*{}\s,]*\bfrom\s*)?|\bimport\s*\(\s*|\bimportScripts\s*\(\s*)["'\x60]\s*${SCHEME_OR_HOST}`, "i");
const SCRIPT_TAG = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
const EVENT_HANDLER = /<[a-z][^>]*\son[a-z]+\s*=/i;
const JAVASCRIPT_URL = /\bjavascript\s*:/i;
const DYNAMIC_CODE = /\beval\s*\(|\bnew\s+Function\s*\(/;
const CREDENTIAL = /\b(?:gh[pousr]_|github_pat_|AIza|AKIA|xox[baprs]-|sk-|sk_live_|pk_live_|rk_live_)[A-Za-z0-9._-]{12,}\b|-----BEGIN [A-Z ]*PRIVATE KEY-----/;
const DATA_ELEMENT = /^\s(?=.*\bid\s*=\s*["']boardwalk-data["'])(?=.*\btype\s*=\s*["']application\/json["'])[^]*$/i;

function staticProblems(path: string, text: string): string[] {
  const extension = path.slice(path.lastIndexOf(".")).toLowerCase();
  const html = [".html", ".htm", ".svg"].includes(extension);
  const css = extension === ".css";
  const js = [".js", ".mjs"].includes(extension);
  const problems: string[] = [];
  if (CREDENTIAL.test(text)) problems.push("Remove the text that looks like a credential.");
  if (html && REMOTE_HTML.test(text)) problems.push("Load scripts, styles, images and frames only from the build.");
  if ((html || css) && REMOTE_CSS.test(text)) problems.push("Load styles, fonts and images only from the build.");
  if (js && REMOTE_JS.test(text)) problems.push("Import scripts only from the build.");
  if ((html || js) && DYNAMIC_CODE.test(text)) problems.push("Remove eval and new Function.");
  if (html) {
    for (const [, attributes, body] of text.matchAll(SCRIPT_TAG)) {
      if (/\ssrc\s*=/i.test(attributes)) continue;
      if (DATA_ELEMENT.test(attributes) && !body.trim()) continue;
      problems.push("Move inline scripts into files.");
      break;
    }
    if (EVENT_HANDLER.test(text) || JAVASCRIPT_URL.test(text)) problems.push("Move inline event handlers and javascript: addresses into script files.");
  }
  return problems;
}

function tokenProblems(html: string, embedDatasets: string[], samples: Map<string, unknown>): string[] {
  const problems: string[] = [];
  for (const [token, key, path] of html.matchAll(/\{\{([a-z0-9-]+):([^}]+)\}\}/g)) {
    if (!embedDatasets.includes(key)) { problems.push(`${token} names a dataset the embed does not list.`); continue; }
    if (path === "$approvedOn" || path === "$revision") continue;
    if (!samples.has(key)) continue; // The sample problem is already reported.
    let value: unknown = samples.get(key);
    for (const part of path.split(".")) value = value && typeof value === "object" ? (value as Record<string, unknown>)[part] : undefined;
    if (typeof value !== "string" && typeof value !== "number") problems.push(`${token} does not match a text or number in the sample feed.`);
  }
  return problems;
}

/**
 * Checks a built archive. `active` is the manifest of the active version, if one exists; the
 * installed id comes from the install record. A manifest failure stops the other checks.
 */
export function checkPluginArchive(files: Map<string, Uint8Array>, installedId: string, active: PluginManifest | null): PluginArchiveResult {
  const problems: PluginArchiveProblem[] = [];
  const add = (check: PluginArchiveCheckName, path: string, message: string) => problems.push({ check, path, message });
  const manifestBytes = files.get("boardwalk-plugin.json");
  if (!manifestBytes) {
    add("manifest", "boardwalk-plugin.json", "The build has no manifest.");
    return { manifest: null, problems, accessIncrease: [] };
  }
  let manifest: PluginManifest;
  try {
    manifest = readPluginManifest(manifestBytes);
  } catch (error) {
    if (!(error instanceof PluginError)) throw error;
    add("manifest", "boardwalk-plugin.json", error.message);
    return { manifest: null, problems, accessIncrease: [] };
  }
  if (manifest.id !== installedId) add("manifest", "boardwalk-plugin.json", `id: Use the installed id ${installedId}.`);

  const entries = [...manifest.screens.map(screen => screen.entry), ...manifest.embeds.map(embed => embed.entry),
    ...manifest.datasets.map(dataset => dataset.schema)];
  for (const entry of entries) if (!files.has(entry)) add("static", entry, "The file named in the manifest is not in the build.");
  for (const [path, bytes] of files) {
    if (!/\.(?:html?|svg|css|m?js|json|txt|md)$/i.test(path)) continue;
    for (const message of staticProblems(path, decoder.decode(bytes))) add("static", path, message);
  }

  const samples = new Map<string, unknown>();
  for (const dataset of manifest.datasets) {
    const path = `samples/${dataset.key}.json`;
    const bytes = files.get(path);
    if (!bytes) { add("data", path, "Each dataset needs a sample feed."); continue; }
    try {
      samples.set(dataset.key, readPluginFeed(bytes, manifest).data);
    } catch (error) {
      if (!(error instanceof PluginError)) throw error;
      add("data", path, error.message);
    }
  }
  for (const embed of manifest.embeds) {
    const bytes = files.get(embed.entry);
    if (!bytes || embed.scripted) continue;
    for (const message of tokenProblems(decoder.decode(bytes), embed.datasets, samples)) add("static", embed.entry, message);
  }
  return { manifest, problems, accessIncrease: active ? pluginAccessIncrease(active, manifest) : [] };
}
