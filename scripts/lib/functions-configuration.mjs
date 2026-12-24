import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { studioTitleFilesParameter } from "./studio-title-files.mjs";
import { cmsTarget, isDevelopmentName } from "./cms-target.mjs";

const require = createRequire(import.meta.url);

export class FunctionsConfigurationError extends Error {
  name = "FunctionsConfigurationError";
}
export const configurationFailure = (message, options) => {
  throw new FunctionsConfigurationError(message, options);
};
const DEVELOPMENT_SOURCES = Object.freeze(["off", "target", "production"]);
const freezeRows = (rows) =>
  Object.freeze(Object.fromEntries(Object.entries(rows).map(([key, row]) => [key, Object.freeze(row)])));
const table = validateConfigurationTable(
  JSON.parse(readFileSync(new URL("../../config/functions-configuration.json", import.meta.url), "utf8")),
);
function knownKeys(record, allowed) {
  if (
    !record ||
    typeof record !== "object" ||
    Array.isArray(record) ||
    Object.keys(record).some((key) => !allowed.includes(key))
  ) {
    configurationFailure("Unknown or invalid Functions configuration table keys");
  }
}
export function validateConfigurationTable(table) {
  knownKeys(table, ["inputs", "parameters", "secrets", "provider"]);
  for (const [section, allowed] of Object.entries({
    inputs: [
      "variable",
      "development",
      "environment",
      "default",
      "type",
      "pattern",
      "required",
      "requiredWhen",
      "private",
    ],
    parameters: ["input", "value", "format", "group", "binding", "encoding"],
    secrets: ["compare", "minLength", "deployAdmin", "mediaPin", "pattern", "environment", "discoveryFlag"],
  })) {
    if (!table[section] || typeof table[section] !== "object" || Array.isArray(table[section]))
      configurationFailure("Invalid Functions configuration table section");
    for (const [name, row] of Object.entries(table[section])) {
      if (!/^[A-Z][A-Z0-9_]+$/.test(name)) configurationFailure("Invalid Functions configuration table binding");
      knownKeys(row, allowed);
      if (
        section === "inputs" &&
        (typeof row.default !== "string" || !["string", "boolean", "json"].includes(row.type))
      )
        configurationFailure("Invalid input type/default in Functions table");
      // requiredWhen names the boolean feature flags that cannot work without this input.
      if (
        section === "inputs" &&
        row.requiredWhen !== undefined &&
        (!Array.isArray(row.requiredWhen) ||
          !row.requiredWhen.length ||
          row.requiredWhen.some((flag) => table.inputs[flag]?.type !== "boolean") ||
          row.default !== "")
      )
        configurationFailure("Invalid requiredWhen flag in Functions table");
      // Every variable-backed input names its development source (see developmentInputs).
      if (
        section === "inputs" &&
        (row.variable === undefined
          ? row.development !== undefined
          : !DEVELOPMENT_SOURCES.includes(row.development) && !/^CMS_DEV_[A-Z0-9_]+$/.test(row.development ?? ""))
      ) {
        configurationFailure(`Invalid development source in Functions table: ${name}`);
      }
      // Workflow logs are public and show every repository variable, so a private input has none.
      // "development" also keeps it out of a production deploy.
      if (
        section === "inputs" &&
        row.private !== undefined &&
        (![true, "development"].includes(row.private) || row.variable !== undefined)
      )
        configurationFailure(`Invalid private input in Functions table: ${name}`);
      if (
        section === "parameters" &&
        (!["parameter", "environment"].includes(row.binding) ||
          (row.format && !["r2", "studio", "admin-map", "discovery"].includes(row.format)) ||
          (row.encoding !== undefined && (row.encoding !== "firebase-list" || row.binding !== "parameter")) ||
          (row.input && !Object.hasOwn(table.inputs, row.input)))
      )
        configurationFailure("Invalid runtime parameter binding in Functions table");
      if (
        section === "secrets" &&
        row.discoveryFlag !== undefined &&
        (table.inputs[row.discoveryFlag]?.type !== "boolean" ||
          table.parameters[row.discoveryFlag]?.format !== "discovery")
      ) {
        configurationFailure("Invalid secret discovery flag in Functions table");
      }
    }
  }
  knownKeys(table.provider, ["databaseId", "ttlField", "ttlCollections", "emailSignIn"]);
  knownKeys(table.provider.emailSignIn, ["enabled", "passwordRequired"]);
  if (
    table.provider.databaseId !== "(default)" ||
    table.provider.ttlField !== "expireAt" ||
    !Array.isArray(table.provider.ttlCollections) ||
    !table.provider.ttlCollections.length ||
    table.provider.ttlCollections.some((name) => typeof name !== "string" || !/^[A-Za-z][A-Za-z0-9]+$/.test(name)) ||
    new Set(table.provider.ttlCollections).size !== table.provider.ttlCollections.length ||
    table.provider.emailSignIn.enabled !== true ||
    table.provider.emailSignIn.passwordRequired !== true
  ) {
    configurationFailure("Invalid Functions auth or TTL configuration scope");
  }
  const mediaRoles = Object.values(table.secrets)
    .filter((row) => row.mediaPin)
    .map((row) => row.mediaPin)
    .sort();
  if (mediaRoles.join(",") !== "accessKeyId,secretAccessKey")
    configurationFailure("Invalid media credential role bindings");
  return table;
}
export const NATIVE_CONFIGURATION = Object.freeze({
  ...table.provider,
  ttlCollections: Object.freeze([...table.provider.ttlCollections]),
  emailSignIn: Object.freeze({ ...table.provider.emailSignIn }),
});
export const CONFIGURATION_INPUTS = freezeRows(table.inputs);
export const RUNTIME_PARAMETERS = freezeRows(table.parameters);
export const FUNCTION_SECRETS = freezeRows(table.secrets);
export const MEDIA_CREDENTIALS = Object.freeze(
  Object.fromEntries(
    Object.entries(FUNCTION_SECRETS)
      .filter(([, row]) => row.mediaPin)
      .map(([name, row]) => [row.mediaPin, name]),
  ),
);
export const CMS_RELEASE_SECRET_NAMES = Object.freeze(
  Object.keys(FUNCTION_SECRETS).filter((key) => FUNCTION_SECRETS[key].compare),
);
export const FUNCTION_RUNTIME_VARIABLES = Object.freeze(
  [
    ...new Set(
      Object.values(CONFIGURATION_INPUTS)
        .map((row) => row.variable)
        .filter(Boolean),
    ),
  ].sort(),
);

