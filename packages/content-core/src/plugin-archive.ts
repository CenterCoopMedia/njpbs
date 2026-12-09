/** Host checks on a built plugin archive: checks 2, 3, 4 and 6 in docs/cms/plugins.md. Pure; the caller unzips. */
import { parse } from "parse5";
import {
  PluginError,
  pluginAccessIncrease,
  readPluginFeed,
  readPluginManifest,
  type PluginManifest,
} from "./plugins.ts";
// Functions compiles each contract file into its own bundle, so callers catch the class this file throws.
export { PluginError };

/** Keeps intake inside one workflow job and one upload. */
export const MAX_PLUGIN_ARCHIVE_BYTES = 5 * 1024 * 1024;
/** Stops a small compressed archive from expanding past the Function's memory. */
export const MAX_PLUGIN_UNPACKED_BYTES = 25 * 1024 * 1024;

export type PluginArchiveCheckName = "manifest" | "static" | "data";
export interface PluginArchiveProblem {
  check: PluginArchiveCheckName;
  path: string;
  message: string;
}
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
    if (header.every((byte) => byte === 0)) return files;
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
    if (!path || path.startsWith("/") || path.split("/").some((part) => part === ".." || part === "." || part === "")) {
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

/** Removes control characters and spaces, as browsers ignore them inside a URL scheme. */
function compact(value: string): string {
  return [...value].filter((char) => char.charCodeAt(0) > 0x20).join("");
}
/** True when an address leaves the build: a scheme (data: included) or a host. Escapes count as remote. */
function remote(address: string): boolean {
  const value = compact(address).toLowerCase();
  if (value.startsWith("data:image/")) return false; // A self-contained image; the content policy allows data: images.
  return value.startsWith("//") || /^[a-z][a-z0-9+.-]*:/.test(value) || value.includes("\\");
}
/** Decode CSS escapes so `\68 ttps:` reads as `https:`. */
function cssText(text: string): string {
  return text
    .replace(/\\([0-9a-f]{1,6})[ \t\n]?/gi, (_, hex: string) =>
      String.fromCodePoint(Math.min(Number.parseInt(hex, 16), 0x10ffff)),
    )
    .replace(/\\(.)/g, "$1");
}
/** Each url() and @import address in a stylesheet. Linear: no overlapping repetition. */
function cssAddresses(text: string): string[] {
  const css = cssText(text);
  const out: string[] = [];
  for (const match of css.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))|@import\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    out.push(match.slice(1).find((part) => part !== undefined) ?? "");
  }
  return out;
}
const LOAD_ATTRIBUTES = new Set(["src", "href", "srcset", "data", "poster", "background"]);
const NAVIGATION_TAGS = new Set(["a", "area", "form", "base"]);
const CREDENTIAL =
  /\b(?:gh[pousr]_|github_pat_|AIza|AKIA|xox[baprs]-|sk-|sk_live_|pk_live_|rk_live_)[A-Za-z0-9._-]{12,}\b|-----BEGIN [A-Z ]*PRIVATE KEY-----/;
