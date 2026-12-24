import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { assertDevelopmentPagesConfig, assertDevelopmentWorkerConfig, cmsTarget, isDevelopmentHostname, isDevelopmentName } from "../../scripts/lib/cms-target.mjs";
import { assertDevelopmentSettings } from "../../scripts/lib/cms-development-settings.mjs";
import { configurationInputs, runtimeParameters, validateConfigurationTable } from "../../scripts/lib/functions-configuration.mjs";

const read = path => JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), "utf8"));
const devEnv = {
  CMS_TARGET: "development", CMS_DEV_ADMIN_ORIGIN: "https://dev-admin.njpbs.org", CMS_DEV_API_ORIGIN: "https://dev-cms-api.njpbs.org",
  CMS_DEV_PUBLIC_ORIGIN: "https://dev.njpbs.org", CMS_DEV_MEDIA_ORIGIN: "https://dev-media.example.org",
  CMS_DEV_API_WORKER: "njpbs-dev-cms-api", CMS_DEV_PREVIEW_RENDERER: "njpbs-dev-cms-preview-renderer", CMS_DEV_ADMIN_PAGES: "njpbs-dev-admin",
};

describe("CMS deploy target", () => {
  it("keeps production names and selects only dev names for development", () => {
    expect(cmsTarget({})).toMatchObject({ environment: "production", projectId: "njpbs-site", cmsApiWorker: "njpbs-cms-api",
      adminPages: "njpbs-admin", mediaOrigin: "https://media.njpbs.org", firebaseConfig: "firebase.json", codebase: "default" });
    expect(cmsTarget(devEnv)).toMatchObject({ environment: "development", projectId: "njpbs-site-dev", cmsApiWorker: "njpbs-dev-cms-api",
      adminPages: "njpbs-dev-admin", mediaOrigin: "https://dev-media.example.org", firebaseConfig: "firebase.dev.json", codebase: "dev",
      functionsOrigin: "https://us-central1-njpbs-site-dev.cloudfunctions.net" });
    expect(() => cmsTarget({ CMS_TARGET: "staging" })).toThrow(/production or development/);
  });

  it.each([
    ["CMS_DEV_API_WORKER", "njpbs-cms-api"], ["CMS_DEV_PREVIEW_RENDERER", "njpbs-cms-preview-renderer"], ["CMS_DEV_ADMIN_PAGES", "njpbs-admin"],
    ["CMS_DEV_API_WORKER", ""], ["CMS_DEV_ADMIN_ORIGIN", "https://admin.njpbs.org"], ["CMS_DEV_API_ORIGIN", "https://cms-api.njpbs.org"],
    ["CMS_DEV_MEDIA_ORIGIN", "https://media.njpbs.org"], ["CMS_DEV_PUBLIC_ORIGIN", "https://njpbs.org"], ["CMS_DEV_MEDIA_ORIGIN", "https://dev-media.example.org/"],
  ])("refuses a development target whose %s names production (%j)", (name, value) => {
    expect(() => cmsTarget({ ...devEnv, [name]: value })).toThrow(name);
  });

  it("recognizes dev names and hostnames only", () => {
    for (const name of ["njpbs-dev-cms-api", "template-dev-cms-api", "njpbs-dev"]) expect(isDevelopmentName(name)).toBe(true);
    for (const name of ["njpbs-cms-api", "njpbs", "njpbs-devtools", "njpbs-media"]) expect(isDevelopmentName(name)).toBe(false);
    for (const host of ["dev.njpbs.org", "dev-media.example.org", "dev-api.example.org"]) expect(isDevelopmentHostname(host)).toBe(true);
    for (const host of ["media.njpbs.org", "njpbs.org", "devmedia.njpbs.org", "cms-api.njpbs.org"]) expect(isDevelopmentHostname(host)).toBe(false);
  });
});