export const PRIVATE_INPUTS = Object.freeze(
  Object.keys(CONFIGURATION_INPUTS).filter((key) => CONFIGURATION_INPUTS[key].private),
);

/** Refuses a private input, or its development name, among the repository variables. Shows names only. */
export function refusePrivateVariables(variables) {
  const found = PRIVATE_INPUTS.flatMap((key) => [key, key.replace(/^CMS_/, "CMS_DEV_")]).filter((key) =>
    Object.hasOwn(variables, key),
  );
  if (found.length)
    configurationFailure(
      `Private configuration found in repository variables: ${found.join(", ")}. Workflow logs show variables: set it as an environment secret and delete the variable`,
    );
}

// config-input: CMS_BUG_REPORT_EMAIL_BCC, CMS_STAFF_EMAIL_ONLY_TO_SHA256
const hasPrivateInput = (key, env) => Boolean(env[key]?.trim());

/** Refuses a deploy that would end a private setting without a word. `liveVariables` is null when the live Functions
 * were not read: then each private input must be there. A setting for development alone can end: it has a safe default. */
export function requirePrivateInputs(liveVariables, env) {
  const absent = liveVariables
    ? privateInputDrift(liveVariables, env).absent
    : PRIVATE_INPUTS.filter((key) => CONFIGURATION_INPUTS[key].private === true && !hasPrivateInput(key, env));
  if (absent.length)
    configurationFailure(
      `${liveVariables ? "A private setting of the live Functions" : "The live Functions were not read, and a private setting"} has no secret in this environment: ${absent.join(", ")}`,
    );
}

