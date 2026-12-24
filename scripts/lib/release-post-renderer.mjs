import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));

// The upload uses the Wrangler of the repository root. The bundler and the runtime of that
// Wrangler make and run this Worker too, so the check adds no package to a release.
function wranglerRuntime() {
  const require = createRequire(createRequire(path.join(root, "package.json")).resolve("wrangler/package.json"));
  return { Miniflare: require("miniflare").Miniflare, build: require("esbuild").build };
}

/**
 * Starts the compiled Post renderer of a release in the local Workers runtime, before the
 * release has traffic. `render` gives null for a page that can be served, or the error.
 */
export async function startReleasePostRenderer({
  rendererDirectory,
  commitSha,
  environment,
  runtime = wranglerRuntime(),
}) {
  const seal = JSON.parse(await readFile(path.join(rendererDirectory, "renderer-release.json"), "utf8"));
  if (seal.rendererSha !== commitSha) throw new Error("The retained renderer belongs to another release");
  const entry = path.join(rendererDirectory, "server/entry.mjs");
  const bundle = await runtime.build({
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
  const worker = new runtime.Miniflare({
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
  await worker.ready;
  return {
    async render(published, slug) {
      const response = await worker.dispatchFetch("https://release-check.example.org/", {
        method: "POST",
        body: JSON.stringify({ published, slug }),
      });
      return (await response.json()).error;
    },
    stop: () => worker.dispose(),
  };
}

// The activation command starts this file as a child process and sends one message for each Post.
if (process.send && process.argv[1] === fileURLToPath(import.meta.url)) {
  const [rendererDirectory, commitSha, environment] = process.argv.slice(2);
  const renderer = await startReleasePostRenderer({ rendererDirectory, commitSha, environment });
  process.on("message", async ({ id, published, slug }) => {
    process.send({ id, error: await renderer.render(published, slug) });
  });
  process.once("disconnect", () => renderer.stop());
  process.send({ ready: true });
}
