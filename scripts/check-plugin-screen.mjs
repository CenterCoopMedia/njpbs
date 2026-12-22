#!/usr/bin/env node
// Opens each staff screen of a built plugin in Chrome and proves that it connects to Boardwalk.
// Plugin repositories run this from njpbs main in their own CI (docs/plugins/author-guide.md, section
// 10). The connection, the file headers and the nonce are Boardwalk's own code, so a plugin's check
// fails when Boardwalk's rules change.
// Usage, from the plugin repository: node <njpbs>/scripts/check-plugin-screen.mjs dist/plugin
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import http from "node:http";
import { createRequire, registerHooks, stripTypeScriptTypes } from "node:module";
import { join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

// Boardwalk's TypeScript files import each other without an extension.
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (error) {
      if (!specifier.startsWith(".")) throw error;
      return next(`${specifier}.ts`, context);
    }
  },
});
const { PLUGIN_FILE_PREFIX, sealPluginResponse, servePluginFile } = await import("../cms-api/src/plugin-files.ts");
const { PLUGIN_HOST_API } = await import("../packages/content-core/src/plugin-frame.ts");
const FRAME_SOURCE = new URL("../packages/content-core/src/plugin-frame.ts", import.meta.url);

const DIGEST = "0".repeat(64);
const CONNECT_MS = 10_000;
const SETTLE_MS = 1_000;

/** The host page: Boardwalk's frame and connection, with fixed answers instead of staff data. */
const hostPage = (settings) => `<!doctype html><title>Plugin screen check</title><script type="module">
import { connectPluginFrame, PluginCallError } from "/plugin-frame.js";
const { src, nonce, context } = ${JSON.stringify(settings).replaceAll("<", "\\u003c")};
window.state = "waiting";
const frame = document.createElement("iframe");
frame.setAttribute("sandbox", "allow-scripts");
frame.referrerPolicy = "no-referrer";
frame.src = src;
connectPluginFrame({
  frame,
  nonce,
  onConnected: () => { window.state = "connected"; },
  onClosed: () => { window.state = "closed"; },
  call: async (method) => {
    if (method === "context.get") return context;
    if (context.allowed.includes(method)) return {};
    throw new PluginCallError("unavailable", "This check has no data.");
  },
});
document.body.append(frame);
</script>`;

const listen = (handler) =>
  new Promise((done, fail) => {
    const server = http.createServer((request, response) => {
      handler(request, response).catch((error) => {
        response.writeHead(500).end();
        console.error(error);
      });
    });
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => done({ server, origin: `http://127.0.0.1:${server.address().port}` }));
  });

/** Checks every screen in `buildFolder` and returns one problem for each screen that fails. */
export async function checkPluginScreens(buildFolder, chromium) {
  const files = new Map(
    readdirSync(buildFolder, { recursive: true })
      .map((name) => join(buildFolder, name))
      .filter((path) => statSync(path).isFile())
      .map((path) => [relative(buildFolder, path).split(sep).join("/"), readFileSync(path)]),
  );
  const manifest = JSON.parse(files.get("boardwalk-plugin.json") ?? "null");
  if (!manifest) throw new Error(`No boardwalk-plugin.json in ${buildFolder}. Run npm run build:plugin first.`);
  const screens = manifest.screens ?? [];
  if (!screens.length) return { screens, problems: [] };

  // Chrome starts first: when it cannot, no server is left open to keep the job running.
  const browser = await chromium.launch({ channel: "chrome", chromiumSandbox: true });
  let page = "";
  const host = await listen(async (request, response) => {
    const script = request.url === "/plugin-frame.js";
    response.writeHead(200, { "content-type": script ? "text/javascript" : "text/html; charset=utf-8" });
    response.end(script ? stripTypeScriptTypes(readFileSync(FRAME_SOURCE, "utf8")) : page);
  });
  const plugin = await listen(async (request, response) => {
    const file = await servePluginFile(new Request(`http://${request.headers.host}${request.url}`), {
      functionsOrigin: "http://files.invalid",
      edgeSecret: "",
      fetchOrigin: async (_url, init) => {
        const bytes = files.get(JSON.parse(init.body).path);
        return new Response(bytes ?? null, { status: bytes ? 200 : 404 });
      },
    });
    const sealed = sealPluginResponse(file, host.origin);
    response.writeHead(sealed.status, Object.fromEntries(sealed.headers));
    response.end(Buffer.from(await sealed.arrayBuffer()));
  });
  const problems = [];
  try {
    for (const screen of screens) {
      const nonce = randomBytes(24).toString("hex");
      page = hostPage({
        nonce,
        src: `${plugin.origin}${PLUGIN_FILE_PREFIX}${manifest.id}/${DIGEST}/${screen.entry}?nonce=${nonce}`,
        context: {
          pluginId: manifest.id,
          version: manifest.version,
          hostApi: PLUGIN_HOST_API,
          theme: "light",
          allowed: ["context.get", "ui.resize", "ui.notify"],
        },
      });
      const tab = await browser.newPage();
      const notes = [];
      const scriptErrors = [];
      tab.on("console", (message) => message.type() === "error" && notes.push(message.text()));
      tab.on("pageerror", (error) => scriptErrors.push(error.message));
      await tab.goto(host.origin);
      await tab.waitForFunction(() => globalThis.state !== "waiting", null, { timeout: CONNECT_MS }).catch(() => {});
      await tab.waitForTimeout(SETTLE_MS);
      const state = await tab.evaluate(() => globalThis.state);
      await tab.close();
      const reason =
        state === "closed"
          ? "The screen left or reloaded its page, so Boardwalk closed it."
          : state !== "connected"
            ? `The screen did not connect to Boardwalk in ${CONNECT_MS / 1000} seconds.`
            : scriptErrors.length
              ? "The screen has a script error."
              : null;
      if (reason) problems.push([`${screen.id}: ${reason}`, ...notes, ...scriptErrors].join("\n  "));
    }
  } finally {
    await browser.close();
    host.server.close();
    plugin.server.close();
  }
  return { screens, problems };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const buildFolder = resolve(process.argv[2] ?? "dist/plugin");
  let playwright;
  try {
    playwright = createRequire(resolve("package.json"))("playwright-core");
  } catch {
    console.error("Install playwright-core first: npm install --save-dev playwright-core");
    process.exit(1);
  }
  const { screens, problems } = await checkPluginScreens(buildFolder, playwright.chromium);
  for (const problem of problems) console.error(problem);
  if (problems.length) process.exitCode = 1;
  else
    console.log(
      screens.length ? `${screens.length} plugin screens connect to Boardwalk.` : "This plugin has no screens.",
    );
}