/** Compares the private inputs with the settings of the live Functions. Returns names only.
 * An absent secret arrives as empty text, and an empty setting would end the live one without a word. To end
 * it on purpose, set the secret to an empty JSON list. */
export function privateInputDrift(liveVariables, env) {
  const text = (key, value, quotes = (list) => list) => {
    if (RUNTIME_PARAMETERS[key]?.encoding !== "firebase-list") return value ?? "";
    const list = firebaseListText(value ?? "");
    const items = list.includes("[") ? JSON.parse(quotes(list)) : list.split(",");
    return items.some(Boolean) ? JSON.stringify(items) : "";
  };
  // Firebase reads single quotes in a supplied list as double quotes (ParamValue.asList), and serves JSON.
  // config-input: CMS_BUG_REPORT_EMAIL_BCC, CMS_STAFF_EMAIL_ONLY_TO_SHA256
  const supplied = (key) => text(key, env[key], (list) => list.replaceAll("'", '"'));
  const drift = { absent: [], differs: [] };
  for (const key of PRIVATE_INPUTS) {
    try {
      const live = [...new Set(liveVariables.map((values) => text(key, values?.[key])))];
      if (!hasPrivateInput(key, env)) {
        if (live.some(Boolean)) drift[CONFIGURATION_INPUTS[key].private === true ? "absent" : "differs"].push(key);
      } else if (live.some((value) => value !== supplied(key))) drift.differs.push(key);
    } catch (error) {
      // The parse error can quote the value.
      configurationFailure(`Private configuration is not readable: ${key} (${error.name})`);
    }
  }
  return drift;
}

// toJSON(vars) merges production repository variables into the development
// environment, and step settings copy some of them. A dev run therefore takes
// each variable-backed input from the source its table row names:
// - a CMS_DEV_* variable: a dev-only value; unset leaves the table default.
// - "off": the table default (the feature stays off or empty in dev).
// - "target": the code value below.
// - "production": the production variable. Only the two shared zone ids
//   (development purges name only dev hostnames and dev cache tags)
//   and the GitHub publish app, because dev publishes through GitHub with
//   writeback (docs/cms/cloud-publisher.md).
function developmentInputs(env, variables) {
  const target = cmsTarget(env);
  const bucket = env.CMS_DEV_MEDIA_BUCKET?.trim();
  if (!isDevelopmentName(bucket)) configurationFailure("CMS_DEV_MEDIA_BUCKET must name a development bucket");
  return {
    ...Object.fromEntries(
      Object.entries(CONFIGURATION_INPUTS)
        .filter(([, row]) => row.development && !["off", "target"].includes(row.development))
        .map(([key, row]) => [key, variables[row.development === "production" ? row.variable : row.development]]),
    ),
    CMS_DEPLOYMENT_ENVIRONMENT: "development",
    CMS_PUBLISH_TRANSPORT: "github",
    CMS_WRITEBACK_CONFIGURED: "true",
    CMS_MEDIA_R2_BUCKET: bucket,
    CMS_ANALYTICS_MAILCHIMP_AUDIENCE_ID: "0000000000",
    CMS_PREVIEW_SERIALIZER_READY: "true",
    // The deploy workflow passes the selected GitHub Environment's smoke
    // target in the variables object, as it does for the seed.
    CMS_PREVIEW_SMOKE_TARGET: env.CMS_PREVIEW_SMOKE_TARGET ?? variables.CMS_PREVIEW_SMOKE_TARGET,
    CMS_STAFF_EMAIL_ADMIN_ORIGIN: target.adminOrigin,
    CMS_BUG_REPORT_ADMIN_ORIGIN: target.adminOrigin,
  };
}

