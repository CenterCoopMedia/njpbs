/** Boardwalk plugin contract: manifest, feed envelope, access difference and nudge claims (docs/cms/plugins.md). */
import { MAX_DATASET_BYTES, validateDatasetRelease, type DatasetRelease } from "./datasets.ts";

export const PLUGIN_HOST_APIS = ["2026-12"] as const;
export const PLUGIN_PERMISSIONS = [
  "datasets:read",
  "datasets:draft",
  "datasets:connect",
  "content:read",
  "screens",
  "embeds",
  "embeds:scripted",
] as const;
export const PLUGIN_DATASET_KINDS = ["dataset-release", "record"] as const;
export const PLUGIN_SCREEN_ICONS = [
  "link",
  "file",
  "folder",
  "home",
  "calendar",
  "media",
  "users",
  "settings",
] as const;
/** The election connection bound; one plugin cannot fill the refresh queue. */
export const MAX_PLUGIN_DATASETS = 20;
/** A manifest arrives from a plugin repository; bound what the host parses and stores. */
export const MAX_PLUGIN_MANIFEST_BYTES = 64 * 1024;
export const GITHUB_OIDC_ISSUER = "https://token.actions.githubusercontent.com";
export const PLUGIN_DATA_WORKFLOW = ".github/workflows/data.yml";

export type PluginPermission = (typeof PLUGIN_PERMISSIONS)[number];
export interface PluginDataset {
  key: string;
  title: string;
  kind: (typeof PLUGIN_DATASET_KINDS)[number];
  visibility: "public";
  schema: string;
  feed: string;
}
export interface PluginScreen {
  id: string;
  title: string;
  entry: string;
  icon: (typeof PLUGIN_SCREEN_ICONS)[number];
}
export interface PluginEmbed {
  id: string;
  title: string;
  entry: string;
  datasets: string[];
  scripted: boolean;
}
export interface PluginManifest {
  manifestVersion: 1;
  id: string;
  name: string;
  description: string;
  maintainers: string[];
  version: string;
  /** Optional branding, reviewed and pinned with the code: the card's one line, who makes it, up to 6 features, a PNG icon. */
  summary?: string;
  publisher?: string;
  features?: string[];
  icon?: string;
  hostApi: (typeof PLUGIN_HOST_APIS)[number];
  permissions: PluginPermission[];
  datasets: PluginDataset[];
  screens: PluginScreen[];
  embeds: PluginEmbed[];
  secrets: string[];
}
export interface PluginRecordSummary {
  title: string;
  valueText: string;
  sourceName: string;
  sourceUrl: string;
  asOf: string;
}
export interface PluginFeed {
  feedVersion: 1;
  plugin: string;
  dataset: string;
  generatedAt: string;
  data: DatasetRelease | { summary: PluginRecordSummary; [field: string]: unknown };
}
/** The verified GitHub OIDC payload; the caller checks the signature before these claims. */
export interface PluginNudgeClaims {
  iss?: unknown;
  aud?: unknown;
  repository?: unknown;
  repository_id?: unknown;
  ref?: unknown;
  workflow_ref?: unknown;
  exp?: unknown;
  nbf?: unknown;
  [claim: string]: unknown;
}
/** The install record fields a nudge is checked against. */
export interface PluginNudgeBinding {
  audience: string;
  repository: string;
  repositoryId: string;
  defaultBranch: string;
}
export interface PluginNudge {
  plugin: string;
  dataset: string;
  commit: string;
}

/** `held` waits for staff (a correction); `invalid` changes nothing. */
export class PluginError extends Error {
  readonly reason: "invalid" | "held";
  constructor(message: string, reason: "invalid" | "held" = "invalid") {
    super(message);
    this.reason = reason;
  }
}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
const SEMVER = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const SECRET_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
const COMMIT = /^[0-9a-f]{40}$/;
const UTC_TIME = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(?:Z|\+00:00)$/;

