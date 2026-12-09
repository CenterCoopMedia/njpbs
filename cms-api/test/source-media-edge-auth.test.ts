import { describe, expect, it } from "vitest";
import { createCmsApiHandler, type CmsApiEnv } from "../src/index";
import type { CmsRateLimiter } from "../src/rate-limiter";

const environment: CmsApiEnv = {
  ALLOW_LOCAL_ORIGINS: "false",
  CMS_EDGE_ORIGIN_SECRET: "local-edge-test",
  FIREBASE_PROJECT_ID: "demo-njpbs" as CmsApiEnv["FIREBASE_PROJECT_ID"],
  FUNCTIONS_ORIGIN: "https://functions.example.test" as CmsApiEnv["FUNCTIONS_ORIGIN"],
  RATE_LIMITERS: {
    getByName: () => ({ consume: async () => ({ allowed: true, remaining: 1, retryAfterSeconds: 5 }) }),
  } as unknown as DurableObjectNamespace<CmsRateLimiter>,
};

describe("source media edge authentication", () => {
  it.each([
    ["no credentials", {}],
    ["an opaque non-Firebase bearer token", { authorization: `Bearer pds_${"A".repeat(43)}` }],
  ])("refuses %s before reaching the Function", async (_label, headers: Record<string, string>) => {
    let forwarded = false;
    const handler = createCmsApiHandler({
      fetchOrigin: async () => {
        forwarded = true;
        return new Response("{}");
      },
    });
    const response = await handler.fetch(
      new Request("https://api.example.test/cmsListSourceMedia", {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: "{}",
      }),
      environment,
    );
    expect(response.status).toBe(401);
    expect(forwarded).toBe(false);
  });
});