export function configurationInputs(env) {
  let variables = {};
  try {
    variables = env.CMS_DEPLOYMENT_VARIABLES_JSON ? JSON.parse(env.CMS_DEPLOYMENT_VARIABLES_JSON) : {};
    if (
      !variables ||
      Array.isArray(variables) ||
      typeof variables !== "object" ||
      Object.values(variables).some((value) => typeof value !== "string")
    )
      throw new Error();
  } catch (error) {
    configurationFailure(`Deployment variables are invalid (${error.name})`);
  }
  refusePrivateVariables(variables);
  const development = cmsTarget(env).environment === "development" ? developmentInputs(env, variables) : null;
  return Object.fromEntries(
    Object.entries(CONFIGURATION_INPUTS).map(([key, row]) => [
      key,
      development && (row.variable || Object.hasOwn(development, key))
        ? (development[key] ?? row.default)
        : // Process/GitHub environments contain unrelated keys. Only native bindings
          // named by this table enter the strict configuration object.
          // config-input: CLOUDFLARE_ACCOUNT_ID
          // config-input: CMS_ADMIN_BUILD_REVISION, CMS_ANALYTICS_CF_ZONE_ID, CMS_ANALYTICS_GA4_PROPERTY_ID, CMS_ANALYTICS_MAILCHIMP_AUDIENCE_ID, CMS_BUG_REPORT_ADMIN_ORIGIN
          // config-input: CMS_BUG_REPORT_EMAIL_BCC, CMS_BUG_REPORT_EMAIL_FROM, CMS_BUG_REPORT_EMAIL_REPLY_TO, CMS_BUG_REPORT_GITHUB_REPOSITORY, CMS_BUG_REPORT_TELEGRAM_ADMIN_MAP
          // config-input: CMS_BUG_REPORT_GITHUB_REPOSITORY_ID, CMS_BUG_REPORT_FIX_GITHUB_REPOSITORY, CMS_BUG_REPORT_FIX_GITHUB_REPOSITORY_ID
          // config-input: CMS_BUG_REPORT_TELEGRAM_CHAT_ID, CMS_DEPLOYMENT_ENVIRONMENT, CMS_MEDIA_AWS_ARCHIVE_ACCOUNT_ID, CMS_MEDIA_AWS_ARCHIVE_ENABLED, CMS_MEDIA_AWS_ARCHIVE_ORIGINALS_BUCKET
          // config-input: CMS_MEDIA_AWS_ARCHIVE_ORIGINALS_PREFIX, CMS_MEDIA_AWS_ARCHIVE_ROLE_ARN, CMS_MEDIA_AWS_ARCHIVE_WORKING_BUCKET, CMS_MEDIA_AWS_ARCHIVE_WORKING_PREFIX, CMS_MEDIA_AWS_AUDIENCE
          // config-input: CMS_MEDIA_AWS_RENDITION_BUCKET, CMS_MEDIA_AWS_VIDEO_ACCOUNT_ID, CMS_MEDIA_AWS_VIDEO_BUCKET, CMS_MEDIA_AWS_VIDEO_ENABLED, CMS_MEDIA_AWS_VIDEO_PREFIX
          // config-input: CMS_MEDIA_AWS_VIDEO_ROLE_ARN, CMS_MEDIA_CLIP_PROCESSING_ENABLED, CMS_MEDIA_CLOUDFLARE_ZONE_ID, CMS_MEDIA_EDITOR_EXPORTS_ENABLED, CMS_MEDIA_MASTER_R2_BUCKET
          // config-input: CMS_MEDIA_ORIGINAL_BUCKETS
          // config-input: CMS_MEDIA_ORIGINAL_COPIES_ENABLED, CMS_MEDIA_PREVIEW_CONTROL_ROLE_ARN, CMS_MEDIA_PREVIEW_PROCESSING_ENABLED, CMS_MEDIA_PREVIEW_WORKFLOW_ARN, CMS_MEDIA_PURGE_REAL_DELETES_ENABLED
          // config-input: CMS_MEDIA_PURGE_SWEEP_ENABLED, CMS_MEDIA_R2_BUCKET, CMS_MEDIA_TRANSCRIPT_ALIGNMENT_CACHE_SHA256, CMS_MEDIA_TRANSCRIPT_ALIGNMENT_ENABLED, CMS_MEDIA_TRANSCRIPT_ALIGNMENT_MODEL_REPOSITORY
          // config-input: CMS_MEDIA_TRANSCRIPT_ALIGNMENT_MODEL_REVISION, CMS_MEDIA_TRANSCRIPT_AUDIO_ARTIFACT_SHA256, CMS_MEDIA_TRANSCRIPT_AUDIO_ENABLED, CMS_MEDIA_TRANSCRIPT_AUDIO_FUNCTION_ARN, CMS_MEDIA_TRANSCRIPT_BYOK_DATA_ROLE_ARN
          // config-input: CMS_MEDIA_TRANSCRIPT_BYOK_ENABLED, CMS_MEDIA_TRANSCRIPT_CONTROL_ROLE_ARN, CMS_MEDIA_TRANSCRIPT_DATA_ROLE_ARN, CMS_MEDIA_TRANSCRIPT_FALLBACK_ENABLED, CMS_MEDIA_TRANSCRIPT_LOCAL_ENABLED
          // config-input: CMS_MEDIA_TRANSCRIPT_PROCESSING_ENABLED, CMS_PREVIEW_RENDERER_SHA, CMS_PREVIEW_SERIALIZER_READY, CMS_PREVIEW_TRANSPORT, CMS_PRIVATE_VIDEO_ENABLED
          // config-input: CMS_PREVIEW_SMOKE_TARGET, CMS_PRIVATE_VIDEO_R2_BUCKET, CMS_PUBLISH_GITHUB_APP_ID, CMS_PUBLISH_GITHUB_INSTALLATION_ID, CMS_PUBLISH_GITHUB_REPOSITORY, CMS_PUBLISH_GITHUB_TRUSTED_ACTORS
          // config-input: CMS_PUBLISH_TRANSPORT, CMS_STAFF_EMAIL_ACCOUNTS, CMS_STAFF_EMAIL_ADMIN_ORIGIN, CMS_STAFF_EMAIL_FROM, CMS_STAFF_EMAIL_ONLY_TO_SHA256, CMS_STAFF_EMAIL_REPLY_TO, CMS_TRANSCRIPTION_CREDENTIAL_KEY_VERSION
          // config-input: CMS_VIDEO_REPLACEMENT_CLEANUP_DRY_RUN, CMS_VIDEO_REPLACEMENT_ENABLED
          // config-input: CMS_VOICEOVER_R2_BUCKET, CMS_WRITEBACK_CONFIGURED, COST_LEDGER_AWS_PULL, COST_LEDGER_CLOUDFLARE_ACCOUNT_ID, COST_LEDGER_CLOUDFLARE_PULL
          // config-input: COST_LEDGER_GCP_BILLING_TABLE, COST_LEDGER_GCP_PROJECT, COST_LEDGER_GCP_PULL, COST_LEDGER_GITHUB_ACCOUNT, COST_LEDGER_GITHUB_ACCOUNT_TYPE
          // config-input: COST_LEDGER_GITHUB_PULL, GITHUB_REPOSITORY, LIVE_PRODUCTION_ENABLED, NO_BUILD_POST_BACKGROUND_BUCKET, NO_BUILD_POST_ENABLED
          // config-input: NO_BUILD_POST_ID, PROXY_EXTRA_ORIGINS
          // config-input: TVSS_CALLSIGN, UGC_R2_BUCKET, VITE_CMS_STUDIO_CONFIGURATION, VITE_LIVE_PRODUCTION_ENABLED
          (env[key] ??
          // config-input: GITHUB_REPOSITORY
          (row.environment ? env[row.environment] : undefined) ??
          (row.variable ? variables[row.variable] : undefined) ??
          row.default),
    ]),
  );
}

