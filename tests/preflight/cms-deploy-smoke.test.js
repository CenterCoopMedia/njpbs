import { copyImportClosure } from "../helpers/isolated-checkout.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

import {
  assertProductionManifest,
  AUTHENTICATED_POST_FUNCTION_NAMES,
  WORKER_FUNCTION_NAMES,
  PRIVATE_RPC_FUNCTION_NAMES,
  DEVICE_PAIRING_FUNCTION_NAMES,
  DEPLOYED_FUNCTION_NAMES,
  extractProductionExports,
  runCmsFunctionSmoke,
} from "../../scripts/smoke-cms-functions.mjs";
import { componentFailureDiagnostic } from "../../scripts/component-runner.mjs";
import { CALLER_REFUSED } from "../../scripts/lib/provider-call.mjs";
import { ENDPOINTS } from "../../cms-api/src/config.ts";
import { assertR2Lifecycle } from "../../scripts/assert-r2-lifecycle.mjs";
import { configurationInputs } from "../../scripts/lib/functions-configuration.mjs";
import { classifyPath } from "../../.github/scripts/ci-classifier.mjs";

const FUNCTIONS_INDEX = fileURLToPath(
  new URL("../../functions/index.js", import.meta.url),
);
const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const FIREBASE_CI = fileURLToPath(
  new URL("../../.github/workflows/firebase-ci.yml", import.meta.url),
);

const BASE_URL = "https://api.example.org";
const FUNCTIONS_ORIGIN = "https://us-central1-njpbs-site.cloudfunctions.net";
const ADMIN_ORIGIN = "https://admin.njpbs.org";
const VOICEOVER_FUNCTION_NAMES = Object.freeze([
  "cmsVoiceoverReview",
  "cmsGetVoiceoverAudio",
]);

function probeTargets(origin, method, names) {
  return names.map(name => `${method} ${origin}/${name}`);
}

// These groups form the production manifest checked against functions/index.js.
const EXPECTED_PROBES = [
  `GET ${BASE_URL}/health`,
  ...probeTargets(BASE_URL, "POST", AUTHENTICATED_POST_FUNCTION_NAMES),
  ...probeTargets(FUNCTIONS_ORIGIN, "POST", AUTHENTICATED_POST_FUNCTION_NAMES),
  ...WORKER_FUNCTION_NAMES.flatMap(name => [
    `POST ${BASE_URL}/${name}`,
    `POST ${FUNCTIONS_ORIGIN}/${name}`,
  ]),
  ...DEVICE_PAIRING_FUNCTION_NAMES.flatMap(name => [
    `GET ${BASE_URL}/${name}`,
    `POST ${FUNCTIONS_ORIGIN}/${name}`,
  ]),
  ...probeTargets(FUNCTIONS_ORIGIN, "POST", PRIVATE_RPC_FUNCTION_NAMES),
  `GET ${BASE_URL}/deactivateStaff`,
  ...probeTargets(BASE_URL, "OPTIONS", [
    "deactivateStaff", "submitStaffAccessRequest", "cmsUploadMedia", "cmsSubmitBugReport",
  ]),
  `HEAD ${FUNCTIONS_ORIGIN}/donationHealth`,
  `GET ${ADMIN_ORIGIN}`,
];

function expectedResponseFor(url, init = {}) {
  const parsedUrl = new URL(url);
  if (parsedUrl.origin === ADMIN_ORIGIN) {
    return { status: 200, headers: new Headers() };
  }
  if (parsedUrl.origin === FUNCTIONS_ORIGIN) {
    return { status: parsedUrl.pathname === "/donationHealth" ? 405 : 403, headers: new Headers() };
  }
  const endpoint = parsedUrl.pathname.slice(1);
  if (endpoint === "health") return { status: 200, headers: new Headers() };
  if (DEVICE_PAIRING_FUNCTION_NAMES.includes(endpoint) && init.method === "GET") {
    return { status: 405, headers: new Headers() };
  }
  if (endpoint === "deactivateStaff" && init.method === "GET") {
    return { status: 405, headers: new Headers() };
  }
  if (endpoint === "deactivateStaff" && init.method === "OPTIONS") {
    return {
      status: 204,
      headers: new Headers({
        "access-control-allow-headers": "authorization,content-type",
        "access-control-allow-methods": "GET,HEAD,PUT,PATCH,POST,DELETE",
        "access-control-allow-origin": ADMIN_ORIGIN,
      }),
    };
  }
  if (endpoint === "submitStaffAccessRequest" && init.method === "OPTIONS") {
    return {
      status: 204,
      headers: new Headers({
        "access-control-allow-headers":
          "authorization,content-type,x-firebase-appcheck",
        "access-control-allow-methods": "GET,HEAD,PUT,PATCH,POST,DELETE",
        "access-control-allow-origin": ADMIN_ORIGIN,
      }),
    };
  }
  if (
    ["cmsUploadMedia", "cmsSubmitBugReport"].includes(endpoint) &&
    init.method === "OPTIONS"
  ) {
    return {
      status: 204,
      headers: new Headers({
        "access-control-allow-headers": "authorization,content-type",
        "access-control-allow-methods": "GET,HEAD,PUT,PATCH,POST,DELETE",
        "access-control-allow-origin": ADMIN_ORIGIN,
      }),
    };
  }
  return { status: 401, headers: new Headers() };
}