const DYNAMIC_CODE = /\beval\s*\(|\bnew\s+Function\s*\(/;

interface HtmlNode {
  nodeName: string;
  tagName?: string;
  attrs?: { name: string; value: string }[];
  childNodes?: HtmlNode[];
  content?: HtmlNode;
  value?: string;
}
// parse5 types each node kind apart; the walk reads every kind through HtmlNode. The untyped
// parameter also keeps the compiled Functions copy from taking parse5's Document type.
const htmlStack = (root: unknown): HtmlNode[] => [root as HtmlNode];
const INLINE_CODE = "Move inline event handlers and javascript: addresses into script files.";
const REMOTE_LOAD = "Load scripts, styles, images and frames only from the build.";
const REMOTE_STYLE = "Load styles, fonts and images only from the build.";

/** An address that runs code: javascript: or vbscript:, or a data: address other than an image. */
function codeAddress(value: string): boolean {
  const address = compact(value).toLowerCase();
  return (
    /^(?:javascript|vbscript):/.test(address) || (address.startsWith("data:") && !address.startsWith("data:image/"))
  );
}

function attributeProblem(tag: string, name: string, value: string): string | null {
  if (name.startsWith("on") || codeAddress(value)) return INLINE_CODE;
  // A style attribute, or an SVG presentation attribute such as fill="url(...)", carries CSS addresses.
  if (name === "style" || /url\(/i.test(value)) {
    if (cssAddresses(value).some(remote)) return REMOTE_STYLE;
    if (name === "style") return null;
  }
  if (!LOAD_ATTRIBUTES.has(name) || NAVIGATION_TAGS.has(tag)) return null;
  const addresses = name === "srcset" ? value.split(",").map((part) => part.trim().split(/\s+/)[0] ?? "") : [value];
  return addresses.some(remote) ? REMOTE_LOAD : null;
}

function elementProblem(node: HtmlNode): string | null {
  const attr = (name: string) => node.attrs?.find((item) => item.name === name)?.value;
  const inner = (node.childNodes ?? []).map((child) => child.value ?? "").join("");
  if (node.tagName === "style") return cssAddresses(inner).some(remote) ? REMOTE_STYLE : null;
  if (node.tagName !== "script" || attr("src") !== undefined) return null;
  const dataElement = attr("id") === "boardwalk-data" && attr("type") === "application/json" && !inner.trim();
  return dataElement ? null : "Move inline scripts into files.";
}

/** Problems in parsed HTML, with attribute values decoded the way the browser reads them. */
function htmlProblems(text: string): Set<string> {
  const problems = new Set<string>();
  const add = (problem: string | null) => {
    if (problem) problems.add(problem);
  };
  // An explicit stack: plugin HTML can nest deeper than the call stack allows.
  const stack = htmlStack(parse(text));
  for (let node = stack.pop(); node; node = stack.pop()) {
    for (const { name, value } of node.attrs ?? []) add(attributeProblem(node.tagName ?? "", name, value));
    add(elementProblem(node));
    for (const child of node.childNodes ?? []) stack.push(child);
    if (node.content) stack.push(node.content);
  }
  return problems;
}

function staticProblems(path: string, text: string): string[] {
  const extension = path.slice(path.lastIndexOf(".")).toLowerCase();
  const problems = new Set<string>();
  if (CREDENTIAL.test(text)) problems.add("Remove the text that looks like a credential.");
  if ([".html", ".htm", ".svg"].includes(extension)) for (const problem of htmlProblems(text)) problems.add(problem);
  if (extension === ".css" && cssAddresses(text).some(remote))
    problems.add("Load styles, fonts and images only from the build.");
  // Remote script imports are not scanned: the frame content policy in plugin-headers.ts refuses them.
  if ([".js", ".mjs"].includes(extension) && DYNAMIC_CODE.test(text)) problems.add("Remove eval and new Function.");
  return [...problems];
}

function tokenProblems(html: string, embedDatasets: string[], samples: Map<string, unknown>): string[] {
  const problems: string[] = [];
  for (const [token, key, path] of html.matchAll(/\{\{([a-z0-9-]+):([^}]+)\}\}/g)) {
    if (!embedDatasets.includes(key)) {
      problems.push(`${token} names a dataset the embed does not list.`);
      continue;
    }
    if (path === "$approvedOn" || path === "$revision") continue;
    if (!samples.has(key)) continue; // The sample problem is already reported.
    let value: unknown = samples.get(key);
    for (const part of path.split("."))
      value = value && typeof value === "object" ? (value as Record<string, unknown>)[part] : undefined;
    if (typeof value !== "string" && typeof value !== "number")
      problems.push(`${token} does not match a text or number in the sample feed.`);
  }
  return problems;
}

/**
 * Checks a built archive. `active` is the manifest of the active version, if one exists; the
 * installed id comes from the install record. A manifest failure stops the other checks.
 */
/** Check 6: each dataset's sample feed, against the manifest, the host rules and its own schema. */
function sampleChecks(
  files: Map<string, Uint8Array>,
  manifest: PluginManifest,
  validateSchema: PluginSchemaValidator,
  add: (check: PluginArchiveCheckName, path: string, message: string) => void,
): Map<string, unknown> {
  const samples = new Map<string, unknown>();
  for (const dataset of manifest.datasets) {
    const path = `samples/${dataset.key}.json`;
    const bytes = files.get(path);
    if (!bytes) {
      add("data", path, "Each dataset needs a sample feed.");
      continue;
    }
    let data: unknown;
    try {
      const feed = readPluginFeed(bytes, manifest);
      if (feed.dataset !== dataset.key) throw new PluginError(`dataset: Use ${dataset.key} in this sample.`);
      data = feed.data;
    } catch (error) {
      if (!(error instanceof PluginError)) throw error;
      add("data", path, error.message);
      continue;
    }
    const schemaBytes = files.get(dataset.schema);
    if (!schemaBytes) continue; // The missing schema is reported with the other entries.
    let schema: unknown;
    try {
      schema = JSON.parse(decoder.decode(schemaBytes));
    } catch {
      add("data", dataset.schema, "Use a valid JSON Schema file.");
      continue;
    }
    const schemaProblems = validateSchema(schema, data);
    for (const message of schemaProblems) add("data", path, message);
    if (!schemaProblems.length) samples.set(dataset.key, data);
  }
  return samples;
}

/**
 * Validates data against a dataset's JSON Schema and returns problem messages. The host supplies
 * the same validator that checks live feeds, so samples and feeds meet one rule.
 */
export type PluginSchemaValidator = (schema: unknown, data: unknown) => string[];

export function checkPluginArchive(
  files: Map<string, Uint8Array>,
  installedId: string,
  active: PluginManifest | null,
  validateSchema: PluginSchemaValidator,
): PluginArchiveResult {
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

  const entries = [
    ...manifest.screens.map((screen) => screen.entry),
    ...manifest.embeds.map((embed) => embed.entry),
    ...manifest.datasets.map((dataset) => dataset.schema),
    ...(manifest.icon ? [manifest.icon] : []),
  ];
  for (const entry of entries)
    if (!files.has(entry)) add("static", entry, "The file named in the manifest is not in the build.");
  // Every file gets the credential check, source maps included; the other checks follow the file type.
  for (const [path, bytes] of files) {
    for (const message of staticProblems(path, decoder.decode(bytes))) add("static", path, message);
  }

  const samples = sampleChecks(files, manifest, validateSchema, add);
  for (const embed of manifest.embeds) {
    const bytes = files.get(embed.entry);
    if (!bytes || embed.scripted) continue;
    for (const message of tokenProblems(decoder.decode(bytes), embed.datasets, samples))
      add("static", embed.entry, message);
  }
  return { manifest, problems, accessIncrease: active ? pluginAccessIncrease(active, manifest) : [] };
}