export function runtimeParameters(input, discovery = {}, target = cmsTarget()) {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some((key) => !Object.hasOwn(CONFIGURATION_INPUTS, key))
  )
    configurationFailure("Unknown Functions configuration input");
  const values = {};
  for (const [key, row] of Object.entries(CONFIGURATION_INPUTS)) {
    const value = input[key] ?? row.default;
    if (
      typeof value !== "string" ||
      (row.type !== "json" && /[\r\n\0]/.test(value)) ||
      (row.required && !value) ||
      (value && row.pattern && !new RegExp(row.pattern).test(value)) ||
      (row.type === "boolean" && value !== "" && !["true", "false"].includes(value))
    )
      configurationFailure(`Invalid Functions configuration: ${key}`);
    if (value && row.private === "development" && target.environment !== "development")
      configurationFailure(`Invalid Functions configuration: ${key} is for development only`);
    values[key] = value;
  }
  for (const [key, row] of Object.entries(CONFIGURATION_INPUTS)) {
    const flag = row.requiredWhen?.find((name) => values[name] === "true");
    if (flag && !values[key])
      configurationFailure(`Invalid Functions configuration: ${key} is required when ${flag} is true`);
  }
  // Without these, the named accounts get no email and nothing says so before the first message is due.
  if (values.CMS_STAFF_EMAIL_ACCOUNTS) {
    const development = target.environment === "development";
    const missing = ["CMS_STAFF_EMAIL_FROM", "CMS_STAFF_EMAIL_REPLY_TO"].find((key) => !values[key]);
    if (missing) {
      const variable = development ? missing.replace("CMS_", "CMS_DEV_") : missing;
      configurationFailure(
        `Invalid Functions configuration: ${variable} is required when staff email accounts are named`,
      );
    }
  }
  // Original status and restore serve only sources whose bucket is in this list (functions/lib/source-originals.js).
  const originalBuckets = values.CMS_MEDIA_ORIGINAL_BUCKETS.split(",");
  for (const [flag, bucket] of [
    ["CMS_MEDIA_AWS_VIDEO_ENABLED", "CMS_MEDIA_AWS_VIDEO_BUCKET"],
    ["CMS_MEDIA_AWS_ARCHIVE_ENABLED", "CMS_MEDIA_AWS_ARCHIVE_ORIGINALS_BUCKET"],
    ["CMS_MEDIA_AWS_ARCHIVE_ENABLED", "CMS_MEDIA_AWS_ARCHIVE_WORKING_BUCKET"],
  ]) {
    if (values[flag] === "true" && !originalBuckets.includes(values[bucket])) {
      configurationFailure(`Invalid Functions configuration: CMS_MEDIA_ORIGINAL_BUCKETS must include ${bucket}`);
    }
  }
  // Production publishes through the serializer only; dev through GitHub only.
  if ((values.CMS_PUBLISH_TRANSPORT === "github") !== (target.environment === "development"))
    configurationFailure("Invalid Functions configuration: CMS_PUBLISH_TRANSPORT");
  const instant = ["NO_BUILD_POST_ENABLED", "NO_BUILD_POST_ID", "NO_BUILD_POST_BACKGROUND_BUCKET"].some(
    (key) => values[key],
  );
  if (
    instant &&
    (!["true", "false"].includes(values.NO_BUILD_POST_ENABLED) ||
      Boolean(values.NO_BUILD_POST_ID) !== Boolean(values.NO_BUILD_POST_BACKGROUND_BUCKET) ||
      (values.NO_BUILD_POST_ENABLED === "true" && !values.NO_BUILD_POST_ID))
  )
    configurationFailure("Invalid instant publication configuration");
  let adminMap;
  try {
    const map = JSON.parse(values.CMS_BUG_REPORT_TELEGRAM_ADMIN_MAP);
    const entries = Object.entries(map);
    if (
      !map ||
      Array.isArray(map) ||
      !entries.length ||
      entries.length > 20 ||
      entries.some(
        ([id, uid]) =>
          !/^-?[0-9]{1,20}$/.test(id) || typeof uid !== "string" || !uid || uid.length > 1500 || uid.includes("/"),
      )
    )
      throw new Error();
    adminMap = JSON.stringify(map).replaceAll("'", "\\u0027");
  } catch (error) {
    configurationFailure(`Invalid Functions configuration: CMS_BUG_REPORT_TELEGRAM_ADMIN_MAP (${error.name})`);
  }
  let titles;
  try {
    titles = studioTitleFilesParameter(values.VITE_CMS_STUDIO_CONFIGURATION, values.VITE_LIVE_PRODUCTION_ENABLED);
  } catch (error) {
    configurationFailure(`Studio preset configuration is unavailable (${error.name})`);
  }
  if (
    Object.keys(discovery).some((key) => RUNTIME_PARAMETERS[key]?.format !== "discovery") ||
    Object.values(discovery).some((value) => typeof value !== "string" || /[\r\n\0]/.test(value))
  )
    configurationFailure("Invalid discovery parameters");
  let fixtureEditor;
  try {
    fixtureEditor = JSON.parse(values.CMS_PREVIEW_SMOKE_TARGET)?.editor;
  } catch {
    // An unset fixture leaves the staff lists unfiltered.
  }
  const fixtureConfigForLists =
    typeof fixtureEditor === "string" ? JSON.stringify({ editor: fixtureEditor }).replaceAll("'", "\\u0027") : "";
  return Object.fromEntries(
    Object.entries(RUNTIME_PARAMETERS)
      .filter(([, row]) => row.group !== "instant" || instant)
      .map(([key, row]) => {
        const value =
          row.format === "studio"
            ? titles
            : row.format === "admin-map"
              ? adminMap
              : row.format === "r2"
                ? `https://${values[row.input]}.r2.cloudflarestorage.com`
                : row.format === "discovery"
                  ? discovery[key]
                  : key === "CMS_PREVIEW_SMOKE_TARGET"
                    ? fixtureConfigForLists
                    : row.input
                      ? values[row.input]
                      : key === "CMS_MEDIA_PUBLIC_ORIGIN"
                        ? target.mediaOrigin
                        : row.value;
        if (typeof value !== "string") configurationFailure(`Missing discovery parameter: ${key}`);
        return [key, row.encoding === "firebase-list" ? firebaseListText(value) : value];
      }),
  );
}