describe("development deploy settings", () => {
  const settings = {
    ...devEnv, CLOUDFLARE_DEV_PUBLIC_WORKER: "njpbs-dev-public", CMS_DEV_MEDIA_BUCKET: "njpbs-dev-media", CMS_DEV_PREVIEW_BUCKET: "njpbs-dev-cms-previews",
    CMS_DEV_PREVIEW_ORIGIN: "https://dev-preview.njpbs.org", CMS_DEV_PREVIEW_STAFF_WORKER: "njpbs-dev-preview-staff-sites",
    CMS_DEV_PREVIEW_WORKER: "njpbs-dev-cms-preview", CMS_DEV_SITE_PAGES: "njpbs-dev", CMS_DEV_STUDIO_BUCKET: "njpbs-dev-media-master",
    VITE_FIREBASE_API_KEY: "dev-key", FIREBASE_DEV_WEB_API_KEY: "dev-key", VITE_FIREBASE_APP_ID: "1:2:web:a", CMS_DEV_FIREBASE_WEB_APP_ID: "1:2:web:a",
    VITE_FIREBASE_APPCHECK_SITE_KEY: "dev-site-key", FIREBASE_DEV_APPCHECK_SITE_KEY: "dev-site-key",
    CMS_PREVIEW_SMOKE_TARGET: JSON.stringify({ editor: "/content/post/abc/edit", heading: "A post" }),
  };

  it("admits development values and lists every fault of a production one", () => {
    expect(() => assertDevelopmentSettings(settings, settings)).not.toThrow();
    const production = { VITE_FIREBASE_API_KEY: "production-key", VITE_FIREBASE_APP_ID: "1:1:web:a", VITE_FIREBASE_APPCHECK_SITE_KEY: "production-site-key",
      CMS_DEV_STUDIO_BUCKET: "njpbs-media-master", CMS_DEV_PREVIEW_BUCKET: "njpbs-cms-previews", CMS_DEV_PREVIEW_ORIGIN: "https://preview.njpbs.org",
      CMS_PREVIEW_SMOKE_TARGET: JSON.stringify({ editor: "https://admin.njpbs.org/content/post/abc/edit", heading: "A post" }) };
    const switches = { AUTHOR_PAGES_LIVE: "true", VITE_VIDEO_REPLACEMENT_ENABLED: "true" };
    const faults = name => { try { assertDevelopmentSettings({ ...settings, ...production, ...switches, ...name }, settings); } catch (error) { return error.message; } };
    for (const name of Object.keys({ ...production, ...switches })) expect(faults()).toContain(`- ${name} must`);
    expect(faults().split("\n- ")).toHaveLength(10);
    expect(faults()).not.toMatch(/production-|njpbs-media-master|preview\.njpbs/);
  });

  it.each(["FIREBASE_DEV_WEB_API_KEY", "FIREBASE_DEV_APPCHECK_SITE_KEY", "CMS_DEV_FIREBASE_WEB_APP_ID"])("refuses a deploy without %s", name => {
    expect(() => assertDevelopmentSettings({ ...settings, [name]: undefined }, settings)).toThrow(name);
  });

  it("stops the deploy before its first step", () => {
    const root = fileURLToPath(new URL("../../", import.meta.url));
    const run = spawnSync(process.execPath, ["scripts/deploy-cms.mjs", "development"], { cwd: root, encoding: "utf8",
      env: { PATH: process.env.PATH, CMS_DEPLOYMENT_VARIABLES_JSON: JSON.stringify({ ...settings, VITE_FIREBASE_API_KEY: "other", CMS_DEV_STUDIO_BUCKET: "njpbs" }) } });
    expect(run.status).not.toBe(0);
    expect(run.stderr).toMatch(/CMS_DEV_STUDIO_BUCKET must[^]*VITE_FIREBASE_API_KEY must/);
    expect(run.stdout).not.toContain("START");
  });
});

