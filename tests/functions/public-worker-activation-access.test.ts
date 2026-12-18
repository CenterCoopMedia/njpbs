// Functions test group: unit
import { describe, expect, it, vi } from "vitest";
import { PublicWorkerActivationOperatorError } from "../../site/scripts/activate-public-worker-candidate";
import { publicationTarget } from "../../functions/lib/publication-target";
import { checkPublicWorkerActivationAccess } from "../../site/scripts/check-public-worker-activation-access";

const ACCOUNT = "https://api.cloudflare.com/client/v4/accounts/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const WORKER_NAME = "njpbs-production";
const WORKER_TAG = "d".repeat(32);
const TOKEN = "t".repeat(40);

// Provider replies as the production account returned them on October 13, 2026.
const replies: Record<string, unknown> = {
  [`${ACCOUNT}/workers/scripts`]: { success: true, result: [{ id: WORKER_NAME, tag: WORKER_TAG }] },
  [`${ACCOUNT}/builds/workers/${WORKER_TAG}/triggers`]: { success: true, result: [{
    trigger_uuid: "11111111-1111-4111-8111-111111111111", external_script_id: WORKER_TAG,
    deploy_command: "npx wrangler versions upload --config workers/wrangler.jsonc", root_directory: "/", branch_includes: ["production"], branch_excludes: [],
  }] },
  [`${ACCOUNT}/workers/scripts/${WORKER_NAME}/subdomain`]: { success: true, result: { enabled: false, previews_enabled: false } },
  [`${ACCOUNT}/workers/scripts/${WORKER_NAME}/deployments`]: { success: true, result: { deployments: [{
    id: "33333333-3333-4333-8333-333333333333", versions: [{ version_id: "22222222-2222-4222-8222-222222222222", percentage: 100 }],
  }] } },
};

function provider(overrides: Record<string, unknown | Error> = {}) {
  return vi.fn(async (request: { url: string; method: string; token: string }) => {
    const reply = request.url in overrides ? overrides[request.url] : replies[request.url];
    if (reply instanceof Error) throw reply;
    if (reply === undefined) throw new Error(`unexpected request ${request.url}`);
    return reply;
  });
}

