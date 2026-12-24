#!/usr/bin/env node
import { createReadStream } from "node:fs";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const MAX_CREDENTIAL_BYTES = 16 * 1024;
const SIGN_IN_TIMEOUT_MS = 60_000;
const CREDENTIAL_TIMEOUT_MS = 10_000;
const CREDENTIAL_FD = 3;
const APP_CHECK_DEBUG_TOKEN_FD = 4;
const ACCESS_CREDENTIAL_FD = 5;
const PRODUCTION_ADMIN_ORIGIN = "https://admin.njpbs.org";
// No development Access origin may name one of these production hosts.
const PRODUCTION_ORIGINS = new Set([
  PRODUCTION_ADMIN_ORIGIN,
  "https://njpbs.org",
  "https://www.njpbs.org",
  "https://media.njpbs.org",
]);
// Optional development origins that also get the Access headers. Without one, its requests
// go to the Access login: public status reads in Admin (#1152), Media library images (#619).
const OPTIONAL_ACCESS_ORIGINS = ["CMS_DEV_PUBLIC_ORIGIN", "CMS_DEV_MEDIA_ORIGIN"];
// Firebase App Check debug tokens are version 4 UUIDs.
const APP_CHECK_DEBUG_TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MINIMUM_BROWSER_VERSION = "156.0.8078.73";
const BROWSER_SAFETY_ERRORS = [
  `browser_version_below_${MINIMUM_BROWSER_VERSION}`,
  "browser_sandbox_required",
  "browser_safety_check_failed",
];

// CMS_DEBUG_BROWSER_TARGET selects the Admin origin. Production is the default. Development
// reads CMS_DEV_ADMIN_ORIGIN, and each optional origin above that is set, through the dev
// configuration check. Its Cloudflare Access service token reaches those origins only, and never
// a production host. Every origin below comes from this one record.
export async function resolveBrowserTarget(env = process.env) {
  // config-input: CMS_DEBUG_BROWSER_TARGET
  const target = env.CMS_DEBUG_BROWSER_TARGET || "production";
  if (target === "production")
    return { target, adminOrigin: PRODUCTION_ADMIN_ORIGIN, accessOrigins: [], access: false };
  if (target !== "development") throw new Error("invalid_target");
  let values;
  try {
    // Loaded here: production runs and sparse checkouts do not need the dev configuration.
    const { developmentValues } = await import("./render-development-config.mjs");
    // config-input: CMS_DEV_PUBLIC_ORIGIN, CMS_DEV_MEDIA_ORIGIN
    const only = ["CMS_DEV_ADMIN_ORIGIN", ...OPTIONAL_ACCESS_ORIGINS.filter((name) => env[name])];
    values = developmentValues(env, { only });
  } catch {
    throw new Error("invalid_target");
  }
  const accessOrigins = Object.values(values);
  if (accessOrigins.some((origin) => PRODUCTION_ORIGINS.has(origin))) throw new Error("invalid_target");
  return { target, adminOrigin: values.CMS_DEV_ADMIN_ORIGIN, accessOrigins, access: true };
}

// The cause as lib/provider-call.mjs builds it. This file runs from a partial checkout and imports nothing of it.
// The code or class only: a browser or parse error can quote the page or the credential.
const kindCause = (error) => ({
  cause: Object.assign(new Error(error?.code ?? error?.constructor?.name ?? "none"), { name: "FaultCause" }),
});

export const LAUNCH_OPTIONS = {
  channel: "chrome",
  headless: true,
  chromiumSandbox: true,
  args: [
    // Required for Chrome's Browser.getBrowserCommandLine safety check.
    "--enable-automation",
    "--renderer-process-limit=1",
    "--disable-features=SpareRendererForSitePerProcess",
  ],
};

export async function verifyBrowserSafety(browser) {
  const version = browser.version();
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(version)) {
    throw new Error("browser_safety_check_failed");
  }
  const actual = version.split(".").map(Number);
  const minimum = MINIMUM_BROWSER_VERSION.split(".").map(Number);
  for (let index = 0; index < minimum.length; index++) {
    if (actual[index] > minimum[index]) break;
    if (actual[index] < minimum[index]) throw new Error(BROWSER_SAFETY_ERRORS[0]);
  }
  let cdp;
  try {
    cdp = await browser.newBrowserCDPSession();
    const { arguments: args } = await cdp.send("Browser.getBrowserCommandLine");
    if (
      args.some((arg) =>
        /^--(?:no-sandbox|disable-setuid-sandbox|disable-namespace-sandbox|disable-seccomp-filter-sandbox)(?:=|$)/.test(
          arg,
        ),
      )
    ) {
      throw new Error("browser_sandbox_required");
    }
  } catch (error) {
    if (error?.message === "browser_sandbox_required") throw error;
    throw new Error("browser_safety_check_failed", kindCause(error));
  } finally {
    await cdp?.detach().catch(() => {});
  }
}