function fail(path: string, message: string): never {
  throw new PluginError(`${path}: ${message}`);
}
function fields(
  value: unknown,
  keys: string[],
  path: string,
  optional: string[] = [],
): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(path, "Use an object.");
  const unknown = Object.keys(value).find((key) => !keys.includes(key) && !optional.includes(key));
  if (unknown !== undefined) fail(`${path}.${unknown}`, "Unknown field.");
  const missing = keys.find((key) => !(key in value));
  if (missing !== undefined) fail(`${path}.${missing}`, "Required field.");
}
function text(value: unknown, limit: number, path: string): asserts value is string {
  if (typeof value !== "string" || !value.trim() || value.length > limit) fail(path, `Use 1 to ${limit} characters.`);
}
function pattern(value: unknown, re: RegExp, path: string, hint: string): asserts value is string {
  if (typeof value !== "string" || !re.test(value)) fail(path, hint);
}
function slug(value: unknown, path: string, min = 1, max = 64): asserts value is string {
  pattern(value, SLUG, path, "Use lowercase letters, digits and single hyphens.");
  if (value.length < min || value.length > max) fail(path, `Use ${min} to ${max} characters.`);
}
function choice<T extends string>(value: unknown, choices: readonly T[], path: string): asserts value is T {
  if (typeof value !== "string" || !choices.includes(value as T)) fail(path, "Choose a listed value.");
}
function list(value: unknown, path: string): asserts value is unknown[] {
  if (!Array.isArray(value)) fail(path, "Use a list.");
}
function unique(values: string[], path: string) {
  const seen = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) fail(path, `Duplicate value ${value}.`);
    seen.add(value);
  }
}
/** A file path inside the plugin build: relative, no dot segments, the given extension. */
function buildPath(value: unknown, extension: string, path: string): asserts value is string {
  if (
    typeof value !== "string" ||
    value.length > 200 ||
    !value.endsWith(extension) ||
    value.split("/").some((part) => !/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(part) || part === "..")
  ) {
    fail(path, `Use a relative ${extension} path inside the build.`);
  }
}
function isoDate(value: unknown, path: string): asserts value is string {
  const parsed = typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00Z`) : null;
  if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value)
    fail(path, "Use a real ISO date.");
}
function httpsUrl(value: unknown, path: string): asserts value is string {
  text(value, 2000, path);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    fail(path, "Use an HTTPS address.");
  }
  if (url.protocol !== "https:" || url.username || url.password || /\s/.test(value))
    fail(path, "Use a credential-free HTTPS address.");
}

/**
 * Parse a manifest or feed file as received. The size limit applies to the bytes before parsing,
 * so whitespace counts and an oversized file costs no parse work.
 */
/**
 * A real UTC time (`Z` or `+00:00`, up to nine fraction digits) as a fixed-width string that sorts
 * in time order at full precision; null when the value is not one.
 */
function utcInstant(value: unknown): string | null {
  const match = typeof value === "string" ? UTC_TIME.exec(value) : null;
  if (!match) return null;
  const parsed = new Date(`${match[1]}Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 19) !== match[1]) return null;
  return `${match[1]}.${(match[2] ?? "").padEnd(9, "0")}`;
}

function parsePluginJson(raw: string | Uint8Array, kind: "manifest" | "feed"): unknown {
  const bytes = typeof raw === "string" ? new TextEncoder().encode(raw) : raw;
  const limit = kind === "manifest" ? MAX_PLUGIN_MANIFEST_BYTES : MAX_DATASET_BYTES;
  if (bytes.length > limit) fail(kind, `The file exceeds ${limit / 1024} KiB.`);
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    fail(kind, "Use UTF-8 text.");
  }
  try {
    return JSON.parse(text);
  } catch {
    fail(kind, "Use valid JSON.");
  }
}

/** The manifest boundary for intake and install (host API 2026-12): the file as received. */
export function readPluginManifest(raw: string | Uint8Array): PluginManifest {
  const value = parsePluginJson(raw, "manifest");
  validateManifest(value);
  return value;
}