describe("activation access check", () => {
  it("passes all four reads and sends reads only", async () => {
    const requestJson = provider();
    const checks = await checkPublicWorkerActivationAccess({ cloudflareApiToken: TOKEN, requestJson });
    expect(checks).toEqual([
      { read: "worker-identity", ok: true },
      { read: "build-trigger", ok: true },
      { read: "worker-subdomain", ok: true },
      { read: "active-deployment", ok: true },
    ]);
    expect(requestJson.mock.calls.map(([request]) => request.method)).toEqual(["GET", "GET", "GET", "GET"]);
    expect(requestJson.mock.calls.every(([request]) => request.token === TOKEN && !("body" in request))).toBe(true);
  });

  it("names the build trigger read when the token cannot make it and still reports the other reads", async () => {
    const requestJson = provider({
      [`${ACCOUNT}/builds/workers/${WORKER_TAG}/triggers`]: new PublicWorkerActivationOperatorError("The Cloudflare API returned HTTP 403"),
    });
    const checks = await checkPublicWorkerActivationAccess({ cloudflareApiToken: TOKEN, requestJson });
    expect(checks).toEqual([
      { read: "worker-identity", ok: true },
      { read: "build-trigger", ok: false, reason: "The Cloudflare API returned HTTP 403" },
      { read: "worker-subdomain", ok: true },
      { read: "active-deployment", ok: true },
    ]);
    expect(JSON.stringify(checks)).not.toContain(TOKEN);
  });

  it("refuses a trigger that can deploy, an enabled subdomain and an unreadable deployment", async () => {
    const requestJson = provider({
      [`${ACCOUNT}/builds/workers/${WORKER_TAG}/triggers`]: { success: true, result: [{
        trigger_uuid: "11111111-1111-4111-8111-111111111111", external_script_id: WORKER_TAG,
        deploy_command: "npx wrangler deploy", root_directory: "/", branch_includes: ["production"], branch_excludes: [],
      }] },
      [`${ACCOUNT}/workers/scripts/${WORKER_NAME}/subdomain`]: { success: true, result: { enabled: true, previews_enabled: false } },
      [`${ACCOUNT}/workers/scripts/${WORKER_NAME}/deployments`]: { success: true, result: { deployments: [] } },
    });
    const checks = await checkPublicWorkerActivationAccess({ cloudflareApiToken: TOKEN, requestJson });
    expect(checks.map(entry => [entry.read, entry.ok])).toEqual([
      ["worker-identity", true], ["build-trigger", false], ["worker-subdomain", false], ["active-deployment", false],
    ]);
    expect(checks[1].reason).toBe("The Cloudflare production trigger is not upload-only");
    expect(checks[2].reason).toBe("The production Worker subdomain is not disabled");
  });

  it("does not ask for the trigger when the Worker identity is not read, and hides unknown error text", async () => {
    const requestJson = provider({ [`${ACCOUNT}/workers/scripts`]: new Error(`socket failed for Bearer ${TOKEN}`) });
    const checks = await checkPublicWorkerActivationAccess({ cloudflareApiToken: TOKEN, requestJson });
    expect(checks.slice(0, 2)).toEqual([
      { read: "worker-identity", ok: false, reason: "The read did not complete" },
      { read: "build-trigger", ok: false, reason: "The Worker identity was not read" },
    ]);
    expect(requestJson.mock.calls.map(([request]) => request.url)).not.toContain(`${ACCOUNT}/builds/workers/${WORKER_TAG}/triggers`);
    expect(JSON.stringify(checks)).not.toContain(TOKEN);
  });

  describe("development target", () => {
    const API = "https://api.cloudflare.com/client/v4";
    const DEV_WORKER = "template-dev-public";
    const ZONE = "c".repeat(32);
    const development = publicationTarget("development");
    // The dev Worker has no Workers Builds trigger and no public route, domain or URL.
    const devReplies: Record<string, unknown> = {
      [`${ACCOUNT}/workers/scripts`]: { success: true, result: [{ id: WORKER_NAME, tag: "e".repeat(32) }, { id: DEV_WORKER, tag: WORKER_TAG }] },
      [`${ACCOUNT}/builds/workers/${WORKER_TAG}/triggers`]: { success: true, result: [] },
      [`${API}/zones?name=njpbs.org&account.id=${"a".repeat(32)}`]: { success: true, result: [{ id: ZONE, name: "njpbs.org", account: { id: "a".repeat(32) } }] },
      [`${API}/zones/${ZONE}/workers/routes`]: { success: true, result: [{ pattern: "njpbs.org/*", script: WORKER_NAME }] },
      [`${ACCOUNT}/workers/scripts/${DEV_WORKER}/subdomain`]: { success: true, result: { enabled: false, previews_enabled: false } },
      [`${ACCOUNT}/workers/domains?service=${DEV_WORKER}`]: { success: true, result: [] },
      [`${ACCOUNT}/workers/scripts/${DEV_WORKER}/deployments`]: { success: true, result: { deployments: [{
        id: "44444444-4444-4444-8444-444444444444", versions: [{ version_id: "55555555-5555-4555-8555-555555555555", percentage: 100 }],
      }] } },
    };
    const devProvider = (overrides: Record<string, unknown> = {}) => vi.fn(async (request: { url: string; method: string; token: string }) => {
      const reply = request.url in overrides ? overrides[request.url] : devReplies[request.url];
      if (reply === undefined) throw new Error(`unexpected request ${request.url}`);
      return reply;
    });

    it("reads the dev Worker with the dev trigger and privacy rules, and never the production Worker", async () => {
      const requestJson = devProvider();
      const checks = await checkPublicWorkerActivationAccess({ cloudflareApiToken: TOKEN, target: development, requestJson });
      expect(checks).toEqual([
        { read: "worker-identity", ok: true },
        { read: "build-trigger", ok: true },
        { read: "worker-subdomain", ok: true },
        { read: "active-deployment", ok: true },
      ]);
      const urls = requestJson.mock.calls.map(([request]) => request.url);
      expect(urls.some(url => url.includes(`/workers/scripts/${WORKER_NAME}/`))).toBe(false);
      expect(requestJson.mock.calls.every(([request]) => request.method === "GET" && request.token === TOKEN)).toBe(true);
    });

    it("refuses the production Worker's tag, a dev build trigger and a public dev route", async () => {
      const requestJson = devProvider({
        [`${ACCOUNT}/workers/scripts`]: { success: true, result: [{ id: WORKER_NAME, tag: WORKER_TAG }] },
      });
      const identity = await checkPublicWorkerActivationAccess({ cloudflareApiToken: TOKEN, target: development, requestJson });
      expect(identity[0]).toEqual({ read: "worker-identity", ok: false, reason: "The Cloudflare Worker identity is invalid" });
      const exposed = await checkPublicWorkerActivationAccess({ cloudflareApiToken: TOKEN, target: development, requestJson: devProvider({
        [`${ACCOUNT}/builds/workers/${WORKER_TAG}/triggers`]: { success: true, result: [{ trigger_uuid: "11111111-1111-4111-8111-111111111111" }] },
        [`${API}/zones/${ZONE}/workers/routes`]: { success: true, result: [{ pattern: "dev.example.org/*", script: DEV_WORKER }] },
      }) });
      expect(exposed.map(entry => [entry.read, entry.ok])).toEqual([
        ["worker-identity", true], ["build-trigger", false], ["worker-subdomain", false], ["active-deployment", true],
      ]);
      expect(exposed[1].reason).toBe("The Cloudflare development Worker has a build trigger");
    });
  });
});
