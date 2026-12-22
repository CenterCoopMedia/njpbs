import { build } from "esbuild";
import { Miniflare, Response as WorkerResponse } from "miniflare";
import { resolve } from "node:path";
import { expect, it } from "vitest";

// The cms-api test pool replaces fetch with a wrapper that accepts any receiver. This runs the Worker
// with the platform's own fetch, which throws "Illegal invocation" as another object's method.
it("serves a plugin screen through the CMS API Worker with the platform's own fetch", async () => {
  const bundle = await build({
    stdin: {
      resolveDir: resolve("."),
      contents: `
        import worker from './cms-api/src/index.ts';
        const env = {
          ADMIN_ORIGIN: 'https://admin.example.org',
          ALLOW_LOCAL_ORIGINS: 'false',
          CMS_EDGE_ORIGIN_SECRET: 'synthetic-edge',
          FIREBASE_PROJECT_ID: 'example',
          FUNCTIONS_ORIGIN: 'https://functions.example.org',
          RATE_LIMITERS: { getByName: () => ({ consume: async () => ({ allowed: true }) }) },
        };
        export default { fetch: (request, _env, context) => worker.fetch(request, env, context) };
      `,
    },
    bundle: true,
    write: false,
    format: "esm",
    external: ["cloudflare:*", "node:*"],
  });
  const calls: string[] = [];
  const runtime = new Miniflare({
    workers: [
      {
        config: {
          name: "cms-api",
          type: "worker",
          compatibilityDate: "2026-08-13",
          compatibilityFlags: ["nodejs_compat"],
          manifest: {
            mainModule: "index.js",
            modules: { "index.js": { type: "esm", contents: bundle.outputFiles[0].text } },
          },
        },
        dev: {
          outboundService: {
            type: "fetcher",
            handler: async (request) => {
              calls.push(request.url);
              return new WorkerResponse("<p>Plugin screen</p>");
            },
          },
        },
      },
    ],
  });
  try {
    const response = await runtime.dispatchFetch(
      `https://api.example.org/plugin-files/data-hub/${"a".repeat(64)}/screens/editor.html?nonce=${"n".repeat(32)}`,
    );
    expect([response.status, await response.text()]).toEqual([
      200,
      expect.stringContaining("<p>Plugin screen</p>"),
    ]);
    expect(calls).toEqual(["https://functions.example.org/cmsPluginFile"]);
  } finally {
    await runtime.dispose();
  }
});
