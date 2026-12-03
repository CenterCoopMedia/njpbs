import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { secretNames, syncFunctionsSecrets } from "../../scripts/sync-functions-secrets.mjs";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const account = project => JSON.stringify({ type: "service_account", project_id: project, client_email: "deploy@example.iam.gserviceaccount.com",
  token_uri: "https://oauth2.example.test/token", private_key: privateKey.export({ type: "pkcs8", format: "pem" }) });

// Secret Manager with one stored value per secret; every request is recorded.
// lag: the latest alias still names the version before the newest (Secret Manager allows that).
function secretManager(stored, { lag = false } = {}) {
  const requests = [];
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const http = async (url, init = {}) => {
    requests.push({ url, method: init.method ?? "GET" });
    if (url === "https://oauth2.example.test/token") return reply(200, { access_token: "token" });
    const [, project, name, rest] = /projects\/([^/]+)\/secrets\/([A-Z0-9_]+)(.*)$/.exec(url);
    const versions = stored[name];
    const latest = versions ? Math.max(1, versions.length - (lag ? 1 : 0)) : 0;
    if (rest === "/versions/latest") return versions?.length ? reply(200, { state: "ENABLED", name: `projects/${project}/secrets/${name}/versions/${latest}` }) : reply(404, {});
    const access = /^\/versions\/([0-9]+):access$/.exec(rest);
    if (access) return reply(200, { payload: { data: Buffer.from(versions[Number(access[1]) - 1]).toString("base64") } });
    if (rest === ":addVersion") {
      if (!versions) return reply(404, {});
      versions.push(Buffer.from(JSON.parse(init.body).payload.data, "base64").toString("utf8"));
      return reply(200, { state: "ENABLED", name: `projects/${project}/secrets/${name}/versions/${versions.length}` });
    }
    return reply(500, {});
  };
  return { http, requests };
}

const env = (target, mode, values, extra = {}) => ({ CMS_TARGET: target, SECRET_SYNC_MODE: mode,
  FIREBASE_SERVICE_ACCOUNT: account(target === "development" ? "njpbs-site-dev" : "njpbs-site"), ...values, ...extra });