export async function launchCmsBrowser(chromium, { tracesDir } = {}) {
  if (LAUNCH_OPTIONS.chromiumSandbox !== true) {
    throw new Error("browser_sandbox_required");
  }
  const browser = await chromium.launch({ ...LAUNCH_OPTIONS, ...(tracesDir ? { tracesDir } : {}) });
  try {
    await verifyBrowserSafety(browser);
    return browser;
  } catch (error) {
    await browser.close().catch(() => {});
    throw error;
  }
}

export function parseBrowserCredential(input) {
  if (typeof input !== "string" || Buffer.byteLength(input) > MAX_CREDENTIAL_BYTES) {
    throw new Error("invalid_credential");
  }
  let credential;
  if (input.trimStart().startsWith("{")) {
    try {
      credential = JSON.parse(input);
    } catch {
      throw new Error("invalid_credential");
    }
  } else {
    const [password, ...lines] = input.split(/\r?\n/);
    const emails = lines.filter((line) => /^email:\s*/i.test(line));
    if (emails.length !== 1) throw new Error("invalid_credential");
    credential = {
      password,
      email: emails[0].replace(/^email:\s*/i, "").trim(),
    };
  }
  if (
    typeof credential?.email !== "string" ||
    credential.email.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(credential.email) ||
    typeof credential.password !== "string" ||
    credential.password.length === 0 ||
    credential.password.length > 4096 ||
    /[\r\n\0]/.test(credential.password)
  ) {
    throw new Error("invalid_credential");
  }
  return { email: credential.email, password: credential.password };
}

// reCAPTCHA Enterprise refuses headless Chrome, so App Check gives the agent browser no token
// and every App Check request fails with the browser-blocked message. A debug token registered
// for the agent identity in the Firebase console passes App Check for this browser only. Public
// builds never contain it: it reaches the page as an init script in this browser context.
export function parseAppCheckDebugToken(input) {
  const token = typeof input === "string" ? input.split(/\r?\n/, 1)[0].trim() : "";
  if (!APP_CHECK_DEBUG_TOKEN.test(token)) throw new Error("invalid_app_check_debug_token");
  return token;
}

export async function readBrowserCredential(stream, timeoutMs = CREDENTIAL_TIMEOUT_MS) {
  return parseBrowserCredential(await readPipe(stream, timeoutMs));
}

async function readPipe(stream, timeoutMs = CREDENTIAL_TIMEOUT_MS) {
  if (!stream || stream.isTTY) throw new Error("invalid_credential");
  stream.setEncoding("utf8");
  const timeout = setTimeout(() => stream.destroy(new Error("credential_timeout")), timeoutMs);
  let input = "";
  try {
    for await (const chunk of stream) {
      input += chunk;
      if (Buffer.byteLength(input) > MAX_CREDENTIAL_BYTES) {
        throw new Error("invalid_credential");
      }
    }
    return input;
  } catch (error) {
    if (error?.message === "credential_timeout") throw error;
    throw new Error("invalid_credential", kindCause(error));
  } finally {
    clearTimeout(timeout);
    if (!stream.destroyed) stream.destroy();
  }
}

// Keep the before snapshot inside the tool. Never expose a typed password to
// the MCP client, including when submission or the sign-in wait fails.
export async function submitCmsSignIn(page, readCredential, waitForSignIn) {
  await page.getByLabel("Password", { exact: true }).waitFor({ state: "visible" });
  await page.locator("body").ariaSnapshot();
  const password = await page.getByLabel("Password", { exact: true }).elementHandle();
  if (!password) throw new Error("browser_sign_in_failed");
  try {
    const credential = await readCredential();
    await page.getByLabel("Email", { exact: true }).fill(credential.email);
    await password.fill(credential.password);
    const signedIn = waitForSignIn();
    // A failed click must not leave a rejected response waiter unhandled.
    void signedIn.catch(() => {});
    await page.locator("form").getByRole("button", { name: "Sign in", exact: true }).click();
    return await signedIn;
  } finally {
    // This is the original element reference, never a hidden field or a new
    // password input that might have replaced it after navigation.
    try {
      if (await password.evaluate((element) => element.isConnected)) await password.fill("");
    } finally {
      await password.dispose();
    }
  }
}

