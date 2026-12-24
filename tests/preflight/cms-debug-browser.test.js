import { EventEmitter } from "node:events";
import fs from "node:fs";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
  LAUNCH_OPTIONS,
  openAuthenticatedCmsBrowser,
  parseAppCheckDebugToken,
  parseBrowserCredential,
  readBrowserCredential,
  resolveBrowserTarget,
  serveDebugBrowser,
  submitCmsSignIn,
} from "../../scripts/cms-debug-browser.mjs";

const credential = {
  email: "dev@example.org",
  password: "private-fixture-password",
};
const appCheckDebugToken = "8c0f5a1e-2b3d-4c5e-9f60-1a2b3c4d5e6f";

const devAdmin = "https://dev-admin.njpbs-fixture.test";
const devPublic = "https://dev.njpbs-fixture.test";
const devMedia = "https://dev-media.njpbs-fixture.test";
const accessHeaders = { "CF-Access-Client-Id": "fixture.access", "CF-Access-Client-Secret": "synthetic-access-secret" };

function fakeBrowser(origin = "https://admin.njpbs.org") {
  const browser = new EventEmitter();
  const locator = { fill: vi.fn(), click: vi.fn(), waitFor: vi.fn(async () => {}),
    evaluate: vi.fn(async () => true), dispose: vi.fn() };
  locator.elementHandle = vi.fn(async () => locator);
  const ariaSnapshot = vi.fn(async () => "private before snapshot");
  const page = {
    setDefaultTimeout: vi.fn(),
    goto: vi.fn(),
    url: () => `${origin}/`,
    getByLabel: vi.fn(() => locator),
    getByRole: vi.fn(() => locator),
    evaluate: vi.fn(() => "a".repeat(40)),
  };
  page.locator = vi.fn((selector) => selector === "body" ? { ariaSnapshot } : page);
  const context = { newPage: vi.fn(async () => page), addInitScript: vi.fn(async () => {}), route: vi.fn(async () => {}) };
  browser.newContext = vi.fn(async () => context);
  browser.close = vi.fn(async () => browser.emit("disconnected"));
  browser.version = () => "156.0.8078.73";
  browser.newBrowserCDPSession = async () => ({
    send: async () => ({ arguments: ["/opt/google/chrome/chrome", "--enable-automation"] }),
    detach: async () => {},
  });
  return {
    browser,
    context,
    page,
    locator,
    ariaSnapshot,
    chromium: { launch: vi.fn(async () => browser) },
  };
}