function validateManifest(value: unknown): asserts value is PluginManifest {
  fields(
    value,
    [
      "manifestVersion",
      "id",
      "name",
      "description",
      "maintainers",
      "version",
      "hostApi",
      "permissions",
      "datasets",
      "screens",
      "embeds",
      "secrets",
    ],
    "manifest",
    ["summary", "publisher", "features", "icon"],
  );
  if (value.manifestVersion !== 1) fail("manifestVersion", "Use 1.");
  slug(value.id, "id", 3, 40);
  text(value.name, 60, "name");
  text(value.description, 1000, "description");
  if (value.summary !== undefined) text(value.summary, 120, "summary");
  if (value.publisher !== undefined) text(value.publisher, 60, "publisher");
  if (value.features !== undefined) {
    list(value.features, "features");
    if (value.features.length > 6) fail("features", "List at most 6 features.");
    value.features.forEach((feature, i) => text(feature, 80, `features.${i}`));
  }
  // The host decodes and re-encodes the icon when it reads the build (functions/lib/plugin-icon.js).
  if (value.icon !== undefined) buildPath(value.icon, ".png", "icon");
  list(value.maintainers, "maintainers");
  if (!value.maintainers.length) fail("maintainers", "Name at least one GitHub login.");
  value.maintainers.forEach((login, i) => pattern(login, GITHUB_LOGIN, `maintainers.${i}`, "Use a GitHub login."));
  pattern(value.version, SEMVER, "version", "Use a semantic version, for example 1.2.0.");
  choice(value.hostApi, PLUGIN_HOST_APIS, "hostApi");
  list(value.permissions, "permissions");
  value.permissions.forEach((permission, i) => choice(permission, PLUGIN_PERMISSIONS, `permissions.${i}`));
  unique(value.permissions as string[], "permissions");
  const granted = new Set(value.permissions as string[]);

  list(value.datasets, "datasets");
  if (value.datasets.length > MAX_PLUGIN_DATASETS) fail("datasets", `Use at most ${MAX_PLUGIN_DATASETS} datasets.`);
  for (const [i, dataset] of value.datasets.entries()) {
    const path = `datasets.${i}`;
    fields(dataset, ["key", "title", "kind", "visibility", "schema", "feed"], path);
    slug(dataset.key, `${path}.key`);
    text(dataset.title, 120, `${path}.title`);
    choice(dataset.kind, PLUGIN_DATASET_KINDS, `${path}.kind`);
    if (dataset.visibility !== "public") fail(`${path}.visibility`, "Version 1 carries public data only.");
    buildPath(dataset.schema, ".json", `${path}.schema`);
    buildPath(dataset.feed, ".json", `${path}.feed`);
  }
  const keys = (value.datasets as PluginDataset[]).map((dataset) => dataset.key);
  unique(keys, "datasets");
  unique(
    (value.datasets as PluginDataset[]).map((dataset) => dataset.feed),
    "datasets.feed",
  );

  list(value.screens, "screens");
  for (const [i, screen] of value.screens.entries()) {
    const path = `screens.${i}`;
    fields(screen, ["id", "title", "entry", "icon"], path);
    slug(screen.id, `${path}.id`);
    text(screen.title, 60, `${path}.title`);
    buildPath(screen.entry, ".html", `${path}.entry`);
    choice(screen.icon, PLUGIN_SCREEN_ICONS, `${path}.icon`);
  }
  unique(
    (value.screens as PluginScreen[]).map((screen) => screen.id),
    "screens",
  );

  list(value.embeds, "embeds");
  for (const [i, embed] of value.embeds.entries()) {
    const path = `embeds.${i}`;
    fields(embed, ["id", "title", "entry", "datasets", "scripted"], path);
    slug(embed.id, `${path}.id`);
    text(embed.title, 60, `${path}.title`);
    buildPath(embed.entry, ".html", `${path}.entry`);
    list(embed.datasets, `${path}.datasets`);
    if (!embed.datasets.length) fail(`${path}.datasets`, "Name at least one dataset.");
    embed.datasets.forEach((key, j) => {
      if (typeof key !== "string" || !keys.includes(key))
        fail(`${path}.datasets.${j}`, "Name a dataset in this manifest.");
    });
    unique(embed.datasets as string[], `${path}.datasets`);
    if (typeof embed.scripted !== "boolean") fail(`${path}.scripted`, "Use true or false.");
  }
  unique(
    (value.embeds as PluginEmbed[]).map((embed) => embed.id),
    "embeds",
  );

  list(value.secrets, "secrets");
  value.secrets.forEach((name, i) =>
    pattern(name, SECRET_NAME, `secrets.${i}`, "Use a name of capital letters, digits and underscores."),
  );
  unique(value.secrets as string[], "secrets");

  const needs = (permission: PluginPermission, used: boolean, what: string) => {
    if (used && !granted.has(permission)) fail("permissions", `${what} needs ${permission}.`);
  };
  needs("screens", value.screens.length > 0, "A screen");
  needs("embeds", value.embeds.length > 0, "An embed");
  needs(
    "embeds:scripted",
    (value.embeds as PluginEmbed[]).some((embed) => embed.scripted),
    "A scripted embed",
  );
  for (const permission of ["datasets:read", "datasets:draft", "datasets:connect"] as const) {
    if (granted.has(permission) && !value.datasets.length) fail("permissions", `${permission} needs a dataset.`);
  }
}

