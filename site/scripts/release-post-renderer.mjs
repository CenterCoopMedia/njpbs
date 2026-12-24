import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../../", import.meta.url));

// The upload uses the Wrangler of the repository root. Its runtime renders here too.
const uploadRuntime = () =>
  createRequire(createRequire(path.join(root, "package.json")).resolve("wrangler/package.json"))("miniflare").Miniflare;

/**
 * Starts the compiled Post renderer of a release in the local Workers runtime, before the
 * release has traffic. `render` gives null for a page that can be served, or the error.
 */
export async function startReleasePostRenderer({
  rendererDirectory,
  commitSha,
  environment,
  Miniflare = uploadRuntime(),
}) {
  const seal = JSON.parse(await readFile(path.join(rendererDirectory, "renderer-release.json"), "utf8"));
  if (seal.rendererSha !== commitSha) throw new Error("The retained renderer belongs to another release");
  const entry = path.join(rendererDirectory, "server/entry.mjs");
  const bundle = await build({
    entryPoints: [path.join(root, "workers/src/release-post-check-entry.ts")],
    absWorkingDir: root,
    bundle: true,
    write: false,
    platform: "browser",
    format: "esm",
    // The retained renderer is outside this checkout, but its packages are the ones of this checkout.
    nodePaths: [path.join(root, "site/node_modules")],
    conditions: ["workerd", "worker", "browser"],
    // The same constant as the uploaded development Worker: without it a Post refuses the development media host.
    ...(environment === "development"
      ? { define: { __CMS_BROWSER_DEPLOYMENT_ENVIRONMENT__: JSON.stringify(environment) } }
      : {}),
    plugins: [
      {
        name: "retained-renderer",
        setup(plugin) {
          plugin.onResolve({ filter: /\.public-post-renderer\/server\/entry\.mjs$/ }, () => ({ path: entry }));
        },
      },
    ],
  });
  const runtime = new Miniflare({
    // Without this, Miniflare asks Cloudflare for example request data.
    cf: false,
    workers: [
      {
        config: {
          name: "release-post-check",
          type: "worker",
          compatibilityDate: "2026-07-09",
          manifest: {
            mainModule: "index.js",
            modules: { "index.js": { type: "esm", contents: bundle.outputFiles[0].text } },
          },
        },
      },
    ],
  });
  await runtime.ready;
  return {
    async render(published, slug) {
      const response = await runtime.dispatchFetch("https://release-check.example.org/", {
        method: "POST",
        body: JSON.stringify({ published, slug }),
      });
      return (await response.json()).error;
    },
    stop: () => runtime.dispose(),
  };
}
