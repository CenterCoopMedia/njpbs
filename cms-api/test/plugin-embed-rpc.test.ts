import { createExecutionContext, env as workerEnv } from "cloudflare:test";
import { afterEach, expect, it, vi } from "vitest";
import { PublicContentEntrypoint, type CmsApiEnv } from "../src/index";
import { downloadableProjection } from "../../tests/fixtures/dataset-download";

const origin = "https://us-central1-njpbs-site-dev.cloudfunctions.net";
const environment = (): CmsApiEnv => ({
  ...workerEnv,
  PREVIEW_RENDERER: undefined,
  CMS_EDGE_ORIGIN_SECRET: "fixture-edge",
  CMS_DEPLOYMENT_ENVIRONMENT: "development",
  FIREBASE_PROJECT_ID: "njpbs-site-dev",
  FUNCTIONS_ORIGIN: origin,
  ADMIN_ORIGIN: "https://dev-admin.example.org",
});
const entry = () => new PublicContentEntrypoint(createExecutionContext(), environment());
const request = { plugin: "data-hub", embed: "electricity-price", datasetId: "synthetic-rate", file: null };
afterEach(() => vi.unstubAllGlobals());

it("relays one embed read and returns only a reply that fits the request", async () => {
  let reply: unknown = null;
  vi.stubGlobal("fetch", async (url: string, options: RequestInit) => {
    expect(url).toBe(origin + "/cmsPluginFile");
    expect(options.redirect).toBe("manual");
    expect(new Headers(options.headers).get("x-njpbs-cms-edge")).toBe("fixture-edge");
    expect(JSON.parse(String(options.body))).toMatchObject({
      mode: "plugin-embed-v1",
      request: { plugin: "data-hub" },
    });
    return Response.json(reply);
  });
  const page = () => entry().getPluginEmbed(request, "development");
  const file = () => entry().getPluginEmbed({ ...request, file: "number.css" }, "development");
  for (const value of [
    { kind: "page", html: "<p>4.2</p>" },
    { kind: "figure", projection: downloadableProjection() },
    { kind: "missing" },
    { kind: "gone" },
  ]) {
    reply = value;
    expect(await page()).toEqual(value);
  }
  reply = { kind: "file", base64: "eA==" };
  expect(await file()).toEqual(reply);
  await expect(page()).rejects.toThrow("Invalid plugin embed reply");
  reply = { kind: "page", html: "<p>4.2</p>" };
  await expect(file()).rejects.toThrow("Invalid plugin embed reply");
  for (const value of [
    null,
    { kind: "page", html: "" },
    { kind: "figure", projection: { ...downloadableProjection(), datasetId: "other" } },
    { kind: "figure", projection: { ...downloadableProjection(), evidence: "private" } },
  ]) {
    reply = value;
    await expect(page()).rejects.toThrow("Invalid plugin embed reply");
  }
  vi.stubGlobal("fetch", async () => new Response(null, { status: 503 }));
  await expect(page()).rejects.toThrow("unavailable");
});

it("refuses a malformed request and another environment before a network read", async () => {
  vi.stubGlobal("fetch", () => {
    throw new Error("Unexpected network request");
  });
  await expect(entry().getPluginEmbed({ ...request, file: "../a.css" }, "development")).rejects.toThrow("refused");
  await expect(entry().getPluginEmbed(request, "production")).rejects.toThrow("refused");
});
