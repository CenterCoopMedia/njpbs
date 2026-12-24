import { readFile, realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));

// The upload uses the Wrangler of the repository root. The bundler and the runtime of that
// Wrangler make and run this Worker too, so the check adds no package to a release.
function wranglerRuntime() {
  const require = createRequire(createRequire(path.join(root, "package.json")).resolve("wrangler/package.json"));
  const { Miniflare, Response } = require("miniflare");
  return { Miniflare, Response, build: require("esbuild").build };
}

// The content service of the check. It gives the replies that the command read from the real one, and no other.
// Every NJ Spotlight story has a second address here, so the step that names its main address runs for each Post.
const CONTENT_SERVICE = `import { WorkerEntrypoint } from "cloudflare:workers";
const replies = new Map();
export class PublicContentEntrypoint extends WorkerEntrypoint {
  getNoBuildPost(path) {
    if (!replies.has(path)) throw new Error("The release check has no reply for " + path);
    return replies.get(path);
  }
  getSpotlightMainStory() { return "release-check-main-story"; }
  getSpotlightStoryAtOldPath() { return null; }
  getSpotlightTopicOfOldTag() { return null; }
  getPublicAbsence() { return null; }
  getArchiveStory() { return null; }
  getArchiveAuthor() { return null; }
}
export default {
  async fetch(request) {
    for (const [path, reply] of Object.entries(await request.json())) replies.set(path, reply);
    return new Response(null, { status: 204 });
  },
};`;

/**
 * Starts the public Worker of a release in the local Workers runtime, before the release has
 * traffic. `serve` gives the answer of a public address, `explain` the error of a render or null.
 */
export async function startReleasePostRenderer({
  rendererDirectory,
  commitSha,
  environment,
  runtime = wranglerRuntime(),
  plugins = [],
}) {
  const seal = JSON.parse(await readFile(path.join(rendererDirectory, "renderer-release.json"), "utf8"));
  if (seal.rendererSha !== commitSha) throw new Error("The retained renderer belongs to another release");
  const retained = await realpath(rendererDirectory);
  const bundle = await runtime.build({
    entryPoints: [path.join(root, "workers/src/release-post-check-entry.ts")],
    absWorkingDir: root,
    bundle: true,
    write: false,
    platform: "browser",
    format: "esm",
    conditions: ["workerd", "worker", "browser"],
    // The same constant as the uploaded development Worker: without it a Post refuses the development media host.
    ...(environment === "development"
      ? { define: { __CMS_BROWSER_DEPLOYMENT_ENVIRONMENT__: JSON.stringify(environment) } }
      : {}),
    plugins: [
      ...plugins,
      {
        name: "retained-renderer",
        setup(plugin) {
          plugin.onResolve({ filter: /\.public-post-renderer\/server\/entry\.mjs$/ }, () => ({
            path: path.join(retained, "server/entry.mjs"),
          }));
          // The retained renderer is outside this checkout, but the upload gives it the packages of `site`.
          // A search from its own place can find another version in a folder above it (#1867).
          const fromSite = {};
          plugin.onResolve({ filter: /^[^./]/ }, async ({ path: name, importer, kind, pluginData }) => {
            if (pluginData === fromSite || !importer.startsWith(retained + path.sep)) return undefined;
            const resolveDir = path.join(root, "site");
            const found = await plugin.resolve(name, { kind, importer, resolveDir, pluginData: fromSite });
            if (!found.errors.length && (found.external || found.path.startsWith(root))) return found;
            return {
              errors: [{ text: `This checkout has no package "${name}" for the renderer. Run npm ci in site.` }],
            };
          });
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
          // As the upload sets them (site/scripts/public-post-renderer-release.ts).
          env: {
            NO_BUILD_POST_RENDERER_SHA: { type: "text", value: commitSha },
            NO_BUILD_PAGE_RENDERER_SHA: { type: "text", value: commitSha },
            NO_BUILD_RECORD_RENDERER_SHA: { type: "text", value: commitSha },
            ...(environment === "development" ? { PUBLICATION_ENVIRONMENT: { type: "text", value: environment } } : {}),
            CMS_API: { type: "worker", worker: "content-service", exportName: "PublicContentEntrypoint" },
            DURABLE_POST_WITHDRAWALS: { type: "r2", name: "release-post-check" },
            ASSETS: { type: "fetcher", handler: () => new runtime.Response(null, { status: 404 }) },
          },
        },
      },
      {
        config: {
          name: "content-service",
          type: "worker",
          compatibilityDate: "2026-07-09",
          manifest: { mainModule: "index.js", modules: { "index.js": { type: "esm", contents: CONTENT_SERVICE } } },
        },
      },
    ],
  });
  await worker.ready;
  const contentService = await worker.getWorker("content-service");
  return {
    async serve(url, replies) {
      await contentService.fetch("https://content-service.invalid/", { method: "POST", body: JSON.stringify(replies) });
      const response = await worker.dispatchFetch(url, {
        redirect: "manual",
        headers: { "cache-control": "no-cache" },
      });
      return {
        status: response.status,
        headers: [...response.headers],
        body: new Uint8Array(await response.arrayBuffer()),
      };
    },
    async explain(published, slug) {
      const response = await worker.dispatchFetch("https://explain.invalid/", {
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
  process.on("message", async ({ id, call, args }) => {
    process.send({ id, answer: await renderer[call](...args) });
  });
  process.once("disconnect", () => renderer.stop());
  process.send({ ready: true });
}