// Firebase splits list text on commas, so a blank input would serve [""].
// Comma lists drop blank items; JSON list text is kept as written.
export function firebaseListText(value) {
  if (value.includes("[")) return value;
  return (
    value
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
      .join(",") || "[]"
  );
}

// Firebase writes SDK list parameters as JSON in its serving environment.
// Other parameters, including JSON-formatted strings, retain their text.
export function servingRuntimeParameters(parameters) {
  const serving = { ...parameters };
  for (const name of Object.keys(serving)) {
    if (RUNTIME_PARAMETERS[name]?.encoding !== "firebase-list") continue;
    try {
      const { ParamValue } = require("firebase-tools/lib/deploy/functions/params.js");
      serving[name] = new ParamValue(serving[name], false, { list: true }).toSDK();
    } catch (error) {
      // The staged receipt helpers load this module without provider-call. A code (MODULE_NOT_FOUND) carries no parameter value.
      configurationFailure(
        `Invalid Firebase list parameter: ${name}${/^[A-Z][A-Z0-9_]+$/.test(error?.code ?? "") ? ` (${error.code})` : ""}`,
      );
    }
  }
  return serving;
}

export function runtimeDotenv(parameters) {
  return Object.entries(parameters)
    .map(([key, value]) => {
      if (!Object.hasOwn(RUNTIME_PARAMETERS, key) || typeof value !== "string" || /[\r\n\0]/.test(value))
        configurationFailure("Invalid runtime parameter");
      // Plain booleans/revisions also feed the unchanged pair installation parser.
      const encoded = /^[^\s#'"\\]*$/.test(value)
        ? value
        : ["CMS_STUDIO_TITLE_FILES", "CMS_BUG_REPORT_TELEGRAM_ADMIN_MAP"].includes(key)
          ? `'${value.replaceAll("'", "\\u0027")}'`
          : !value.includes("'")
            ? `'${value}'`
            : JSON.stringify(value);
      return `${key}=${encoded}\n`;
    })
    .join("");
}

export function validateDeploymentConfiguration(value, { projectId, codebase } = cmsTarget()) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).sort().join(",") !== "codebase,mediaCredentialVersions,projectId,region" ||
    value.projectId !== projectId ||
    value.region !== "us-central1" ||
    value.codebase !== codebase ||
    !value.mediaCredentialVersions ||
    typeof value.mediaCredentialVersions !== "object" ||
    Array.isArray(value.mediaCredentialVersions) ||
    Object.keys(value.mediaCredentialVersions).sort().join(",") !==
      Object.keys(FUNCTION_SECRETS)
        .filter((key) => FUNCTION_SECRETS[key].mediaPin)
        .sort()
        .join(",")
  ) {
    configurationFailure("Invalid Functions deployment scope or configuration keys");
  }
  for (const [name, reference] of Object.entries(value.mediaCredentialVersions)) {
    if (
      reference !== null &&
      (typeof reference !== "string" ||
        !new RegExp(`^projects/${projectId}/secrets/${name}/versions/[1-9][0-9]*$`).test(reference))
    ) {
      configurationFailure(`Invalid pinned secret version: ${name}`);
    }
  }
  return value;
}