describe("development Cloudflare writes", () => {
  const api = { name: "template-dev-cms-api", hostnames: ["dev-api.example.org"] };
  it("admits the committed dev CMS API config and refuses the production one", () => {
    expect(() => assertDevelopmentWorkerConfig(read("cms-api/wrangler.dev.jsonc"), api)).not.toThrow();
    expect(() => assertDevelopmentWorkerConfig(read("cms-api/wrangler.jsonc"), api)).toThrow(/production resource/);
    expect(() => assertDevelopmentWorkerConfig(read("cms-api/wrangler.jsonc"), { name: "njpbs-cms-api", hostnames: ["api.example.org"] }))
      .toThrow(/production resource/);
  });

  it.each([
    ["a production route", config => ({ ...config, routes: [{ pattern: "cms-api.njpbs.org", custom_domain: true }] })],
    ["a production service binding", config => ({ ...config, services: [{ binding: "PREVIEW_RENDERER", service: "njpbs-cms-preview-renderer" }] })],
    ["a production bucket", config => ({ ...config, r2_buckets: [{ binding: "MEDIA", bucket_name: "njpbs" }] })],
    ["the production project", config => ({ ...config, vars: { ...config.vars, FIREBASE_PROJECT_ID: "njpbs-site" } })],
    ["a workers.dev route", config => ({ ...config, workers_dev: true })],
  ])("refuses a dev CMS API config with %s", (_label, change) => {
    expect(() => assertDevelopmentWorkerConfig(change(read("cms-api/wrangler.dev.jsonc")), api)).toThrow(/production resource/);
  });

  const pages = { adminPages: "template-dev-admin", cmsApiWorker: "template-dev-cms-api" };
  it("admits the committed dev Admin Pages config and refuses the production one", () => {
    const production = JSON.parse(readFileSync(new URL("../../admin/wrangler.jsonc", import.meta.url), "utf8").replace(/^\s*\/\/.*$/gm, ""));
    expect(production.services[0].service).toBe("njpbs-cms-api");
    expect(() => assertDevelopmentPagesConfig(read("admin/wrangler.dev.jsonc"), pages)).not.toThrow();
    expect(() => assertDevelopmentPagesConfig(production, pages)).toThrow(/production resource/);
    expect(() => assertDevelopmentPagesConfig(production, { adminPages: "njpbs-admin", cmsApiWorker: "njpbs-cms-api" })).toThrow(/production resource/);
  });

  it.each([
    ["the production CMS API", config => ({ ...config, services: [{ ...config.services[0], service: "njpbs-cms-api" }] })],
    ["a second service", config => ({ ...config, services: [...config.services, { binding: "OTHER", service: "njpbs-production", entrypoint: "default" }] })],
    ["no service", config => ({ ...config, services: [] })],
    ["the production guide bucket", config => ({ ...config, r2_buckets: [{ binding: "GUIDE_VIDEOS", bucket_name: "njpbs-admin-guide" }] })],
    ["a production database", config => ({ ...config, d1_databases: [{ binding: "DB", database_id: "production" }] })],
    ["production settings", config => ({ ...config, env: { production: { services: [{ binding: "STAFF_ACCESS", service: "njpbs-cms-api" }] } } })],
    ["the production project", config => ({ ...config, name: "njpbs-admin" })],
  ])("refuses a dev Admin Pages config with %s", (_label, change) => {
    expect(() => assertDevelopmentPagesConfig(change(read("admin/wrangler.dev.jsonc")), pages)).toThrow(/production resource/);
  });

  it("purges only dev media hostnames for a development target", async () => {
    const variables = JSON.stringify({ CMS_MEDIA_CLOUDFLARE_ZONE_ID: "a".repeat(32), CMS_ANALYTICS_CF_ZONE_ID: "b".repeat(32),
      CMS_MEDIA_R2_BUCKET: "njpbs", LIVE_PRODUCTION_ENABLED: "true", CMS_STAFF_EMAIL_FROM: "staff@njpbs.org" });
    const env = { ...devEnv, CMS_DEV_MEDIA_BUCKET: "njpbs-dev-media", CMS_DEPLOYMENT_VARIABLES_JSON: variables,
      CLOUDFLARE_ACCOUNT_ID: "c".repeat(32), CMS_PREVIEW_RENDERER_SHA: "d".repeat(40), CMS_ADMIN_BUILD_REVISION: "e".repeat(40),
      CMS_BUG_REPORT_TELEGRAM_CHAT_ID: "1", CMS_BUG_REPORT_TELEGRAM_ADMIN_MAP: '{"1":"dev-placeholder"}', VITE_LIVE_PRODUCTION_ENABLED: "true" };
    const input = configurationInputs(env);
    // Repository variables hold production values; a dev run takes none of them silently.
    expect(input).toMatchObject({ CMS_DEPLOYMENT_ENVIRONMENT: "development", CMS_MEDIA_R2_BUCKET: "njpbs-dev-media",
      VITE_LIVE_PRODUCTION_ENABLED: "false", CMS_STAFF_EMAIL_FROM: "", CMS_STAFF_EMAIL_ADMIN_ORIGIN: "https://dev-admin.njpbs.org" });
    const discovery = Object.fromEntries(["CMS_MEDIA_PURGE_SWEEP_ENABLED", "CMS_MEDIA_PURGE_REAL_DELETES_ENABLED", "COST_LEDGER_GCP_PULL",
      "COST_LEDGER_CLOUDFLARE_PULL", "COST_LEDGER_AWS_PULL", "COST_LEDGER_GITHUB_PULL"].map(name => [name, "false"]).concat(["COST_LEDGER_GCP_PROJECT",
      "COST_LEDGER_GCP_BILLING_TABLE", "COST_LEDGER_CLOUDFLARE_ACCOUNT_ID", "COST_LEDGER_GITHUB_ACCOUNT", "COST_LEDGER_GITHUB_ACCOUNT_TYPE"].map(name => [name, ""])));
    const parameters = runtimeParameters({ ...input, CMS_STAFF_EMAIL_FROM: "dev@example.org", CMS_STAFF_EMAIL_REPLY_TO: "reply@example.org" }, discovery, cmsTarget(env));
    expect(parameters.CMS_MEDIA_PUBLIC_ORIGIN).toBe("https://dev-media.example.org");
    expect(() => configurationInputs({ ...env, CMS_DEV_MEDIA_BUCKET: "njpbs" })).toThrow("CMS_DEV_MEDIA_BUCKET");

    const require = createRequire(import.meta.url);
    const { createMediaCacheRetirement } = require("../../functions/lib/media-purge-cache.js");
    const requests = [];
    const fetchImpl = vi.fn(async (url, init) => {
      requests.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : null });
      return new Response(url.startsWith("https://api.cloudflare.com/") ? JSON.stringify({ success: true }) : null,
        { status: url.startsWith("https://api.cloudflare.com/") ? 200 : 404 });
    });
    const retirement = createMediaCacheRetirement({ origin: parameters.CMS_MEDIA_PUBLIC_ORIGIN, zoneId: "a".repeat(32),
      token: "fixture-purge-token", fetchImpl });
    await retirement.retire([{ store: "public", key: "uploads/2026/11/example.jpg" }], Date.now() + 60_000);
    const named = requests.flatMap(({ url, body }) => [url, ...JSON.stringify(body ?? {}).match(/https?:\/\/[^"\\]+|[a-z0-9.-]+\.njpbs\.org[^"\\]*/g) ?? []])
      .filter(value => !value.startsWith("https://api.cloudflare.com/"));
    expect(named.length).toBeGreaterThan(0);
    for (const value of named) expect(new URL(value.startsWith("http") ? value : `https://${value}`).hostname).toBe("dev-media.example.org");
  });
});