describe("CMS debug browser", () => {
  it.each(["156.0.8078.73", "156.0.8078.79", "156.0.8079.0", "157.0.0.0"])("accepts supported browser %s", async (version) => {
    const fake = fakeBrowser();
    fake.browser.version = () => version;
    const session = await openAuthenticatedCmsBrowser({ ...fake, credential });
    await session.browser.close();
  });

  it.each(["151.0.7922.34", "156.0.8078.72", "156.0.8077.99"])("refuses old browser %s before any CMS request", async (version) => {
    const fake = fakeBrowser();
    fake.browser.version = () => version;
    await expect(openAuthenticatedCmsBrowser({ ...fake, credential }))
      .rejects.toThrow(/^browser_version_below_156\.0\.8078\.73$/);
    expect(fake.browser.newContext).not.toHaveBeenCalled();
    expect(fake.browser.close).toHaveBeenCalled();
  });

  it.each(["--no-sandbox", "--no-sandbox=true", "--disable-setuid-sandbox", "--disable-namespace-sandbox", "--disable-seccomp-filter-sandbox"])("refuses browser sandbox switch %s before any CMS request", async (flag) => {
    const fake = fakeBrowser();
    fake.browser.newBrowserCDPSession = async () => ({
      send: async () => ({ arguments: ["/opt/google/chrome/chrome", flag] }),
      detach: async () => {},
    });
    await expect(openAuthenticatedCmsBrowser({ ...fake, credential }))
      .rejects.toThrow(/^browser_sandbox_required$/);
    expect(fake.browser.newContext).not.toHaveBeenCalled();
    expect(fake.browser.close).toHaveBeenCalled();
  });

  it("refuses unverifiable browser safety without leaking the raw error", async () => {
    const fake = fakeBrowser();
    fake.browser.newBrowserCDPSession = async () => { throw new Error(credential.password); };
    await expect(openAuthenticatedCmsBrowser({ ...fake, credential }))
      .rejects.toThrow(/^browser_safety_check_failed$/);
    expect(fake.locator.fill).not.toHaveBeenCalled();
    expect(fake.browser.close).toHaveBeenCalled();
  });

  it("refuses an unknown browser version before any CMS request", async () => {
    const fake = fakeBrowser();
    fake.browser.version = () => "unknown";
    await expect(openAuthenticatedCmsBrowser({ ...fake, credential }))
      .rejects.toThrow(/^browser_safety_check_failed$/);
    expect(fake.browser.newContext).not.toHaveBeenCalled();
    expect(fake.browser.close).toHaveBeenCalled();
  });

  it("refuses a disabled sandbox before launch", async () => {
    const fake = fakeBrowser();
    LAUNCH_OPTIONS.chromiumSandbox = false;
    try {
      await expect(openAuthenticatedCmsBrowser({ ...fake, credential }))
        .rejects.toThrow(/^browser_sandbox_required$/);
      expect(fake.chromium.launch).not.toHaveBeenCalled();
    } finally {
      LAUNCH_OPTIONS.chromiumSandbox = true;
    }
  });

  it("accepts the dedicated pass format or JSON and returns only email/password", () => {
    expect(
      parseBrowserCredential(
        `${credential.password}\nemail: ${credential.email}\nurl: https://unused.invalid\n`,
      ),
    ).toEqual(credential);
    expect(
      parseBrowserCredential(JSON.stringify({ ...credential, token: "discard" })),
    ).toEqual(credential);
  });

  it("reads the credential from a separate stream", async () => {
    const stream = Readable.from([
      `${credential.password}\nemail: ${credential.email}\n`,
    ]);
    stream.isTTY = false;
    await expect(readBrowserCredential(stream)).resolves.toEqual(credential);
  });

  it("rejects malformed and oversized credentials with fixed errors", () => {
    for (const input of [
      "",
      "{bad",
      "password\nemail: bad",
      "password\nemail: dev@example.org\nemail: other@example.org",
      JSON.stringify({ ...credential, password: "bad\nvalue" }),
      "a".repeat(16385),
    ]) {
      expect(() => parseBrowserCredential(input)).toThrow("invalid_credential");
    }
  });

  it("signs in through the normal form and returns the owned context", async () => {
    const fake = fakeBrowser();
    const session = await openAuthenticatedCmsBrowser({
      ...fake,
      credential,
    });
    expect(fake.chromium.launch).toHaveBeenCalledWith(LAUNCH_OPTIONS);
    expect(LAUNCH_OPTIONS.chromiumSandbox).toBe(true);
    expect(JSON.stringify(LAUNCH_OPTIONS)).not.toContain("--no-sandbox");
    expect(JSON.stringify(LAUNCH_OPTIONS)).not.toContain("--remote-debugging");
    expect(fake.page.goto).toHaveBeenCalledWith(
      "https://admin.njpbs.org/",
      expect.any(Object),
    );
    expect(fake.page.getByLabel.mock.calls).toEqual([
      ["Password", { exact: true }],
      ["Password", { exact: true }],
      ["Email", { exact: true }],
    ]);
    expect(fake.ariaSnapshot.mock.invocationCallOrder[0]).toBeLessThan(fake.locator.fill.mock.invocationCallOrder[0]);
    expect(fake.locator.fill.mock.calls).toEqual([[credential.email], [credential.password], [""]]);
    expect(fake.page.getByRole).toHaveBeenCalledWith("button", {
      name: /^Account menu for |, account menu$/,
    });
    expect(session).toMatchObject({
      browser: fake.browser,
      context: fake.context,
      page: fake.page,
      loadedBuild: "a".repeat(40),
    });
    await session.browser.close();
  });

  it("accepts only a version 4 UUID as the App Check debug token", () => {
    expect(parseAppCheckDebugToken(`${appCheckDebugToken}\n`)).toBe(appCheckDebugToken);
    for (const input of ["", "not-a-token", `${appCheckDebugToken}x`, "8c0f5a1e-2b3d-1c5e-9f60-1a2b3c4d5e6f", undefined]) {
      expect(() => parseAppCheckDebugToken(input)).toThrow("invalid_app_check_debug_token");
    }
  });

  it("gives the App Check debug token to the Boardwalk origin only, before the first page", async () => {
    const fake = fakeBrowser();
    const session = await openAuthenticatedCmsBrowser({ ...fake, credential, appCheckDebugToken });
    expect(session.appCheck).toBe("debug_token");
    expect(fake.context.addInitScript.mock.invocationCallOrder[0])
      .toBeLessThan(fake.context.newPage.mock.invocationCallOrder[0]);
    const [script, argument] = fake.context.addInitScript.mock.calls[0];
    const methods = ["debug", "info", "log", "warn", "error"];
    const originals = Object.fromEntries(methods.map((method) => [method, console[method]]));
    try {
      for (const [origin, expected] of [["https://example.org", undefined], ["https://admin.njpbs.org", appCheckDebugToken]]) {
        delete globalThis.FIREBASE_APPCHECK_DEBUG_TOKEN;
        vi.stubGlobal("location", { origin });
        script(argument);
        expect(globalThis.FIREBASE_APPCHECK_DEBUG_TOKEN).toBe(expected);
      }
      // The Firebase SDK logs "App Check debug token: <token>. ..." when App Check starts.
      const logged = [];
      const inner = Object.fromEntries(methods.map((method) => [method, (...args) => logged.push([method, ...args])]));
      Object.assign(console, inner);
      script(argument);
      for (const method of methods) {
        console[method](`App Check debug token: ${appCheckDebugToken}. You will need to add it.`);
        console[method]("ordinary message", { detail: 1 });
      }
      expect(logged).toEqual(methods.map((method) => [method, "ordinary message", { detail: 1 }]));
    } finally {
      vi.unstubAllGlobals();
      delete globalThis.FIREBASE_APPCHECK_DEBUG_TOKEN;
      Object.assign(console, originals);
    }
    await session.browser.close();
  });

  it("adds no init script without an App Check debug token", async () => {
    const fake = fakeBrowser();
    const session = await openAuthenticatedCmsBrowser({ ...fake, credential });
    expect(session.appCheck).toBe("browser");
    expect(fake.context.addInitScript).not.toHaveBeenCalled();
    await session.browser.close();
  });

  it("asks MCP to redact the App Check debug token and never reports it", async () => {
    const fake = fakeBrowser();
    const signals = new EventEmitter();
    const connection = { connect: vi.fn(async () => {}), close: vi.fn(async () => {}) };
    const createConnection = vi.fn(async () => connection);
    const reports = [];
    await serveDebugBrowser({
      ...fake, credential, appCheckDebugToken, signals, input: new EventEmitter(), createConnection,
      createTransport: () => ({ send: vi.fn() }),
      onReady: (report) => { reports.push(report); signals.emit("SIGTERM"); },
    });
    expect(createConnection.mock.calls[0][0].secrets).toEqual({ APP_CHECK_DEBUG_TOKEN: appCheckDebugToken });
    expect(reports).toMatchObject([{ ready: true, appCheck: "debug_token" }]);
    expect(JSON.stringify(reports)).not.toContain(appCheckDebugToken);
  });

  it("serves the authenticated context only over stdio and closes on signal", async () => {
    const fake = fakeBrowser();
    const signals = new EventEmitter();
    const input = new EventEmitter();
    const connection = {
      connect: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
    };
    let outputMode;
    const createConnection = vi.fn(async (config) => {
      outputMode = (await stat(config.outputDir)).mode & 0o777;
      return connection;
    });
    const transport = { kind: "stdio", send: vi.fn() };
    const reports = [];
    await serveDebugBrowser({
      ...fake,
      credential,
      signals,
      input,
      createConnection,
      createTransport: () => transport,
      onReady: (report) => {
        reports.push(report);
        signals.emit("SIGTERM");
      },
    });
    expect(fake.chromium.launch).toHaveBeenCalledWith({
      ...LAUNCH_OPTIONS,
      tracesDir: join(createConnection.mock.calls[0][0].outputDir, "traces"),
    });
    expect(createConnection).toHaveBeenCalledWith(
      {
        capabilities: ["core", "devtools"],
        outputDir: expect.stringMatching(/njpbs-cms-browser-[^/]+$/),
        saveSession: false,
        webmcp: false,
      },
      expect.any(Function),
    );
    const contextGetter = createConnection.mock.calls[0][1];
    const outputDir = createConnection.mock.calls[0][0].outputDir;
    await expect(contextGetter()).resolves.toBe(fake.context);
    expect(outputMode).toBe(0o700);
    expect(connection.connect).toHaveBeenCalledWith(transport);
    expect(reports).toEqual([
      {
        ready: true,
        target: "production",
        loadedBuild: "a".repeat(40),
        signIn: true,
        appCheck: "browser",
        transport: "stdio",
      },
    ]);
    expect(JSON.stringify(reports)).not.toContain(credential.password);
    expect(connection.close).toHaveBeenCalled();
    expect(fake.browser.close).toHaveBeenCalled();
    expect(signals.listenerCount("SIGTERM")).toBe(0);
    expect(input.listenerCount("close")).toBe(0);
    await expect(stat(outputDir)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("closes without signing in when interrupted during launch", async () => {
    const fake = fakeBrowser();
    const signals = new EventEmitter();
    const input = new EventEmitter();
    let finishLaunch;
    fake.chromium.launch = vi.fn(
      () =>
        new Promise((resolve) => {
          finishLaunch = () => resolve(fake.browser);
        }),
    );
    const createConnection = vi.fn();
    const run = serveDebugBrowser({
      ...fake,
      credential,
      signals,
      input,
      createConnection,
      createTransport: vi.fn(),
    });
    await vi.waitFor(() => expect(fake.chromium.launch).toHaveBeenCalled());
    signals.emit("SIGTERM");
    finishLaunch();
    await run;
    expect(fake.browser.newContext).not.toHaveBeenCalled();
    expect(fake.browser.close).toHaveBeenCalled();
    expect(createConnection).not.toHaveBeenCalled();
  });

  it("sanitizes the actual receipt build inside the browser evaluation", async () => {
    try {
      for (const [build, expected] of [
        ["0f6c738", "0f6c738"],
        ["a".repeat(40), "a".repeat(40)],
        ["private-token@example.org", null],
        ["abc123", null],
      ]) {
        const fake = fakeBrowser();
        globalThis.__njpbsAdminPerf = { receipt: () => ({ build }) };
        fake.page.evaluate = vi.fn((callback) => callback());
        const session = await openAuthenticatedCmsBrowser({
          ...fake,
          credential,
        });
        expect(session.loadedBuild).toBe(expected);
        await session.browser.close();
      }
    } finally {
      delete globalThis.__njpbsAdminPerf;
    }
  });

  it("closes on sign-in failure and discards raw Playwright errors", async () => {
    const fake = fakeBrowser();
    fake.locator.waitFor.mockRejectedValue(new Error(credential.password));
    await expect(
      openAuthenticatedCmsBrowser({ ...fake, credential }),
    ).rejects.toThrow(/^browser_sign_in_failed$/);
    expect(fake.browser.close).toHaveBeenCalled();
  });

  it("does not fill credentials after a cross-origin redirect", async () => {
    const fake = fakeBrowser();
    fake.page.url = () => "https://other.invalid";
    await expect(
      openAuthenticatedCmsBrowser({ ...fake, credential }),
    ).rejects.toThrow("browser_sign_in_failed");
    expect(fake.locator.fill).not.toHaveBeenCalled();
    expect(fake.browser.close).toHaveBeenCalled();
  });

  it("does not expose a context that leaves the CMS during sign-in", async () => {
    const fake = fakeBrowser();
    fake.page.url = vi
      .fn()
      .mockReturnValueOnce("https://admin.njpbs.org/")
      .mockReturnValue("https://other.invalid/");
    await expect(
      openAuthenticatedCmsBrowser({ ...fake, credential }),
    ).rejects.toThrow("browser_sign_in_failed");
    expect(fake.locator.fill).toHaveBeenCalledTimes(3);
    expect(fake.browser.close).toHaveBeenCalled();
  });

  it("keeps the benchmark in the owned authenticated browser", async () => {
    const source = await readFile(
      new URL("../../scripts/benchmark-cms-readonly.cjs", import.meta.url),
      "utf8",
    );
    expect(source).toContain("openAuthenticatedCmsBrowser");
    expect(source).toContain('"Media library": "/media/videos"');
    expect(source).not.toContain("connectOverCDP");
    expect(source).not.toContain("127.0.0.1:9333");
  });

  it.each(["click", "sign-in"])("clears the original typed field after %s failure before returning control", async (failure) => {
    const fake = fakeBrowser();
    const afterSubmit = vi.fn(async () => {
      if (failure === "sign-in") throw new Error(credential.password);
    });
    if (failure === "click") fake.locator.click.mockRejectedValue(new Error(credential.password));
    await expect(submitCmsSignIn(fake.page, async () => credential, afterSubmit)).rejects.toThrow();
    expect(fake.locator.fill.mock.calls).toEqual([[credential.email], [credential.password], [""]]);
    expect(fake.locator.dispose).toHaveBeenCalledOnce();
    expect(fake.ariaSnapshot).toHaveBeenCalledOnce();
  });

  it("does not touch a replacement password field after the typed reference detaches", async () => {
    const fake = fakeBrowser();
    fake.locator.evaluate.mockResolvedValue(false);
    await submitCmsSignIn(fake.page, async () => credential, async () => {});
    expect(fake.locator.fill.mock.calls).toEqual([[credential.email], [credential.password]]);
    expect(fake.locator.dispose).toHaveBeenCalledOnce();
  });

  it("keeps MCP stdio separate from the credential pipe", async () => {
    const source = await readFile(
      new URL("../../scripts/cms-debug-browser.sh", import.meta.url),
      "utf8",
    );
    expect(source).toContain(
      '3< <(pass show -- "$CMS_DEBUG_BROWSER_CREDENTIAL_REF" </dev/null)',
    );
    expect(source).not.toContain("3<&0");
    expect(source).not.toContain("--no-sandbox");
    const directory = await mkdtemp(join(tmpdir(), "cms-browser-stdio-"));
    try {
      const calls = join(directory, "pass-calls");
      await writeFile(calls, "");
      await writeFile(join(directory, "pass"), `#!/usr/bin/env bash
set -euo pipefail
[[ "$1" == show && "$2" == -- && "$3" == example/service/credential ]]
if IFS= read -r line; then exit 9; fi
printf read >> "$FIXTURE_PASS_CALLS"
printf '%s' '{"email":"editor@example.org","password":"synthetic-test-password"}'
`, { mode: 0o755 });
      await writeFile(join(directory, "node"), `#!/usr/bin/env bash
set -euo pipefail
[[ "$1" == scripts/cms-debug-browser.mjs ]]
[[ "$(cat <&3)" == '{"email":"editor@example.org","password":"synthetic-test-password"}' ]]
[[ "$(cat)" == '{"jsonrpc":"2.0","method":"initialize"}' ]]
printf 'separate streams\\n'
`, { mode: 0o755 });
      const env = { PATH: `${directory}:/usr/bin:/bin`, FIXTURE_PASS_CALLS: calls };
      const run = extra => spawnSync("bash", ["scripts/cms-debug-browser.sh"], {
        cwd: fileURLToPath(new URL("../../", import.meta.url)),
        input: '{"jsonrpc":"2.0","method":"initialize"}\n', encoding: "utf8", env: { ...env, ...extra },
      });
      const admitted = run({ CMS_DEBUG_BROWSER_CREDENTIAL_REF: "example/service/credential" });
      expect(admitted.status, admitted.stderr).toBe(0);
      expect(admitted.stdout).toBe("separate streams\n");
      expect(await readFile(calls, "utf8")).toBe("read");
      for (const extra of [{}, { CMS_DEBUG_BROWSER_CREDENTIAL_REF: "" },
        { CMS_DEBUG_BROWSER_CREDENTIAL_REF: "REPLACE_ME" }]) {
        const refused = run(extra);
        expect(refused.status).not.toBe(0);
        expect(refused.stdout).toBe("");
        expect(await readFile(calls, "utf8")).toBe("read");
      }
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it("sends the App Check debug token on its own pipe when its entry is configured", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cms-browser-appcheck-"));
    try {
      await writeFile(join(directory, "pass"), `#!/usr/bin/env bash
set -euo pipefail
[[ "$1" == show && "$2" == -- ]]
case "$3" in
  example/service/credential) printf '%s' '{"email":"editor@example.org","password":"synthetic-test-password"}' ;;
  example/service/appcheck) printf '%s\\n' '${appCheckDebugToken}' ;;
  *) exit 8 ;;
esac
`, { mode: 0o755 });
      await writeFile(join(directory, "node"), `#!/usr/bin/env bash
set -euo pipefail
[[ "$(cat <&3)" == '{"email":"editor@example.org","password":"synthetic-test-password"}' ]]
if [[ -n "\${CMS_DEBUG_BROWSER_APPCHECK_REF:-}" ]]; then
  [[ "$(cat <&4)" == '${appCheckDebugToken}' ]]
  printf 'token pipe\\n'
else
  [[ ! -e /dev/fd/4 ]]
  printf 'no token pipe\\n'
fi
`, { mode: 0o755 });
      const run = extra => spawnSync("bash", ["scripts/cms-debug-browser.sh"], {
        cwd: fileURLToPath(new URL("../../", import.meta.url)), input: "", encoding: "utf8",
        env: { PATH: `${directory}:/usr/bin:/bin`, CMS_DEBUG_BROWSER_CREDENTIAL_REF: "example/service/credential", ...extra },
      });
      const withToken = run({ CMS_DEBUG_BROWSER_APPCHECK_REF: "example/service/appcheck" });
      expect(withToken.status, withToken.stderr).toBe(0);
      expect(withToken.stdout).toBe("token pipe\n");
      for (const extra of [{}, { CMS_DEBUG_BROWSER_APPCHECK_REF: "" }, { CMS_DEBUG_BROWSER_APPCHECK_REF: "REPLACE_ME" }]) {
        const without = run(extra);
        expect(without.status, without.stderr).toBe(0);
        expect(without.stdout).toBe("no token pipe\n");
      }
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
});

describe("CMS debug browser target", () => {
  it("selects production by default and development only with a checked dev Admin origin", async () => {
    await expect(resolveBrowserTarget({})).resolves.toEqual(
      { target: "production", adminOrigin: "https://admin.njpbs.org", accessOrigins: [], access: false });
    await expect(resolveBrowserTarget({ CMS_DEBUG_BROWSER_TARGET: "production", CMS_DEV_ADMIN_ORIGIN: devAdmin, CMS_DEV_MEDIA_ORIGIN: devMedia }))
      .resolves.toEqual({ target: "production", adminOrigin: "https://admin.njpbs.org", accessOrigins: [], access: false });
    await expect(resolveBrowserTarget({ CMS_DEBUG_BROWSER_TARGET: "development", CMS_DEV_ADMIN_ORIGIN: devAdmin }))
      .resolves.toEqual({ target: "development", adminOrigin: devAdmin, accessOrigins: [devAdmin], access: true });
    await expect(resolveBrowserTarget({ CMS_DEBUG_BROWSER_TARGET: "development", CMS_DEV_ADMIN_ORIGIN: devAdmin, CMS_DEV_PUBLIC_ORIGIN: devPublic }))
      .resolves.toEqual({ target: "development", adminOrigin: devAdmin, accessOrigins: [devAdmin, devPublic], access: true });
    await expect(resolveBrowserTarget({ CMS_DEBUG_BROWSER_TARGET: "development", CMS_DEV_ADMIN_ORIGIN: devAdmin, CMS_DEV_PUBLIC_ORIGIN: devPublic, CMS_DEV_MEDIA_ORIGIN: devMedia }))
      .resolves.toEqual({ target: "development", adminOrigin: devAdmin, accessOrigins: [devAdmin, devPublic, devMedia], access: true });
    for (const env of [
      { CMS_DEBUG_BROWSER_TARGET: "staging", CMS_DEV_ADMIN_ORIGIN: devAdmin },
      { CMS_DEBUG_BROWSER_TARGET: "development" },
      { CMS_DEBUG_BROWSER_TARGET: "development", CMS_DEV_ADMIN_ORIGIN: "https://dev-admin.example.org" },
      { CMS_DEBUG_BROWSER_TARGET: "development", CMS_DEV_ADMIN_ORIGIN: `${devAdmin}/path` },
      { CMS_DEBUG_BROWSER_TARGET: "development", CMS_DEV_ADMIN_ORIGIN: "http://dev-admin.njpbs-fixture.test" },
      { CMS_DEBUG_BROWSER_TARGET: "development", CMS_DEV_ADMIN_ORIGIN: "https://admin.njpbs.org" },
      // The Access token never reaches the production public site (#1152).
      { CMS_DEBUG_BROWSER_TARGET: "development", CMS_DEV_ADMIN_ORIGIN: devAdmin, CMS_DEV_PUBLIC_ORIGIN: "https://www.njpbs.org" },
      { CMS_DEBUG_BROWSER_TARGET: "development", CMS_DEV_ADMIN_ORIGIN: devAdmin, CMS_DEV_PUBLIC_ORIGIN: "https://njpbs.org" },
      { CMS_DEBUG_BROWSER_TARGET: "development", CMS_DEV_ADMIN_ORIGIN: devAdmin, CMS_DEV_PUBLIC_ORIGIN: `${devPublic}/path` },
      // Nor the production media host (#619), and production never gets a dev media origin.
      { CMS_DEBUG_BROWSER_TARGET: "development", CMS_DEV_ADMIN_ORIGIN: devAdmin, CMS_DEV_MEDIA_ORIGIN: "https://media.njpbs.org" },
      { CMS_DEBUG_BROWSER_TARGET: "development", CMS_DEV_ADMIN_ORIGIN: devAdmin, CMS_DEV_MEDIA_ORIGIN: devAdmin },
    ]) {
      await expect(resolveBrowserTarget(env)).rejects.toThrow("invalid_target");
    }
  });

  it("signs in to the selected origin and routes its Access headers before the first page", async () => {
    const fake = fakeBrowser(devAdmin);
    const session = await openAuthenticatedCmsBrowser({
      ...fake, credential, appCheckDebugToken, adminOrigin: devAdmin, accessHeaders });
    expect(fake.page.goto).toHaveBeenCalledWith(`${devAdmin}/`, expect.anything());
    expect(fake.context.route).toHaveBeenCalledTimes(1);
    expect(fake.context.route.mock.invocationCallOrder[0])
      .toBeLessThan(fake.context.newPage.mock.invocationCallOrder[0]);
    const [match] = fake.context.route.mock.calls[0];
    expect(match(new URL(`${devAdmin}/posts`))).toBe(true);
    for (const other of ["https://admin.njpbs.org/", "https://identitytoolkit.googleapis.com/", `${devAdmin}.evil.test/`]) {
      expect(match(new URL(other))).toBe(false);
    }
    expect(fake.context.addInitScript.mock.calls[0][1]).toEqual({ origin: devAdmin, token: appCheckDebugToken });
    await session.browser.close();
  });

  it("routes the Access headers to the dev public origin as well, one route per origin (#1152)", async () => {
    const fake = fakeBrowser(devAdmin);
    const session = await openAuthenticatedCmsBrowser({
      ...fake, credential, adminOrigin: devAdmin, accessOrigins: [devAdmin, devPublic], accessHeaders });
    expect(fake.context.route).toHaveBeenCalledTimes(2);
    const [admin, site] = fake.context.route.mock.calls.map(([match]) => match);
    expect(admin(new URL(`${devAdmin}/posts`))).toBe(true);
    expect(site(new URL(`${devPublic}/_publication.json`))).toBe(true);
    for (const match of [admin, site]) {
      for (const other of ["https://www.njpbs.org/_publication.json", "https://admin.njpbs.org/", `${devPublic}.evil.test/`]) {
        expect(match(new URL(other))).toBe(false);
      }
    }
    await session.browser.close();
  });

  it("refuses a sign-in that ends outside the selected origin", async () => {
    const fake = fakeBrowser("https://admin.njpbs.org");
    await expect(openAuthenticatedCmsBrowser({ ...fake, credential, adminOrigin: devAdmin, accessHeaders }))
      .rejects.toThrow("browser_sign_in_failed");
    expect(fake.browser.close).toHaveBeenCalled();
  });

  it("routes nothing for production", async () => {
    const fake = fakeBrowser();
    const session = await openAuthenticatedCmsBrowser({ ...fake, credential });
    expect(fake.context.route).not.toHaveBeenCalled();
    await session.browser.close();
  });

  it("asks MCP to redact the Access service token and reports the target only", async () => {
    const fake = fakeBrowser(devAdmin);
    const signals = new EventEmitter();
    const connection = { connect: vi.fn(async () => {}), close: vi.fn(async () => {}) };
    const createConnection = vi.fn(async () => connection);
    const reports = [];
    await serveDebugBrowser({
      ...fake, credential, accessHeaders, target: { target: "development", adminOrigin: devAdmin },
      signals, input: new EventEmitter(), createConnection, createTransport: () => ({ send: vi.fn() }),
      onReady: (report) => { reports.push(report); signals.emit("SIGTERM"); },
    });
    expect(createConnection.mock.calls[0][0].secrets).toEqual({
      CF_ACCESS_CLIENT_ID: "fixture.access", CF_ACCESS_CLIENT_SECRET: "synthetic-access-secret" });
    expect(reports).toMatchObject([{ ready: true, target: "development", appCheck: "browser" }]);
    expect(JSON.stringify(reports)).not.toContain("synthetic-access-secret");
  });
});

describe("CMS debug browser entry point", () => {
  // The development target loads its Access route while the entry module's top-level
  // await is still pending, so a module that imports the entry back would never settle.
  it("installs the development Access route when started as the entry module", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cms-browser-entry-"));
    const fds = [];
    try {
      const preload = join(directory, "playwright-stub.cjs");
      await writeFile(preload, `const Module = require("node:module");
const load = Module._load;
Module._load = function (request, ...rest) {
  if (request !== "@playwright/test") return load.call(this, request, ...rest);
  const { EventEmitter } = require("node:events");
  const browser = Object.assign(new EventEmitter(), {
    version: () => "156.0.8078.73",
    newBrowserCDPSession: async () => ({ send: async () => ({ arguments: ["chrome"] }), detach: async () => {} }),
    close: async () => {},
    newContext: async () => ({
      route: async (match) => { process.stderr.write("routed:" + match(new URL(process.env.CMS_DEV_ADMIN_ORIGIN + "/x")) + "\\n"); },
      addInitScript: async () => {},
      newPage: async () => ({ setDefaultTimeout() {}, goto: async () => { throw new Error("stop after route"); } }),
    }),
  });
  return { chromium: { launch: async () => browser } };
};
`);
      const write = async (name, text) => {
        const file = join(directory, name);
        await writeFile(file, text);
        const fd = fs.openSync(file, "r");
        fds.push(fd);
        return fd;
      };
      const credentialFd = await write("credential", '{"email":"editor@example.org","password":"synthetic-test-password"}');
      const accessFd = await write("access", '{"CF-Access-Client-Id":"fixture.access","CF-Access-Client-Secret":"synthetic"}');
      const result = spawnSync(process.execPath, ["--require", preload, "scripts/cms-debug-browser.mjs"], {
        cwd: fileURLToPath(new URL("../../", import.meta.url)), encoding: "utf8", timeout: 20_000,
        stdio: ["pipe", "pipe", "pipe", credentialFd, "ignore", accessFd],
        env: { PATH: process.env.PATH, CMS_DEBUG_BROWSER_TARGET: "development",
          CMS_DEV_ADMIN_ORIGIN: "https://dev-admin.njpbs-fixture.test" },
      });
      expect(result.status, result.stderr).toBe(1);
      expect(result.stderr).toContain("routed:true");
      expect(result.stderr.trim().split("\n").at(-1)).toBe('{"ready":false,"error":"browser_sign_in_failed","cause":"Error"}');
      expect(result.stderr).not.toContain("synthetic");
    } finally {
      for (const fd of fds) fs.closeSync(fd);
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe("browser launcher target", () => {
  it("opens the Access pipe for development only and refuses a mismatched or unknown target", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cms-browser-target-"));
    try {
      await writeFile(join(directory, "pass"), `#!/usr/bin/env bash
set -euo pipefail
[[ "$1" == show && "$2" == -- ]]
case "$3" in
  example/service/credential) printf '%s' '{"email":"editor@example.org","password":"synthetic-test-password"}' ;;
  example/service/access) printf '%s' '{"CF-Access-Client-Id":"fixture.access","CF-Access-Client-Secret":"synthetic"}' ;;
  *) exit 8 ;;
esac
`, { mode: 0o755 });
      await writeFile(join(directory, "node"), `#!/usr/bin/env bash
set -euo pipefail
[[ "$(cat <&3)" == '{"email":"editor@example.org","password":"synthetic-test-password"}' ]]
if [[ -e /dev/fd/5 ]]; then
  [[ "$(cat <&5)" == '{"CF-Access-Client-Id":"fixture.access","CF-Access-Client-Secret":"synthetic"}' ]]
  printf '%s access pipe\\n' "$CMS_DEBUG_BROWSER_TARGET"
else
  printf '%s no access pipe\\n' "$CMS_DEBUG_BROWSER_TARGET"
fi
`, { mode: 0o755 });
      const run = extra => spawnSync("bash", ["scripts/cms-debug-browser.sh"], {
        cwd: fileURLToPath(new URL("../../", import.meta.url)), input: "", encoding: "utf8",
        env: { PATH: `${directory}:/usr/bin:/bin`, CMS_DEBUG_BROWSER_CREDENTIAL_REF: "example/service/credential", ...extra },
      });
      const development = run({ CMS_DEBUG_BROWSER_TARGET: "development", CMS_DEBUG_BROWSER_ACCESS_REF: "example/service/access" });
      expect(development.status, development.stderr).toBe(0);
      expect(development.stdout).toBe("development access pipe\n");
      for (const extra of [{}, { CMS_DEBUG_BROWSER_TARGET: "production" }, { CMS_DEBUG_BROWSER_ACCESS_REF: "REPLACE_ME" }]) {
        const production = run(extra);
        expect(production.status, production.stderr).toBe(0);
        expect(production.stdout).toBe("production no access pipe\n");
      }
      for (const [extra, message] of [
        [{ CMS_DEBUG_BROWSER_TARGET: "development" }, /Configure CMS_DEBUG_BROWSER_ACCESS_REF/],
        [{ CMS_DEBUG_BROWSER_ACCESS_REF: "example/service/access" }, /development target only/],
        [{ CMS_DEBUG_BROWSER_TARGET: "staging" }, /production or development/],
      ]) {
        const refused = run(extra);
        expect(refused.status).toBe(1);
        expect(refused.stdout).toBe("");
        expect(refused.stderr).toMatch(message);
      }
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
});

describe("served MCP output", () => {
  it("redacts credentials in messages and in written text files", async () => {
    const fake = fakeBrowser();
    const signals = new EventEmitter();
    const sent = [];
    const transport = { send: vi.fn(async (message) => { sent.push(message); }) };
    const directory = await mkdtemp(join(tmpdir(), "cms-browser-redact-"));
    const logFile = join(directory, "console.log");
    const binary = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x74, 0x6f, 0x6b, 0x65, 0x6e]);
    const connection = {
      connect: vi.fn(async (served) => {
        await fs.promises.appendFile(join(directory, "trace.network"),
          Buffer.from('{"name":"refresh_token","value":"fake-trace-value"}'));
        await fs.promises.writeFile(join(directory, "frame.png"), binary);
        // Playwright MCP writes its files through the fs module object, as here.
        await fs.promises.writeFile(logFile, "refresh with token=fake-logged-value\nrefresh_token=fake-form-value&grant_type=refresh_token");
        await served.send({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: [
          "#2 [POST] https://cms.example.org/api/read?token=fake-query-value&view=1",
          "  Request headers",
          "    authorization: Bearer fake-bearer-value",
          "    cookie: session=fake-cookie-value",
          "    x-firebase-appcheck: fake-appcheck-value",
          "    content-type: application/json",
          "  Response headers",
          "    set-cookie: sid=fake-set-cookie-value; HttpOnly",
          '{"idToken":"eyJmYWtl.eyJ2YWx1ZQ.c2ln","note":"kept"}',
          JSON.stringify(JSON.stringify({ stsTokenManager: { refreshToken: "fake-stored-value" } })),
          JSON.stringify(JSON.stringify({ payload: JSON.stringify({ url: "https://cms.example.org/?token=fake-url-value",
            refreshToken: "fake-nested-value" }), note: "kept" })),
          JSON.stringify({ password: 'prefix"fake-quoted-value', note: "kept" }),
          "[LOG] refreshToken: fake-labelled-value @ https://cms.example.org/app.js:3",
          'retry with token="fake-log-quoted-value"',
          "GET https://cms.example.org/a?password=prefix\\fake-tail-value&v=1",
          '{"k":"refreshToken","v":{"s":"fake-protocol-value"}},{"k":"uid","v":{"s":"kept-uid"}}',
          '{"pairingCode":"fake-pairing-value","status":"ok"}',
          "verify at https://cms.example.org/pair?code=fake-code-value&x=1",
          '{"code":"session_expired"}',
          '{"code":"FAKE-ENROLL","name":"code","value":"FAKE-HAR-CODE"}',
          '{"code":"fakelowercode","name":"code","value":"fakelowerhar"}',
          "GET https://cms.example.org/pair?x=1&%63ode=FAKE-ENCODED",
          '{"name":"refresh_token","value":"fake-har-value"},{"name":"grant_type","value":"refresh_token"}',
        ].join("\n") }] } });
      }),
      close: vi.fn(async () => {}),
    };
    try {
      await serveDebugBrowser({
        ...fake, credential, signals, input: new EventEmitter(),
        createConnection: vi.fn(async () => connection),
        createTransport: () => transport,
        onReady: () => signals.emit("SIGTERM"),
      });
      const text = sent[0].result.content[0].text;
      const written = await readFile(logFile, "utf8");
      expect(text).not.toMatch(/fake-|FAKE-|fakelower|eyJ/);
      expect(written).not.toContain("fake-");
      expect(written).toBe("refresh with token=[redacted]\nrefresh_token=[redacted]&grant_type=refresh_token");
      for (const line of ["/api/read?token=[redacted]&view=1", "authorization: [redacted]", "cookie: [redacted]",
        "x-firebase-appcheck: [redacted]", "set-cookie: [redacted]", "content-type: application/json",
        '"note":"kept"', '\\"stsTokenManager\\":\\"[redacted]\\"', "[LOG] refreshToken: [redacted]",
        "retry with token=[redacted]", "a?password=[redacted]&v=1", '{"k":"uid","v":{"s":"kept-uid"}}',
        '{"pairingCode":"[redacted]","status":"ok"}', "pair?code=[redacted]&x=1", '{"code":"session_expired"}', '{"code":"[redacted]","name":"code","value":"[redacted]"}',
        "&%63ode=[redacted]", '{"name":"grant_type","value":"refresh_token"}']) {
        expect(text).toContain(line);
      }
      // Trace files arrive as buffers: text is redacted, binary data is kept.
      expect(await readFile(join(directory, "trace.network"), "utf8"))
        .toBe('{"name":"refresh_token","value":"[redacted]"}');
      expect(await readFile(join(directory, "frame.png"))).toEqual(binary);
      // Writes are plain again after the session closes.
      await fs.promises.writeFile(logFile, "token=fixture");
      expect(await readFile(logFile, "utf8")).toBe("token=fixture");
    } finally {
      await rm(directory, { recursive: true });
    }
  });
});