export async function openAuthenticatedCmsBrowser({
  chromium,
  credential,
  appCheckDebugToken,
  adminOrigin = PRODUCTION_ADMIN_ORIGIN,
  accessOrigins = [adminOrigin],
  accessHeaders,
  tracesDir,
  onBrowser = () => {},
  shouldStop = () => false,
}) {
  let browser;
  try {
    browser = await launchCmsBrowser(chromium, { tracesDir });
    onBrowser(browser);
    if (shouldStop()) throw new Error("browser_sign_in_failed");
    const context = await browser.newContext();
    if (accessHeaders) {
      // One hop per request, so the Access headers never follow a redirect to another host.
      const { routeOriginAccess } = await import("./lib/origin-access-route.mjs");
      for (const origin of new Set(accessOrigins)) await routeOriginAccess(context, origin, accessHeaders);
    }
    if (appCheckDebugToken) {
      // The Firebase SDK reads the token when Boardwalk starts App Check. Other origins never get it.
      // initializeAppCheck logs the token with console.log, and MCP returns console messages, so
      // drop any console message that carries it before the page's own scripts run.
      await context.addInitScript(
        ({ origin, token }) => {
          if (globalThis.location?.origin !== origin) return;
          globalThis.FIREBASE_APPCHECK_DEBUG_TOKEN = token;
          for (const method of ["debug", "info", "log", "warn", "error"]) {
            const original = console[method];
            console[method] = function (...args) {
              if (args.some((arg) => typeof arg === "string" && arg.includes(token))) return undefined;
              return original.apply(this, args);
            };
          }
        },
        { origin: adminOrigin, token: appCheckDebugToken },
      );
    }
    const page = await context.newPage();
    page.setDefaultTimeout(SIGN_IN_TIMEOUT_MS);
    await page.goto(`${adminOrigin}/`, {
      waitUntil: "domcontentloaded",
      timeout: SIGN_IN_TIMEOUT_MS,
    });
    if (new URL(page.url()).origin !== adminOrigin) {
      throw new Error("browser_sign_in_failed");
    }
    await submitCmsSignIn(
      page,
      async () => credential,
      () =>
        page
          .getByRole("button", { name: /^Account menu for |, account menu$/ })
          .waitFor({ state: "visible", timeout: SIGN_IN_TIMEOUT_MS }),
    );
    if (new URL(page.url()).origin !== adminOrigin) {
      throw new Error("browser_sign_in_failed");
    }
    const loadedBuild = await page.evaluate(() => {
      const build = globalThis.__njpbsAdminPerf?.receipt?.()?.build;
      return typeof build === "string" && /^[a-f0-9]{7,40}$/.test(build) ? build : null;
    });
    return { browser, context, page, loadedBuild, appCheck: appCheckDebugToken ? "debug_token" : "browser" };
  } catch (error) {
    if (browser) await browser.close().catch(() => {});
    if (BROWSER_SAFETY_ERRORS.includes(error?.message)) throw error;
    throw new Error("browser_sign_in_failed", kindCause(error));
  }
}