describe("development Functions inputs", () => {
  it("takes each variable-backed input from the development source its row names", () => {
    const table = read("config/functions-configuration.json");
    const rows = Object.entries(table.inputs).filter(([, row]) => row.variable);
    const variables = {};
    for (const [key, row] of rows) {
      variables[row.variable] = `production-${key}`;
      if (row.development.startsWith("CMS_DEV_")) variables[row.development] = `dev-${key}`;
    }
    const fixture = JSON.stringify({ editor: "/content/post/dev-fixture/edit" });
    variables.CMS_PREVIEW_SMOKE_TARGET = fixture;
    const input = configurationInputs({
      ...devEnv,
      CMS_DEV_MEDIA_BUCKET: "njpbs-dev-media",
      CMS_DEPLOYMENT_VARIABLES_JSON: JSON.stringify(variables),
    });
    expect(input.CMS_PREVIEW_SMOKE_TARGET).toBe(fixture);
    for (const [key, row] of rows) {
      if (row.development === "target") {
        // developmentInputs computes it: neither the table default nor the production variable.
        expect([key, input[key]]).not.toEqual([key, row.default]);
        expect([key, input[key]]).not.toEqual([key, `production-${key}`]);
      } else {
        const expected = row.development === "production" ? `production-${key}` : row.development === "off" ? row.default : `dev-${key}`;
        expect([key, input[key]]).toEqual([key, expected]);
      }
    }
    expect(rows.filter(([, row]) => row.development.startsWith("CMS_DEV_")).map(([key]) => key)).toEqual(expect.arrayContaining([
      "PLUGIN_INTAKE_REPOSITORY", "PLUGIN_INTAKE_REPOSITORY_ID", "PLUGIN_REVIEW_UID", "CMS_BUG_REPORT_GITHUB_REPOSITORY", "CMS_STAFF_EMAIL_FROM"]));

    // A new variable-backed input cannot fall to its default in dev unnoticed.
    const row = { ...table.inputs.CMS_STAFF_EMAIL_FROM };
    delete row.development;
    expect(() => validateConfigurationTable({ ...table, inputs: { ...table.inputs, CMS_STAFF_EMAIL_FROM: row } }))
      .toThrow("Invalid development source in Functions table: CMS_STAFF_EMAIL_FROM");
    expect(() => validateConfigurationTable({ ...table, inputs: { ...table.inputs, CMS_STAFF_EMAIL_FROM: { ...row, development: "CMS_STAFF_EMAIL_FROM" } } }))
      .toThrow("Invalid development source");
  });
});
