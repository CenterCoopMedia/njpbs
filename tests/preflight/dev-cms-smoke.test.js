import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  DEPLOYED_FUNCTION_NAMES, DEVELOPMENT_SMOKE_FUNCTION_NAMES, runCmsFunctionSmoke, runTargetDevCmsFunctionSmoke,
} from "../../scripts/smoke-cms-functions.mjs";

beforeAll(() => vi.stubEnv("CMS_DEV_ACCESS_ORIGIN", "https://fixture.cloudflareaccess.com"));
afterAll(() => vi.unstubAllEnvs());

const DEV_TARGET = Object.freeze({ environment: "development", apiOrigin: "https://dev-api.example.org",
  functionsOrigin: "https://us-central1-njpbs-site-dev.cloudfunctions.net", adminOrigin: "https://dev-admin.example.org" });

async function devResponse(url, init = {}) {
  const { origin, pathname } = new URL(url);
  if (origin === "https://dev-admin.example.org") return new Response(null, { status: 302, headers: {
    location: "https://fixture.cloudflareaccess.com/cdn-cgi/access/login/dev-admin.example.org",
  } });
  if (origin === "https://us-central1-njpbs-site-dev.cloudfunctions.net") {
    return new Response(null, { status: pathname === "/donationHealth" ? 405 : 403 });
  }
  expect(origin).toBe("https://dev-api.example.org");
  if (pathname === "/health") return new Response(null, { status: 200 });
  if (init.method === "OPTIONS") return new Response(null, { status: 204, headers: {
    "access-control-allow-origin": "https://dev-admin.example.org", "access-control-allow-methods": "POST",
    "access-control-allow-headers": "authorization,content-type,x-firebase-appcheck",
  } });
  return new Response(null, { status: init.method === "GET" ? 405 : 401 });
}

describe("isolated development smoke target", () => {
  it("probes only endpoints that the dev API serves", () => {
    const withheld = readFileSync(new URL("../../cms-api/src/dev-endpoints.ts", import.meta.url), "utf8")
      .match(/DEV_WITHHELD_ENDPOINTS[\s\S]*?\]\);/)[0].match(/"[A-Za-z0-9]+"/g).map(name => JSON.parse(name));
    expect(withheld.length).toBeGreaterThan(0);
    for (const name of DEVELOPMENT_SMOKE_FUNCTION_NAMES) {
      expect(DEPLOYED_FUNCTION_NAMES, name).toContain(name);
      expect(withheld, name).not.toContain(name);
    }
  });
  it("checks the real dev surface through dev origins", async () => {
    const names = DEVELOPMENT_SMOKE_FUNCTION_NAMES;
    const calls = [];
    const request = async (url, init = {}) => {
      calls.push([url, init]);
      return devResponse(url, init);
    };
    const result = await runTargetDevCmsFunctionSmoke({ baseUrl: DEV_TARGET.apiOrigin, target: DEV_TARGET, request });
    expect(result.checked).toBe(calls.length);
    const endpoints = new Set(calls.map(([url]) => new URL(url).pathname.slice(1)));
    for (const name of names.filter(name => !name.startsWith("on"))) expect(endpoints.has(name), name).toBe(true);
    for (const [url, init] of calls) {
      expect(url).not.toMatch(/https:\/\/(?:cms-api|admin)\.njpbs\.org|njpbs-site\.cloudfunctions/);
      expect(init.redirect).toBe("manual");
      expect(new Headers(init.headers).has("authorization")).toBe(false);
    }
    const publish = calls.filter(([url]) => url.endsWith("/cmsPublishSettings"));
    expect(publish).toHaveLength(2);
    expect(publish.map(([url]) => new URL(url).origin)).toEqual([
      "https://dev-api.example.org", "https://us-central1-njpbs-site-dev.cloudfunctions.net",
    ]);
  });

  it.each([
    { baseUrl: "https://dev-api.example.org" },
    { functionsOrigin: "https://us-central1-njpbs-site-dev.cloudfunctions.net" },
    { adminOrigin: "https://dev-admin.example.org" },
  ])("keeps the production entry closed to a dev target: %j", async patch => {
    const request = vi.fn();
    await expect(runCmsFunctionSmoke({ ...patch, request })).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });
  it("runs the production entry on the development tuple with the development smoke names", async () => {
    const calls = [];
    const request = async (url, init = {}) => {
      calls.push(url);
      // The caller's Access service token admits the dev Admin shell.
      return new URL(url).origin === "https://dev-admin.example.org" ? new Response(null, { status: 200 }) : devResponse(url, init);
    };
    const result = await runCmsFunctionSmoke({ environment: "development", request });
    expect(result.checked).toBe(calls.length);
    expect(calls.at(-1)).toBe("https://dev-admin.example.org");
    for (const url of calls) expect(url).not.toMatch(/https:\/\/(?:cms-api|admin)\.njpbs\.org|njpbs-site\.cloudfunctions/);
    const endpoints = new Set(calls.map(url => new URL(url).pathname.slice(1)));
    for (const name of DEVELOPMENT_SMOKE_FUNCTION_NAMES.filter(name => !name.startsWith("on"))) expect(endpoints.has(name), name).toBe(true);
  });
  it("fails the development entry when the dev Admin is not admitted", async () => {
    await expect(runCmsFunctionSmoke({ environment: "development", request: devResponse })).rejects.toThrow("Admin authentication shell");
  });
  it.each([
    { baseUrl: "https://api.example.org" },
    { functionsOrigin: "https://us-central1-njpbs-site.cloudfunctions.net" },
    { adminOrigin: "https://admin.njpbs.org" },
  ])("keeps the development entry closed to a production tuple: %j", async patch => {
    const request = vi.fn();
    await expect(runCmsFunctionSmoke({ environment: "development", ...patch, request })).rejects.toThrow("exact development target tuple");
    expect(request).not.toHaveBeenCalled();
  });
  it("fails the dev smoke when a deployed settings boundary stops refusing anonymous writes", async () => {
    const request = async url => new Response(null, {
      status: url.endsWith("/health") ? 200 : url.endsWith("/donationHealth") ? 405 : 404,
    });
    await expect(runTargetDevCmsFunctionSmoke({ baseUrl: DEV_TARGET.apiOrigin, target: DEV_TARGET, request }))
      .rejects.toThrow("expected 401");
  });
});