describe("Functions secret sync (#1097)", () => {
  it("checks the dev-only Access token on development only", () => {
    expect(secretNames("development")).toEqual(expect.arrayContaining(["CMS_DEV_ACCESS_CLIENT_ID", "CMS_DEV_ACCESS_CLIENT_SECRET"]));
    expect(secretNames("production")).not.toContain("CMS_DEV_ACCESS_CLIENT_ID");
  });

  it("reports a rotated GitHub secret without writing or printing a value", async () => {
    const manager = secretManager({ CMS_DEV_ACCESS_CLIENT_SECRET: ["old-secret-value"], CMS_EDGE_ORIGIN_SECRET: ["same-edge-value-0123456789abcdef0123456789abcdef"] });
    const lines = [];
    const states = await syncFunctionsSecrets({ http: manager.http, log: line => lines.push(line),
      env: env("development", "report", { CMS_DEV_ACCESS_CLIENT_SECRET: "new-secret-value", CMS_EDGE_ORIGIN_SECRET: "same-edge-value-0123456789abcdef0123456789abcdef" }) });
    expect(states).toMatchObject({ CMS_DEV_ACCESS_CLIENT_SECRET: "differs", CMS_EDGE_ORIGIN_SECRET: "matches", CMS_DEV_ACCESS_CLIENT_ID: "no GitHub value" });
    expect(manager.requests.some(request => request.method === "POST" && request.url.endsWith(":addVersion"))).toBe(false);
    expect(lines.join("\n")).not.toMatch(/secret-value|edge-value/);
  });

  it("adds a development version for a secret that differs and reads it back", async () => {
    const stored = { CMS_DEV_ACCESS_CLIENT_SECRET: ["old-secret-value"] };
    const manager = secretManager(stored);
    const states = await syncFunctionsSecrets({ http: manager.http, log: () => {},
      env: env("development", "repair", { CMS_DEV_ACCESS_CLIENT_SECRET: "new-secret-value" }) });
    expect(states.CMS_DEV_ACCESS_CLIENT_SECRET).toBe("repaired");
    expect(stored.CMS_DEV_ACCESS_CLIENT_SECRET).toEqual(["old-secret-value", "new-secret-value"]);
  });

  it("reads a new version back by its number while the latest alias still names the one before", async () => {
    const stored = { CMS_DEV_ACCESS_CLIENT_SECRET: ["old-secret-value"] };
    const manager = secretManager(stored, { lag: true });
    const states = await syncFunctionsSecrets({ http: manager.http, log: () => {},
      env: env("development", "repair", { CMS_DEV_ACCESS_CLIENT_SECRET: "new-secret-value" }) });
    expect(states.CMS_DEV_ACCESS_CLIENT_SECRET).toBe("repaired");
    expect(stored.CMS_DEV_ACCESS_CLIENT_SECRET).toEqual(["old-secret-value", "new-secret-value"]);
  });

  it("repairs production only inside a release", async () => {
    const manager = secretManager({ CMS_EDGE_ORIGIN_SECRET: ["old-edge-value-0123456789abcdef0123456789abcdef"] });
    await expect(syncFunctionsSecrets({ http: manager.http, log: () => {},
      env: env("production", "repair", { CMS_EDGE_ORIGIN_SECRET: "new-edge-value-0123456789abcdef0123456789abcdef" }) })).rejects.toThrow(/inside a release/);
    expect(manager.requests).toEqual([]);
    const states = await syncFunctionsSecrets({ http: manager.http, log: () => {},
      env: env("production", "repair", { CMS_EDGE_ORIGIN_SECRET: "new-edge-value-0123456789abcdef0123456789abcdef" }, { RELEASE_DISPATCH_ID: "release-1234" }) });
    expect(states.CMS_EDGE_ORIGIN_SECRET).toBe("repaired");
  });

  it("prints each repair before a later request fails", async () => {
    const manager = secretManager({ CMS_EDGE_ORIGIN_SECRET: ["old-edge-value-0123456789abcdef0123456789abcdef"], CMS_STAFF_EMAIL_API_TOKEN: ["staff-value-0123456789abcdef0123456789abcdef"] });
    const http = (url, init) => url.includes("CMS_STAFF_EMAIL_API_TOKEN") ? new Response("{}", { status: 503 }) : manager.http(url, init);
    const lines = [];
    await expect(syncFunctionsSecrets({ http, log: line => lines.push(line),
      env: env("development", "repair", { CMS_EDGE_ORIGIN_SECRET: "new-edge-value-0123456789abcdef0123456789abcdef", CMS_STAFF_EMAIL_API_TOKEN: "staff-value-0123456789abcdef0123456789abcdef" }) })).rejects.toThrow(/503/);
    expect(lines).toContain("CMS_EDGE_ORIGIN_SECRET: repaired");
  });

  it("refuses a malformed GitHub value before any request", async () => {
    const manager = secretManager({ CMS_EDGE_ORIGIN_SECRET: ["old-edge-value-0123456789abcdef0123456789abcdef"] });
    for (const values of [{ CMS_EDGE_ORIGIN_SECRET: "x" }, { CMS_DEV_ACCESS_CLIENT_ID: "not-an-access-id" }]) {
      await expect(syncFunctionsSecrets({ http: manager.http, log: () => {}, env: env("development", "repair", values) }))
        .rejects.toThrow(/Invalid provisioning value: CMS_/);
    }
    expect(manager.requests).toEqual([]);
  });

  it("refuses a service account of the other project", async () => {
    const manager = secretManager({});
    await expect(syncFunctionsSecrets({ http: manager.http, log: () => {},
      env: { ...env("development", "report", {}), FIREBASE_SERVICE_ACCOUNT: account("njpbs-site") } })).rejects.toThrow(/another project/);
  });
});