export async function serveDebugBrowser({
  chromium,
  credential,
  appCheckDebugToken,
  target = { target: "production", adminOrigin: PRODUCTION_ADMIN_ORIGIN },
  accessHeaders,
  createConnection,
  createTransport,
  input = process.stdin,
  signals = process,
  onReady = () => {},
}) {
  let browser;
  let connection;
  let outputDir;
  let restoreWrites = () => {};
  let stopping = false;
  let finish;
  const stopped = new Promise((resolve) => {
    finish = resolve;
  });
  function stop() {
    if (stopping) return;
    stopping = true;
    finish();
    if (browser) void browser.close().catch(() => {});
  }
  signals.once("SIGINT", stop);
  signals.once("SIGTERM", stop);
  input.once("end", stop);
  input.once("close", stop);
  if (input.readableEnded || input.destroyed) stop();
  try {
    outputDir = await mkdtemp(join(tmpdir(), "njpbs-cms-browser-"));
    await chmod(outputDir, 0o700);
    if (stopping) return;
    const session = await openAuthenticatedCmsBrowser({
      chromium,
      credential,
      appCheckDebugToken,
      adminOrigin: target.adminOrigin,
      accessOrigins: target.accessOrigins,
      accessHeaders,
      // MCP trace tools link files under outputDir/traces; keep them there,
      // in the private directory removed at close.
      tracesDir: join(outputDir, "traces"),
      onBrowser(value) {
        browser = value;
        browser.once("disconnected", stop);
        if (stopping) void browser.close().catch(() => {});
      },
      shouldStop: () => stopping,
    });
    credential = undefined;
    if (stopping) return;
    connection = await createConnection(
      {
        capabilities: ["core", "devtools"],
        outputDir,
        saveSession: false,
        webmcp: false,
        // A second layer: MCP replaces each value in any tool response that still carries it.
        ...(appCheckDebugToken || accessHeaders
          ? {
              secrets: {
                ...(appCheckDebugToken ? { APP_CHECK_DEBUG_TOKEN: appCheckDebugToken } : {}),
                ...(accessHeaders
                  ? {
                      CF_ACCESS_CLIENT_ID: accessHeaders["CF-Access-Client-Id"],
                      CF_ACCESS_CLIENT_SECRET: accessHeaders["CF-Access-Client-Secret"],
                    }
                  : {}),
              },
            }
          : {}),
      },
      async () => session.context,
    );
    appCheckDebugToken = undefined;
    accessHeaders = undefined;
    if (stopping) return;
    // Loaded here: other scripts import this module from sparse checkouts.
    const { redactingTransport, redactWrittenText } = await import("./cms-debug-browser-redact.mjs");
    restoreWrites = redactWrittenText();
    await connection.connect(redactingTransport(createTransport()));
    if (stopping) return;
    await onReady({
      ready: true,
      target: target.target,
      loadedBuild: session.loadedBuild,
      signIn: true,
      appCheck: session.appCheck,
      transport: "stdio",
    });
    await stopped;
  } catch (error) {
    if (!stopping) throw error;
  } finally {
    signals.removeListener("SIGINT", stop);
    signals.removeListener("SIGTERM", stop);
    input.removeListener("end", stop);
    input.removeListener("close", stop);
    await connection?.close().catch(() => {});
    await browser?.close().catch(() => {});
    restoreWrites();
    if (outputDir) await rm(outputDir, { force: true, recursive: true });
  }
}

async function readAccessHeaders() {
  try {
    const { developmentInstallAccess } = await import("./lib/development-install-credentials.mjs");
    return developmentInstallAccess(
      await readPipe(createReadStream("", { fd: ACCESS_CREDENTIAL_FD, autoClose: true })),
    );
  } catch (error) {
    throw new Error("invalid_access_credential", kindCause(error));
  }
}

async function main() {
  try {
    if (process.env.DEBUG || process.env.PWDEBUG) {
      throw new Error("debug_logging_not_allowed");
    }
    if (process.argv.length !== 2) throw new Error("invalid_arguments");
    const target = await resolveBrowserTarget();
    const credentialStream = createReadStream("", {
      fd: CREDENTIAL_FD,
      autoClose: true,
    });
    let credential = await readBrowserCredential(credentialStream);
    // The launcher opens the token pipe only when CMS_DEBUG_BROWSER_APPCHECK_REF is set.
    let appCheckDebugToken = process.env.CMS_DEBUG_BROWSER_APPCHECK_REF
      ? parseAppCheckDebugToken(await readPipe(createReadStream("", { fd: APP_CHECK_DEBUG_TOKEN_FD, autoClose: true })))
      : undefined;
    // The launcher opens the Access pipe for the development target only.
    let accessHeaders = target.access ? await readAccessHeaders() : undefined;
    const require = createRequire(new URL("../admin/package.json", import.meta.url));
    const { chromium } = require("@playwright/test");
    const { createConnection } = await import("@playwright/mcp");
    const { StdioServerTransport } = await import("@modelcontextprotocol/sdk/server/stdio.js");
    const serving = serveDebugBrowser({
      chromium,
      credential,
      appCheckDebugToken,
      target,
      accessHeaders,
      createConnection,
      createTransport: () => new StdioServerTransport(),
      onReady: (report) =>
        new Promise((resolve) => {
          process.stderr.write(`${JSON.stringify(report)}\n`, resolve);
        }),
    });
    credential = undefined;
    appCheckDebugToken = undefined;
    accessHeaders = undefined;
    await serving;
  } catch (error) {
    const allowed = [
      "invalid_arguments",
      "invalid_credential",
      "credential_timeout",
      "browser_sign_in_failed",
      "debug_logging_not_allowed",
      "invalid_app_check_debug_token",
      "invalid_target",
      "invalid_access_credential",
      ...BROWSER_SAFETY_ERRORS,
    ];
    const code = allowed.includes(error?.message) ? error.message : "browser_unavailable";
    const cause = error?.cause?.name === "FaultCause" ? error.cause.message : undefined;
    process.stderr.write(`${JSON.stringify({ ready: false, error: code, cause })}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
