import { createHash } from "node:crypto";
import previewPair from "../../functions/lib/cms-preview-pair.js";
import readerSession from "../../functions/lib/cms-reader-session.js";

const api = () => previewPair;
const sessionApi = () => readerSession;
const FIRST_INSTALL_STAGE = "legacy-first-install";
const HEX = /^[a-f0-9]{64}$/;
const SCOPES = ["publicOld", "publicNew", "previewOld", "previewNew"];
const FEATURES = ["publicCode", "postChrome", "settings", "capabilities"];
const ENDPOINTS = {
  publicCode: "cmsReadPairCurrentCodeV2",
  postChrome: "cmsGetPublicPage",
  settings: "cmsGetPublishedSettings",
  capabilities: "cmsGetPublicPage",
  previewRequest: "cmsPreviewStatus",
};
const object = (value) => value && typeof value === "object" && !Array.isArray(value);
const bytesDigest = (value) => createHash("sha256").update(value).digest("hex");
class CmsReaderBridgeError extends Error {
  constructor(code) {
    super("CMS reader bridge refused");
    this.name = "CmsReaderBridgeError";
    this.code = code;
  }
}
function fail(code) {
  throw new CmsReaderBridgeError(code);
}
function exact(value, keys) {
  if (!object(value) || Object.keys(value).length !== keys.length || keys.some((key) => !Object.hasOwn(value, key)))
    fail("bridge-request-invalid");
}
function identities(readers) {
  exact(readers, ["functions", "cmsApi"]);
  return Object.fromEntries(
    Object.entries(readers).map(([component, reader]) => {
      if (
        api().parseReader(reader).component !== component ||
        ![1, 2].every((v) => reader.supported.adminSession.includes(v))
      )
        fail("bridge-reader-invalid");
      return [component, sessionApi().readerSessionDigest(reader)];
    }),
  );
}
export function parseCmsReaderBridgeRequest(input) {
  if (!object(input) || (Object.hasOwn(input, "stage") && input.stage !== FIRST_INSTALL_STAGE))
    fail("bridge-request-invalid");
  const first = Object.hasOwn(input, "stage");
  exact(input, [
    "schemaVersion",
    "operationId",
    "expectedStateDigest",
    "readers",
    "cases",
    ...(first ? ["stage", "refusals", "legacyPublicSelectorDigest"] : []),
  ]);
  if (
    input.schemaVersion !== 2 ||
    !/^reader-[a-z0-9][a-z0-9-]{0,63}$/.test(input.operationId) ||
    !HEX.test(input.expectedStateDigest) ||
    !Array.isArray(input.cases) ||
    input.cases.length < (first ? 28 : 36) ||
    input.cases.length > (first ? 28 : 128) ||
    (first &&
      (!HEX.test(input.legacyPublicSelectorDigest) || !Array.isArray(input.refusals) || input.refusals.length !== 2))
  )
    fail("bridge-request-invalid");
  identities(input.readers);
  const seen = new Set();
  for (const row of [...input.cases, ...(first ? input.refusals : [])]) {
    const refusal = first && input.refusals.includes(row);
    exact(row, [
      "scope",
      "feature",
      "version",
      "pairDigest",
      "endpoint",
      "body",
      "expected",
      ...(first ? ["sourcePairDigest"] : []),
    ]);
    exact(row.expected, ["status", "contentType", "bodyDigest"]);
    const key = `${row.scope}:${row.version}:${row.feature}`;
    const scopes = first ? (refusal ? ["publicNew"] : ["publicOld", "previewOld", "previewNew"]) : SCOPES;
    if (
      !scopes.includes(row.scope) ||
      ![1, 2].includes(row.version) ||
      seen.has(key) ||
      !HEX.test(row.pairDigest) ||
      !Object.hasOwn(ENDPOINTS, row.feature) ||
      row.endpoint !== ENDPOINTS[row.feature] ||
      !object(row.body) ||
      Buffer.byteLength(JSON.stringify(row.body)) > 1_500_000 ||
      row.expected.status !== (refusal ? 503 : 200) ||
      (first && !HEX.test(row.sourcePairDigest)) ||
      (refusal &&
        (row.feature !== "publicCode" ||
          row.expected.bodyDigest !== bytesDigest(JSON.stringify({ error: "Private pair CODE unavailable" })))) ||
      row.expected.contentType !== "application/json" ||
      !HEX.test(row.expected.bodyDigest)
    )
      fail("bridge-case-invalid");
    if (
      (row.feature === "publicCode" && (row.body.mode !== "current-code-v2" || row.body.schemaVersion !== 2)) ||
      (row.feature === "postChrome" && row.body.mode !== "no-build-post-v1") ||
      (row.feature === "capabilities" && row.body.mode !== "no-build-page-v1") ||
      (row.feature === "settings" && typeof row.body.id !== "string") ||
      (row.feature === "previewRequest" && !row.scope.startsWith("preview"))
    )
      fail("bridge-case-invalid");
    seen.add(key);
  }
  for (const scope of first ? ["publicOld", "previewOld", "previewNew"] : SCOPES)
    for (const version of [1, 2]) {
      const required = scope.startsWith("preview") ? [...FEATURES, "previewRequest"] : FEATURES;
      if (required.some((feature) => !seen.has(`${scope}:${version}:${feature}`))) fail("bridge-coverage-incomplete");
    }
  return structuredClone(input);
}