/**
 * The feed envelope and the host's own data rules. The plugin's JSON Schema check runs separately,
 * against the schema pinned in the active version. A correction is held for staff, never published.
 */
export function readPluginFeed(
  raw: string | Uint8Array,
  manifest: PluginManifest,
  lastGeneratedAt?: string,
): PluginFeed {
  const value = parsePluginJson(raw, "feed");
  validateFeed(value, manifest, lastGeneratedAt);
  return value;
}

function validateFeed(value: unknown, manifest: PluginManifest, lastGeneratedAt?: string): asserts value is PluginFeed {
  fields(value, ["feedVersion", "plugin", "dataset", "generatedAt", "data"], "feed");
  if (value.feedVersion !== 1) fail("feedVersion", "Use 1.");
  if (value.plugin !== manifest.id) fail("plugin", "Use the manifest id.");
  const dataset = manifest.datasets.find((item) => item.key === value.dataset);
  if (!dataset) fail("dataset", "Use a dataset key from the manifest.");
  const generated = utcInstant(value.generatedAt);
  if (generated === null) fail("generatedAt", "Use a UTC time, for example 2026-11-25T15:00:00Z.");
  const last = lastGeneratedAt === undefined ? null : utcInstant(lastGeneratedAt);
  if (last !== null && generated <= last) fail("generatedAt", "Use a time later than the last accepted feed.");
  if (dataset.kind === "dataset-release") {
    validateDatasetReleaseFeed(value.data);
    return;
  }
  if (!value.data || typeof value.data !== "object" || Array.isArray(value.data)) fail("data", "Use an object.");
  const summary = (value.data as Record<string, unknown>).summary;
  fields(summary, ["title", "valueText", "sourceName", "sourceUrl", "asOf"], "data.summary");
  text(summary.title, 300, "data.summary.title");
  text(summary.valueText, 120, "data.summary.valueText");
  text(summary.sourceName, 300, "data.summary.sourceName");
  httpsUrl(summary.sourceUrl, "data.summary.sourceUrl");
  isoDate(summary.asOf, "data.summary.asOf");
}

function validateDatasetReleaseFeed(data: unknown) {
  try {
    validateDatasetRelease(data, { complete: true });
  } catch (error) {
    fail("data", error instanceof Error ? error.message : "Invalid dataset release.");
  }
  if ((data as DatasetRelease).changeKind === "correction")
    throw new PluginError("data.changeKind: A correction waits for staff.", "held");
}

/** Each increase in access from the active version; any entry sends the version to an admin. */
export function pluginAccessIncrease(active: PluginManifest, next: PluginManifest): string[] {
  const added = (before: string[], after: string[], kind: string) =>
    after.filter((item) => !before.includes(item)).map((item) => `${kind} ${item}`);
  const scriptedBefore = active.embeds.filter((embed) => embed.scripted).map((embed) => embed.id);
  const scriptedAfter = next.embeds.filter((embed) => embed.scripted).map((embed) => embed.id);
  return [
    ...added(active.permissions, next.permissions, "permission"),
    ...added(
      active.datasets.map((dataset) => dataset.key),
      next.datasets.map((dataset) => dataset.key),
      "dataset",
    ),
    ...added(active.secrets, next.secrets, "secret"),
    ...added(scriptedBefore, scriptedAfter, "scripted embed"),
  ];
}

/**
 * What staff paste to install a plugin: a GitHub repository link or owner/name, or the link to one
 * release (/releases/tag/<tag>) or tag (/tree/<tag>). The admin page and the server read it with
 * this one parser. It names a repository and at most one tag; it never names a branch or a commit,
 * so the server resolves the tag (or, with neither, the newest release or the default branch head)
 * through the GitHub API to the one commit that the review and the install pin.
 */
export const GITHUB_LINK_HINT =
  "Paste a GitHub repository link or owner/name, or the link to one of its releases or tags.";
export const MAX_GITHUB_LINK_LENGTH = 1000;
/** GitHub rejects longer ref names in practice; the bound keeps each API path short. */
const MAX_GIT_REF_LENGTH = 255;
const REPOSITORY_NAME = /^[A-Za-z0-9._-]{1,100}$/;
export interface GitHubPluginLink {
  repository: string;
  tag: string | null;
}