// Skip installed dependencies before descending, as params.test.js does.
function runtimeParametersUnder(directory, prefix = "") {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "node_modules") return [];
    const path = join(directory, entry.name);
    const relativePath = `${prefix}${entry.name}`;
    if (entry.isDirectory()) return runtimeParametersUnder(path, `${relativePath}/`);
    if (!entry.name.endsWith(".js")) return [];
    const source = readFileSync(path, "utf8");
    return [...source.matchAll(/define(?:String|Float|Int|Boolean|List)\(\s*["']([A-Z0-9_]+)["']/g)]
      .map(([, name]) => ({ path: relativePath, name }));
  });
}

let functionDiscovery;
function discoverFunctions() {
  // One isolated process keeps the SDK registry clean and shares the costly
  // entry-point load. Firebase discovery resolves every export, including getters.
  functionDiscovery ??= JSON.parse(execFileSync(process.execPath, ["-e", [
    'const params = require("firebase-functions/params");',
    "params.clearParams();",
    "delete process.env.FUNCTIONS_EMULATOR;",
    'const functions = require("./functions/index.js");',
    "for (const name of Object.keys(functions)) {",
    '  if (typeof functions[name] !== "function") throw new Error(`Missing Function ${name}`);',
    "}",
    "const secrets = params.declaredParams",
    "  .map((param) => param.toSpec?.() ?? param)",
    '  .filter((param) => param.type === "secret")',
    "  .map((param) => param.name)",
    "  .sort();",
    "process.stdout.write(JSON.stringify({ secrets }));",
  ].join("\n")], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 60_000,
    env: { ...process.env, METADATA_SERVER_DETECTION: "none" },
  }));
  return functionDiscovery;
}