export function desiredSecret(name, env, required = FUNCTION_SECRETS[name]?.compare) {
  const row = FUNCTION_SECRETS[name];
  if (!row) configurationFailure("Unknown Functions configuration secret");
  // config-input: CMS_ANALYTICS_CF_TOKEN, CMS_ANALYTICS_MAILCHIMP_KEY, CMS_BUG_REPORT_GITHUB_TOKEN, CMS_BUG_REPORT_GITHUB_WEBHOOK_SECRET, CMS_BUG_REPORT_TELEGRAM_BOT_TOKEN
  // config-input: CMS_BUG_REPORT_TELEGRAM_WEBHOOK_SECRET, CMS_EDGE_ORIGIN_SECRET, CMS_MEDIA_CACHE_PURGE_TOKEN, CMS_MEDIA_PURGE_R2_ACCESS_KEY_ID, CMS_MEDIA_PURGE_R2_SECRET_ACCESS_KEY
  // config-input: CMS_MEDIA_R2_ACCESS_KEY_ID, CMS_MEDIA_R2_SECRET_ACCESS_KEY, CMS_PRIVATE_VIDEO_R2_READ_ACCESS_KEY_ID, CMS_PRIVATE_VIDEO_R2_READ_SECRET_ACCESS_KEY, CMS_PRIVATE_VIDEO_R2_WRITE_ACCESS_KEY_ID
  // config-input: CMS_PRIVATE_VIDEO_R2_WRITE_SECRET_ACCESS_KEY, CMS_STAFF_EMAIL_API_TOKEN, CMS_TRANSCRIPTION_CREDENTIAL_KEY
  // config-input: CMS_VOICEOVER_R2_ACCESS_KEY_ID, CMS_VOICEOVER_R2_SECRET_ACCESS_KEY, COST_LEDGER_AWS_ACCESS_KEY_ID, COST_LEDGER_AWS_SECRET_ACCESS_KEY, COST_LEDGER_CLOUDFLARE_API_TOKEN
  // config-input: COST_LEDGER_GCP_BILLING_SA, COST_LEDGER_GITHUB_TOKEN, CUEZ_STORYDESK_API_KEY, HEALTHCHECKS_MEDIA_PURGE_SWEEP
  // config-input: UGC_R2_ACCESS_KEY_ID, UGC_R2_SECRET_ACCESS_KEY
  // config-input: CMS_PUBLICATION_WAKE_TOKEN
  let value = env[row.environment ?? name] ?? "";
  if (row.environment && typeof value === "string" && !value.trim()) value = "";
  if (
    typeof value !== "string" ||
    (required && !value) ||
    (value && (value.length < (row.minLength ?? 1) || (row.pattern && !new RegExp(row.pattern).test(value))))
  )
    configurationFailure(`Invalid provisioning value: ${name}`);
  return value;
}