/** A ref name git accepts (git check-ref-format): no empty, dot-led or .lock part, no "..", "@{", space, control or ~^:?*[\ character. */
export function validGitRefName(value: unknown): value is string {
  if (typeof value !== "string" || !value || value.length > MAX_GIT_REF_LENGTH || value === "@") return false;
  if (value.includes("..") || value.includes("@{") || value.endsWith(".") || /[\p{Cc} ~^:?*[\\]/u.test(value))
    return false;
  return value.split("/").every((part) => part !== "" && !part.startsWith(".") && !part.endsWith(".lock"));
}

export function parseGitHubPluginLink(input: unknown): GitHubPluginLink {
  const refuse = (): never => {
    throw new PluginError(GITHUB_LINK_HINT);
  };
  if (typeof input !== "string") return refuse();
  const value = input.trim();
  if (!value || value.length > MAX_GITHUB_LINK_LENGTH || /[\s\p{Cc}\\]/u.test(value)) return refuse();
  // Only https://github.com itself: anything else after the host (a port, a longer host name) or before it (user info) is refused.
  const link = /^https:\/\/github\.com(\/[^?#]*)?(?:\?[^#]*)?(?:#.*)?$/i.exec(value);
  const bare = /^[^/?#:@]+\/[^/?#:@]+\/?$/.test(value);
  if (!link && !bare) return refuse();
  // The path as typed, before any URL normalization, so a dot segment is refused rather than resolved.
  const parts = (link ? (link[1] ?? "") : `/${value}`).split("/").slice(1);
  if (parts.at(-1) === "") parts.pop();
  if (parts.length < 2 || parts.some((part) => part === "")) return refuse();
  const [owner, name, route, ...rest] = parts;
  if (!GITHUB_LOGIN.test(owner) || !REPOSITORY_NAME.test(name) || name === "." || name === "..") return refuse();
  const repository = `${owner}/${name}`;
  if (route === undefined) return { repository, tag: null };
  let segments: string[] = [];
  if (link && route === "releases" && rest[0] === "tag" && rest.length > 1) segments = rest.slice(1);
  else if (link && route === "tree" && rest.length > 0) segments = rest;
  else return refuse();
  let tag = "";
  try {
    tag = segments.map((segment) => decodeURIComponent(segment)).join("/");
  } catch {
    return refuse();
  }
  return validGitRefName(tag) ? { repository, tag } : refuse();
}

/** The canonical link to one tag of a repository, which the parser reads back to the same tag. */
export function githubTagLink(repository: string, tag: string): string {
  return `https://github.com/${repository}/releases/tag/${tag.split("/").map(encodeURIComponent).join("/")}`;
}

/** The nudge body: which dataset, and the data-branch commit that holds the feed. */
export function validatePluginNudge(value: unknown): asserts value is PluginNudge {
  fields(value, ["plugin", "dataset", "commit"], "nudge");
  slug(value.plugin, "plugin", 3, 40);
  slug(value.dataset, "dataset");
  pattern(value.commit, COMMIT, "commit", "Use the full 40-character commit SHA.");
}

/** Claims of a signature-verified GitHub OIDC token, checked against the install record. */
export function checkPluginNudgeClaims(
  claims: PluginNudgeClaims,
  binding: PluginNudgeBinding,
  nowSeconds: number,
): void {
  if (claims.iss !== GITHUB_OIDC_ISSUER) fail("iss", "Use a GitHub Actions token.");
  if (claims.aud !== binding.audience) fail("aud", "Use the Boardwalk nudge audience.");
  if (claims.repository !== binding.repository) fail("repository", "The token names another repository.");
  if (claims.repository_id !== binding.repositoryId) fail("repository_id", "The token names another repository.");
  if (claims.ref !== `refs/heads/${binding.defaultBranch}`) fail("ref", "Send the nudge from the default branch.");
  if (
    typeof claims.workflow_ref !== "string" ||
    !claims.workflow_ref.startsWith(`${binding.repository}/${PLUGIN_DATA_WORKFLOW}@`)
  ) {
    fail("workflow_ref", `Send the nudge from ${PLUGIN_DATA_WORKFLOW}.`);
  }
  if (typeof claims.exp !== "number" || claims.exp <= nowSeconds) fail("exp", "The token has expired.");
  if (claims.nbf !== undefined && (typeof claims.nbf !== "number" || claims.nbf > nowSeconds))
    fail("nbf", "The token is not valid yet.");
}