describe("CMS deployment smoke gate", () => {
  it("requires the complete current export manifest and refuses unknown names", () => {
    const current = readFileSync(FUNCTIONS_INDEX, "utf8");
    expect(() => assertProductionManifest(current)).not.toThrow();
    const source = names => names.map(name => `exports.${name} = handler;`).join("\n");
    for (const missing of DEPLOYED_FUNCTION_NAMES) {
      expect(() => assertProductionManifest(source(DEPLOYED_FUNCTION_NAMES.filter(name => name !== missing)))).toThrow("missing:");
    }
    expect(() => assertProductionManifest(source([...DEPLOYED_FUNCTION_NAMES, "unexpectedHandler"]))).toThrow("unexpected: unexpectedHandler");
  });

  const runtimeParameters = runtimeParametersUnder(join(REPO_ROOT, "functions"));
  it.each([
    ["runtime record only", "", "", "", 0],
    ["default off", "false", "", "", 0],
    ["admission paused", "false", "pilot-post", "njpbs-pilot-background", 0],
    ["admission enabled", "true", "pilot-post", "njpbs-pilot-background", 0],
    ["invalid flag", "yes", "", "", 1],
    ["invalid ID", "false", "pilot/post", "njpbs-pilot-background", 1],
    ["invalid bucket", "false", "pilot-post", "private/bucket", 1],
    ["missing ID", "true", "", "njpbs-pilot-background", 1],
    ["orphan bucket", "false", "", "njpbs-pilot-background", 1],
    ["enabled without settings", "true", "", "", 1],
    ["missing bucket", "true", "pilot-post", "", 1],
    ["incomplete paused settings", "false", "pilot-post", "", 1],
  ])("writes every declared runtime parameter for noninteractive deployment: %s", (_label, enabled, postId, bucket, expectedStatus) => {
    const env = configurationInputs({});
    Object.assign(env, {
      CMS_MEDIA_R2_BUCKET: "fixture-media", CMS_MEDIA_CLOUDFLARE_ZONE_ID: "d".repeat(32),
      CMS_ADMIN_BUILD_REVISION: "a".repeat(40), CMS_PREVIEW_RENDERER_SHA: "b".repeat(40),
      VITE_LIVE_PRODUCTION_ENABLED: "false", VITE_CMS_STUDIO_CONFIGURATION: "",
      CMS_ANALYTICS_CF_ZONE_ID: "a".repeat(32),
      CMS_ANALYTICS_GA4_PROPERTY_ID: "",
      CMS_ANALYTICS_MAILCHIMP_AUDIENCE_ID: "b".repeat(10),
      CLOUDFLARE_ACCOUNT_ID: "c".repeat(32),
      CMS_BUG_REPORT_TELEGRAM_CHAT_ID: "12345",
      CMS_STAFF_EMAIL_FROM: "sender@example.org", CMS_STAFF_EMAIL_REPLY_TO: "reply@example.org",
      CMS_BUG_REPORT_TELEGRAM_ADMIN_MAP: '{"12345":"fixture-user"}',
      TVSS_CALLSIGN: "teststation",
      PROXY_EXTRA_ORIGINS: "https://fixture.example",
      NO_BUILD_POST_ENABLED: enabled,
      NO_BUILD_POST_ID: postId,
      NO_BUILD_POST_BACKGROUND_BUCKET: bucket,
    });
    const root = mkdtempSync(join(tmpdir(), "cms-deploy-params-"));
    try {
      mkdirSync(join(root, "functions"));
      mkdirSync(join(root, "scripts/lib"), { recursive: true });
      mkdirSync(join(root, "config"));
      copyFileSync(join(REPO_ROOT, "scripts/lib/provider-call.mjs"), join(root, "scripts/lib/provider-call.mjs"));
      copyFileSync(join(REPO_ROOT, "config/functions-deployment.json"), join(root, "config/functions-deployment.json"));
      copyFileSync(join(REPO_ROOT, "scripts/resolve-media-purge.sh"), join(root, "scripts/resolve-media-purge.sh"));
      copyFileSync(
        join(REPO_ROOT, "scripts/resolve-cost-ledger-pulls.sh"),
        join(root, "scripts/resolve-cost-ledger-pulls.sh"),
      );
      const result = spawnSync(process.execPath, [join(REPO_ROOT, "scripts/component-runner.mjs"), "functions", "configure"], { cwd: root, encoding: "utf8", env: { PATH: process.env.PATH, ...env } });
      expect(result.error).toBeUndefined();
      expect(result.status, result.stderr).toBe(expectedStatus);
      if (expectedStatus !== 0) {
        expect(result.stderr).toMatch(/Invalid (?:instant publication configuration|Functions configuration: NO_BUILD_POST_(?:ENABLED|ID|BACKGROUND_BUCKET))/);
        expect(existsSync(join(root, "functions/.env.njpbs-site"))).toBe(false);
        return;
      }
      const output = readFileSync(join(root, "functions/.env.njpbs-site"), "utf8");
      const written = new Set([...output.matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map((match) => match[1]));
      for (const { path, name } of runtimeParameters) {
        expect(written.has(name), `${path}: ${name} missing from deploy environment`).toBe(true);
      }
      expect(output).toContain(`CMS_ANALYTICS_CF_ZONE_ID=${env.CMS_ANALYTICS_CF_ZONE_ID}\n`);
      expect(readFileSync(join(REPO_ROOT, ".github/workflows/cms-deploy.yml"), "utf8"))
        .toContain("CMS_DEPLOYMENT_VARIABLES_JSON: ${{ toJSON(vars) }}");
      if (!enabled && !postId && !bucket) {
        expect(output).not.toMatch(/^NO_BUILD_POST_/m);
      } else {
        expect(output).toContain(`NO_BUILD_POST_ENABLED=${enabled}\n`);
        expect(output).toContain(`NO_BUILD_POST_ID=${postId}\n`);
        expect(output).toContain(`NO_BUILD_POST_BACKGROUND_BUCKET=${bucket}\n`);
      }
      expect(JSON.parse(readFileSync(join(root, "functions/cost-ledger-pulls.generated.json"), "utf8"))).toEqual({
        COST_LEDGER_GCP_PULL: false, COST_LEDGER_CLOUDFLARE_PULL: false,
        COST_LEDGER_AWS_PULL: false, COST_LEDGER_GITHUB_PULL: false,
      });
      expect(output).toContain("TVSS_CALLSIGN=teststation\n");
      expect(output).toContain("PROXY_EXTRA_ORIGINS=https://fixture.example\n");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });


  it("passes Firebase deployment credentials to the secret metadata lookup", () => {
    const env = configurationInputs({});
    Object.assign(env, {
      CMS_MEDIA_R2_BUCKET: "fixture-media", CMS_MEDIA_CLOUDFLARE_ZONE_ID: "d".repeat(32),
      CMS_ADMIN_BUILD_REVISION: "a".repeat(40), CMS_PREVIEW_RENDERER_SHA: "b".repeat(40),
      VITE_LIVE_PRODUCTION_ENABLED: "false", VITE_CMS_STUDIO_CONFIGURATION: "",
      CMS_ANALYTICS_CF_ZONE_ID: "a".repeat(32),
      CMS_ANALYTICS_GA4_PROPERTY_ID: "",
      CMS_ANALYTICS_MAILCHIMP_AUDIENCE_ID: "b".repeat(10),
      CLOUDFLARE_ACCOUNT_ID: "c".repeat(32),
      CMS_BUG_REPORT_TELEGRAM_CHAT_ID: "12345",
      CMS_STAFF_EMAIL_FROM: "sender@example.org", CMS_STAFF_EMAIL_REPLY_TO: "reply@example.org",
      CMS_BUG_REPORT_TELEGRAM_ADMIN_MAP: '{"12345":"fixture-user"}',
      TVSS_CALLSIGN: "teststation",
      PROXY_EXTRA_ORIGINS: "https://fixture.example",
      COST_LEDGER_GCP_PULL: "true",
      COST_LEDGER_GCP_PROJECT: "njpbs-site",
      COST_LEDGER_GCP_BILLING_TABLE: "njpbs-site.billing.gcp_billing_export_v1",
      GOOGLE_APPLICATION_CREDENTIALS: "/tmp/firebase-service-account.json",
      NO_BUILD_POST_ENABLED: "false",
      NO_BUILD_POST_ID: "",
      NO_BUILD_POST_BACKGROUND_BUCKET: "",
    });
    const root = mkdtempSync(join(tmpdir(), "cms-deploy-cost-pulls-"));
    const bin = join(root, "bin");
    const marker = join(root, "gcloud-credential-path");
    try {
      mkdirSync(join(root, "functions"));
      mkdirSync(join(root, "scripts/lib"), { recursive: true });
      mkdirSync(join(root, "config"));
      copyFileSync(join(REPO_ROOT, "scripts/lib/provider-call.mjs"), join(root, "scripts/lib/provider-call.mjs"));
      copyFileSync(join(REPO_ROOT, "config/functions-deployment.json"), join(root, "config/functions-deployment.json"));
      copyFileSync(join(REPO_ROOT, "scripts/resolve-media-purge.sh"), join(root, "scripts/resolve-media-purge.sh"));
      mkdirSync(bin);
      copyFileSync(
        join(REPO_ROOT, "scripts/resolve-cost-ledger-pulls.sh"),
        join(root, "scripts/resolve-cost-ledger-pulls.sh"),
      );
      writeFileSync(
        join(bin, "gcloud"),
        `#!${process.execPath}
if(process.env.CMS_BUG_REPORT_TELEGRAM_ADMIN_MAP)process.exit(8); require("node:fs").writeFileSync(${JSON.stringify(marker)}, process.env.CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE); console.log("ENABLED");
`,
      );
      chmodSync(join(bin, "gcloud"), 0o755);
      execFileSync(process.execPath, [join(REPO_ROOT, "scripts/component-runner.mjs"), "functions", "configure"], {
        cwd: root,
        env: {
          PATH: `${bin}:${process.env.PATH}`,
          COST_PULL_CREDENTIAL_MARKER: marker,
          ...env,
        },
      });
      expect(readFileSync(marker, "utf8")).toBe("/tmp/firebase-service-account.json");
      expect(JSON.parse(readFileSync(join(root, "functions/cost-ledger-pulls.generated.json"), "utf8")).COST_LEDGER_GCP_PULL).toBe(true);
      expect(readFileSync(join(root, "functions/.env.njpbs-site"), "utf8")).toContain(
        "COST_LEDGER_GCP_PULL=true\n",
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("extracts lazyExport names alongside assignment exports", () => {
    expect(
      extractProductionExports(
        'lazyExport("cmsGetAnalytics", "./analytics");\nexports.health = health;\n',
      ),
    ).toEqual(["cmsGetAnalytics", "health"]);
  });

  it("keeps the CMS edge allowlist equal to the deployed client Functions", () => {
    // In production the Admin app reaches Cloud Functions only through the CMS
    // API worker, whose endpointPolicy refuses any path it does not know.
    // A missing route is unreachable; an extra route targets an undeployed
    // Function. The production manifest check above binds this list to exports.
    expect(Object.keys(ENDPOINTS).sort()).toEqual(
      [...AUTHENTICATED_POST_FUNCTION_NAMES, ...WORKER_FUNCTION_NAMES, ...DEVICE_PAIRING_FUNCTION_NAMES].sort(),
    );
    for (const name of [
      "cmsGetAuthorProfile",
      "cmsUpdateAuthorProfile",
      "cmsSetAuthorProfileVisibility",
      "cmsListAuthorProfiles",
      "cmsAdminUpdateAuthorProfile",
    ]) {
      expect(AUTHENTICATED_POST_FUNCTION_NAMES).toContain(name);
      expect(ENDPOINTS[name].contentType).toBe("json");
      // Only account recovery is reachable without a verified caller.
      expect(ENDPOINTS[name].auth).toBeUndefined();
    }
  });

  it("keeps machine endpoints on dedicated edge routes", () => {
    expect(WORKER_FUNCTION_NAMES).toEqual([
      "videoTranscriptWorkerClaim", "videoTranscriptWorkerHeartbeat",
      "videoTranscriptWorkerComplete", "videoTranscriptWorkerFail", "cmsPluginNudge", "cmsPluginIntake",
    ]);
    for (const endpoint of WORKER_FUNCTION_NAMES) {
      expect(DEPLOYED_FUNCTION_NAMES).toContain(endpoint);
      expect(AUTHENTICATED_POST_FUNCTION_NAMES).not.toContain(endpoint);
      expect(ENDPOINTS[endpoint]).toMatchObject({ contentType: "json", rateClass: "worker",
        auth: ["cmsPluginNudge", "cmsPluginIntake"].includes(endpoint) ? "github-oidc" : "worker" });
    }
  });

  it("probes studio pairing methods without creating codes or requiring enabled features", async () => {
    const requests = [];
    await runCmsFunctionSmoke({
      request: async (url, init = {}) => {
        requests.push({ url, init });
        return expectedResponseFor(url, init);
      },
    });
    expect(DEVICE_PAIRING_FUNCTION_NAMES).toEqual(["cmsPairLiveProductionDevice"]);
    for (const name of DEVICE_PAIRING_FUNCTION_NAMES) {
      expect(AUTHENTICATED_POST_FUNCTION_NAMES).not.toContain(name);
      const probes = requests.filter(({ url }) => new URL(url).pathname === `/${name}`);
      expect(probes).toEqual([
        { url: `${BASE_URL}/${name}`, init: {
          method: "GET", redirect: "manual", headers: { origin: ADMIN_ORIGIN },
        } },
        { url: `${FUNCTIONS_ORIGIN}/${name}`, init: {
          method: "POST", redirect: "manual",
          headers: { "content-type": "application/json", origin: ADMIN_ORIGIN }, body: "{}",
        } },
      ]);
    }
  });

  // #2652: Discovery took 13.7 s under load. Keep the 60 s allowance
  // for shared discovery, with the same runaway guard on the child.
  it("keeps preview discovery from declaring the deferred billing alert secret", () => {
    const discovered = discoverFunctions().secrets;

    // Existing names were characterized from origin/main. The private video
    // pair scopes remain explicit in the endpoint contract.
    // Keep the undeployed billing alert absent and cover every lazy export.
    expect(discovered).toEqual([
      "CMS_ANALYTICS_CF_TOKEN",
      "CMS_ANALYTICS_MAILCHIMP_KEY",
      "CMS_BUG_REPORT_GITHUB_TOKEN",
      "CMS_BUG_REPORT_GITHUB_WEBHOOK_SECRET",
      "CMS_BUG_REPORT_TELEGRAM_BOT_TOKEN",
      "CMS_BUG_REPORT_TELEGRAM_WEBHOOK_SECRET",
      "CMS_EDGE_ORIGIN_SECRET",
      "CMS_MEDIA_CACHE_PURGE_TOKEN",
      "CMS_MEDIA_R2_ACCESS_KEY_ID",
      "CMS_MEDIA_R2_SECRET_ACCESS_KEY",
      "CMS_PRIVATE_VIDEO_R2_READ_ACCESS_KEY_ID",
      "CMS_PRIVATE_VIDEO_R2_READ_SECRET_ACCESS_KEY",
      "CMS_PRIVATE_VIDEO_R2_WRITE_ACCESS_KEY_ID",
      "CMS_PRIVATE_VIDEO_R2_WRITE_SECRET_ACCESS_KEY",
      "CMS_STAFF_EMAIL_API_TOKEN",
      "CMS_TRANSCRIPTION_CREDENTIAL_KEY",
      "CMS_VOICEOVER_R2_ACCESS_KEY_ID",
      "CMS_VOICEOVER_R2_SECRET_ACCESS_KEY",
      "CUEZ_STORYDESK_API_KEY",
      "UGC_R2_ACCESS_KEY_ID",
      "UGC_R2_SECRET_ACCESS_KEY",
    ]);
  }, 60_000);

  it("uses only unauthenticated probes without real staff or content targets", async () => {
    const requests = [];
    const request = vi.fn(async (url, init = {}) => {
      requests.push({ url, init });
      return expectedResponseFor(url, init);
    });

    await expect(
      runCmsFunctionSmoke({
        baseUrl: BASE_URL,
        adminOrigin: ADMIN_ORIGIN,
        request,
      }),
    ).resolves.toEqual({ checked: EXPECTED_PROBES.length });

    expect(
      requests.map(({ url, init }) => `${init.method ?? "GET"} ${url}`),
    ).toEqual(EXPECTED_PROBES);

    for (const { init } of requests) {
      const headers = new Headers(init.headers);
      expect(headers.has("authorization")).toBe(false);
    }

    const posts = requests.filter(({ init }) => init.method === "POST");
    const multipartPosts = posts.filter(
      ({ url }) =>
        new URL(url).origin === BASE_URL &&
        ["/cmsUploadMedia", "/cmsReplaceMediaBinary", "/cmsSubmitBugReport"].includes(
          new URL(url).pathname,
        ),
    );
    expect(multipartPosts).toHaveLength(3);
    for (const multipartPost of multipartPosts) {
      expect(multipartPost.init.body).toBeInstanceOf(FormData);
      expect(new Headers(multipartPost.init.headers).has("content-type")).toBe(
        false,
      );
    }

    const jsonPosts = posts.filter((post) => !multipartPosts.includes(post));
    const privatePosts = jsonPosts.filter(({ url }) => {
      const { origin, pathname } = new URL(url);
      const name = pathname.slice(1);
      return (origin === FUNCTIONS_ORIGIN && PRIVATE_RPC_FUNCTION_NAMES.includes(name)) ||
        WORKER_FUNCTION_NAMES.includes(name);
    });
    expect(privatePosts).toHaveLength(PRIVATE_RPC_FUNCTION_NAMES.length + 2 * WORKER_FUNCTION_NAMES.length);
    for (const post of privatePosts) expect(new Headers(post.init.headers).has("origin")).toBe(false);
    for (const { init } of jsonPosts.filter((post) => !privatePosts.includes(post))) {
      expect(init.body).toBe("{}");
      expect(new Headers(init.headers).get("origin")).toBe(ADMIN_ORIGIN);
    }

    const preflight = requests.find(({ init }) => init.method === "OPTIONS");
    expect(
      new Headers(preflight.init.headers).get("access-control-request-headers"),
    ).toBe("authorization,content-type");

    const uploadPreflight = requests.find(
      ({ url, init }) =>
        init.method === "OPTIONS" &&
        new URL(url).pathname.slice(1) === "cmsUploadMedia",
    );
    expect(
      uploadPreflight,
      "cmsUploadMedia preflight probe missing",
    ).toBeDefined();
    const uploadPreflightHeaders = new Headers(uploadPreflight.init.headers);
    expect(uploadPreflightHeaders.get("origin")).toBe(ADMIN_ORIGIN);
    expect(uploadPreflightHeaders.get("access-control-request-method")).toBe(
      "POST",
    );
    expect(uploadPreflightHeaders.get("access-control-request-headers")).toBe(
      "authorization,content-type",
    );
    expect(
      requests.some(
        ({ url, init }) =>
          init.method === "OPTIONS" &&
          new URL(url).pathname === "/cmsSubmitBugReport",
      ),
      "cmsSubmitBugReport preflight probe missing",
    ).toBe(true);
  });

  it("fails immediately when an authorization boundary returns the wrong status", async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce({ status: 200 })
      .mockResolvedValueOnce({ status: 200 });

    await expect(
      runCmsFunctionSmoke({
        baseUrl: BASE_URL,
        adminOrigin: ADMIN_ORIGIN,
        request,
      }),
    ).rejects.toThrow(
      "cmsCuezStatus unauthenticated POST returned 200; expected 401",
    );
    expect(request).toHaveBeenCalledTimes(2);
    await expect(runCmsFunctionSmoke({ baseUrl: BASE_URL, request: async () => { throw Error("synthetic-private-provider-body"); }, wait: async () => {} }))
      .rejects.toMatchObject({ message: "health request failed" });
  });

  it.each([["a marked refusal", CALLER_REFUSED, 1], ["an unmarked error", undefined, 5]])(
    "names the cause when the request callback throws %s", async (_name, code, attempts) => {
      const message = "method HEAD not allowed by the caller's request callback";
      const request = vi.fn(async () => { throw Object.assign(new Error(message), code && { code }); });
      const log = vi.spyOn(console, "error").mockReturnValue();
      const error = await runCmsFunctionSmoke({ baseUrl: BASE_URL, request, wait: vi.fn() }).catch(error => error);
      log.mockRestore();
      expect(request).toHaveBeenCalledTimes(attempts);
      expect(componentFailureDiagnostic(error)).toBe(`health request failed; cause: ${code ? `${code}: ` : ""}${message}`);
    });

  it("bounds direct-origin probes and keeps edge probes serial", async () => {
    const active = new Map(), peak = new Map();
    const request = async (url, init = {}) => {
      const { origin } = new URL(url);
      const count = (active.get(origin) ?? 0) + 1;
      active.set(origin, count);
      peak.set(origin, Math.max(peak.get(origin) ?? 0, count));
      await Promise.resolve();
      active.set(origin, active.get(origin) - 1);
      return expectedResponseFor(url, init);
    };
    await expect(runCmsFunctionSmoke({ baseUrl: BASE_URL, request })).resolves.toEqual({ checked: EXPECTED_PROBES.length });
    expect(peak.get(BASE_URL)).toBe(1);
    expect(peak.get(FUNCTIONS_ORIGIN)).toBe(4);
  });

  it("passes three consecutive smoke runs with both account IP buckets exhausted", async () => {
    const exhausted = new Map([
      [`${BASE_URL}/submitStaffAccessRequest`, "17500"],
      [`${BASE_URL}/requestStaffPasswordReset`, "120"],
    ]);
    const request = async (url, init) => {
      const retryAfter = exhausted.get(url);
      if (init?.method === "POST" && retryAfter) {
        return new Response(null, { status: 429, headers: {
          "retry-after": retryAfter, "x-rate-limit-scope": "ip",
        } });
      }
      return expectedResponseFor(url, init);
    };

    for (let run = 0; run < 3; run += 1) {
      await expect(runCmsFunctionSmoke({ request })).resolves.toEqual({ checked: EXPECTED_PROBES.length });
    }
  });

  it.each([
    ["submitStaffAccessRequest", 429, { "x-rate-limit-scope": "ip" }],
    ["submitStaffAccessRequest", 429, { "x-rate-limit-scope": "ip", "retry-after": "0" }],
    ["requestStaffPasswordReset", 429, { "retry-after": "120" }],
    ["requestStaffPasswordReset", 200, {}],
    ["cmsCuezStatus", 429, { "x-rate-limit-scope": "ip", "retry-after": "120" }],
  ])("rejects an unexpected account or ordinary edge response (%s, %i, %j)", async (endpoint, status, headers) => {
    const request = async (url, init) => url === `${BASE_URL}/${endpoint}` && init?.method === "POST"
      ? new Response(null, { status, headers })
      : expectedResponseFor(url, init);
    await expect(runCmsFunctionSmoke({ request, wait: async () => {} }))
      .rejects.toThrow(`${endpoint} unauthenticated POST returned ${status}; expected 401`);
  });

  it("fails a direct-origin batch when one authorization refusal is missing", async () => {
    const originPaths = [];
    const request = async (url, init = {}) => {
      const { origin, pathname } = new URL(url);
      if (origin === FUNCTIONS_ORIGIN) originPaths.push(pathname);
      if (origin === FUNCTIONS_ORIGIN && pathname === "/cmsCuezListDestinations") return { status: 200 };
      return expectedResponseFor(url, init);
    };
    await expect(runCmsFunctionSmoke({ baseUrl: BASE_URL, request }))
      .rejects.toThrow("cmsCuezListDestinations direct-origin refusal returned 200; expected 403");
    expect(originPaths).toEqual(["/cmsCuezStatus", "/cmsCuezListDestinations", "/cmsCuezPrepareExport", "/cmsCuezSendExport"]);
  });

  it("refuses a configured functions URL other than the production bare origin", async () => {
    const request = vi.fn();

    await expect(
      runCmsFunctionSmoke({
        baseUrl: `${BASE_URL}/`,
        adminOrigin: ADMIN_ORIGIN,
        request,
      }),
    ).rejects.toThrow(
      "CMS API URL must match CMS_PRODUCTION_API_ORIGIN",
    );
    expect(request).not.toHaveBeenCalled();
  });

  it("fails when a 204 preflight omits browser-required CORS headers", async () => {
    const request = vi.fn(async (url, init = {}) => {
      const response = expectedResponseFor(url, init);
      if (init.method === "OPTIONS") {
        response.headers = new Headers({
          "access-control-allow-methods": "POST",
          "access-control-allow-origin": ADMIN_ORIGIN,
        });
      }
      return response;
    });

    await expect(
      runCmsFunctionSmoke({
        baseUrl: BASE_URL,
        adminOrigin: ADMIN_ORIGIN,
        request,
      }),
    ).rejects.toThrow(
      "deactivateStaff preflight missing access-control-allow-headers value authorization",
    );
  });



  it("keeps both private voiceover Functions in the authenticated current manifest", () => {
    for (const name of VOICEOVER_FUNCTION_NAMES) {
      expect(AUTHENTICATED_POST_FUNCTION_NAMES).toContain(name);
      expect(DEPLOYED_FUNCTION_NAMES).toContain(name);
    }
  });

  it("runs preflight tests when the gate script or deploy workflow changes", () => {
    const workflow = readFileSync(FIREBASE_CI, "utf8");
    const install = workflow.indexOf("- name: Install dependencies");
    const functionsLint = workflow.indexOf("- name: Functions lint");
    const functionsTests = workflow.indexOf("- name: Functions tests");

    expect(functionsLint).toBeGreaterThan(install);
    expect(functionsTests).toBeGreaterThan(functionsLint);
    expect(workflow).toContain("npm run lint -w njpbs-functions");
    for (const path of [
      "scripts/smoke-cms-functions.mjs",
      "scripts/assert-r2-lifecycle.mjs",
      "scripts/configure-cms-functions.mjs",
      "config/functions-configuration.json", "config/functions-deployment.json",
      "scripts/lib/functions-configuration.mjs", "scripts/lib/functions-secret-versions.mjs",
      "scripts/backfill-page-seed-media.mjs",
      "scripts/backfill-media-thumbnails.mjs",
      "scripts/backfill-byline-projections.mjs",
      "packages/content-core/src/content-model.ts",
    ]) {
      expect(classifyPath(path)?.firebase, path).toBe(true);
    }
  });


});

describe("Functions receipt inventory", () => {
  it("collects all live inventory pages with the selected release helper", async () => {
    const root = mkdtempSync(join(tmpdir(), "cms-release-receipt-"));
    try {
      await copyImportClosure(REPO_ROOT, root, ["scripts/lib/cms-component-receipt.mjs"], {
        assets: ["config/functions-configuration.json"],
      });
      const auth = join(root, "node_modules/google-auth-library");
      mkdirSync(auth, { recursive: true });
      writeFileSync(join(auth, "index.js"), `
        exports.GoogleAuth = class {
          async getClient() {
            return { request: async ({ url, params }) => {
              if (url !== "https://cloudfunctions.googleapis.com/v2/projects/njpbs-site/locations/us-central1/functions"
                  || params.pageSize !== 100) throw new Error("Unexpected inventory request");
              if (params.pageToken === undefined) return { data: {
                functions: [{ name: "functions/health", state: "ACTIVE" }], nextPageToken: "page-2",
              } };
              if (params.pageToken === "page-2") return { data: {
                functions: [{ name: "functions/cmsGetPage", state: "ACTIVE" }],
              } };
              throw new Error("Unexpected inventory page");
            } };
          }
        };
      `);
      const output = execFileSync(process.execPath, ["--input-type=module", "-e", `
        import { collectLiveIdentities } from "./scripts/lib/cms-component-receipt.mjs";
        console.log(JSON.stringify(await collectLiveIdentities("functions")));
      `], { cwd: root, encoding: "utf8" });
      expect(JSON.parse(output)).toEqual({
        region: "us-central1",
        activeCount: "2",
        inventoryFingerprint: expect.stringMatching(/^[0-9a-f]{64}$/),
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("R2 lifecycle validation", () => {
  const lifecycle = (rules) => ({ success: true, result: { rules } });
  const deleteRule = (prefix, maxAge) => ({
    enabled: true,
    conditions: prefix === undefined ? {} : { prefix },
    deleteObjectsTransition: { condition: { type: "Age", maxAge } },
  });
  const CORRECT_STAGING = deleteRule("cms-media-staging/", 604800);

  it("accepts the required staging rule alone", () => {
    expect(() => assertR2Lifecycle(lifecycle([CORRECT_STAGING]))).not.toThrow();
  });

  it("rejects a missing or wrong-age staging retention rule", () => {
    expect(() =>
      assertR2Lifecycle(lifecycle([deleteRule("cms-media-staging/", 999999)])),
    ).toThrow();
    expect(() => assertR2Lifecycle(lifecycle([]))).toThrow();
  });

  it("rejects a delete rule whose prefix is a parent of cms-media/", () => {
    expect(() =>
      assertR2Lifecycle(
        lifecycle([CORRECT_STAGING, deleteRule("cms-media/", 604800)]),
      ),
    ).toThrow();
    expect(() =>
      assertR2Lifecycle(lifecycle([CORRECT_STAGING, deleteRule("", 604800)])),
    ).toThrow();
    expect(() =>
      assertR2Lifecycle(
        lifecycle([CORRECT_STAGING, deleteRule(undefined, 604800)]),
      ),
    ).toThrow();
  });

  it("rejects a delete rule whose prefix is a child of cms-media/", () => {
    expect(() =>
      assertR2Lifecycle(
        lifecycle([
          CORRECT_STAGING,
          deleteRule("cms-media/originals/", 999999),
        ]),
      ),
    ).toThrow();
  });

  it("rejects an overlapping staging rule that expires before seven days even with a correct rule present", () => {
    expect(() =>
      assertR2Lifecycle(
        lifecycle([
          CORRECT_STAGING,
          deleteRule("cms-media-staging/tmp/", 86400),
        ]),
      ),
    ).toThrow();
    expect(() =>
      assertR2Lifecycle(
        lifecycle([CORRECT_STAGING, deleteRule("cms-media-staging/", 86400)]),
      ),
    ).toThrow();
  });

  it("rejects a staging-overlapping rule with a non-Age expiry condition", () => {
    const dateRule = {
      enabled: true,
      conditions: { prefix: "cms-media-staging/" },
      deleteObjectsTransition: {
        condition: { type: "Date", date: "2026-01-01T00:00:00Z" },
      },
    };
    expect(() =>
      assertR2Lifecycle(lifecycle([CORRECT_STAGING, dateRule])),
    ).toThrow();
  });

  it("rejects a staging-overlapping Age rule that omits maxAge", () => {
    const noMaxAge = {
      enabled: true,
      conditions: { prefix: "cms-media-staging/" },
      deleteObjectsTransition: { condition: { type: "Age" } },
    };
    expect(() =>
      assertR2Lifecycle(lifecycle([CORRECT_STAGING, noMaxAge])),
    ).toThrow();
  });

  it("rejects an unsuccessful lifecycle response", () => {
    expect(() =>
      assertR2Lifecycle({ success: false, result: { rules: [] } }),
    ).toThrow();
    expect(() => assertR2Lifecycle({ success: true, result: {} })).toThrow();
  });
});
