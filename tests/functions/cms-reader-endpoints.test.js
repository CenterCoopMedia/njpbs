import { afterEach, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
function response() {
  return { statusCode: 0, headersSent: false, headers: {}, body: null,
    set(key, value) { this.headers[key.toLowerCase()] = value; return this; },
    status(value) { this.statusCode = value; return this; },
    json(value) { this.body = value; this.headersSent = true; return this; } };
}
function request(headers = {}, body = {}) {
  return { method: "POST", is: value => value === "application/json", headers: {
    "x-njpbs-cms-edge": "fixture-edge", ...headers,
  }, body };
}
afterEach(() => vi.unstubAllEnvs());
it.each(["cmsReaderV1", "cmsReaderV2"])("deployed %s stays disabled and preserves direct-origin refusal", async name => {
  vi.stubEnv("CMS_READER_BRIDGE_ENABLED", "false");
  vi.stubEnv("CMS_EDGE_ORIGIN_SECRET", "fixture-edge");
  const endpoint = require("../../functions/index.js")[name];
  const disabled = response(); await endpoint(request(), disabled);
  expect(disabled.statusCode).toBe(503);
  const direct = response(); await endpoint(request({ "x-njpbs-cms-edge": "" }), direct);
  expect(direct.statusCode).toBe(403);
});
