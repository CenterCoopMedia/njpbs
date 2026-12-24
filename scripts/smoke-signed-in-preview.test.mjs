import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import {
  abortCode,
  checkSignedInPreview,
  PREVIEW_HANG_BACKSTOP_MS,
  previewSmokeSettings,
  REFRESH_RETRY,
  retryPreviewRefresh,
  routePreviewSmokeAccess,
  STAGE_HANG_BACKSTOP_MS,
  waitForAdminFiles,
} from "./smoke-signed-in-preview.mjs";

const credential = { email: "preview@example.org", password: "fixture-password" };
const access = { "CF-Access-Client-Id": "preview.access", "CF-Access-Client-Secret": "fixture-secret" };
const target = { editor: "/content/post/smoke-fixture/edit", heading: "Private preview fixture" };
const env = {
  CMS_DEV_ADMIN_ORIGIN: "https://dev-admin.example.test",
  CMS_DEV_PREVIEW_ORIGIN: "https://dev-preview.example.test",
  CMS_PREVIEW_SMOKE_CREDENTIAL: JSON.stringify({ ...credential, adminAccess: access, previewAccess: access }),
  CMS_PREVIEW_SMOKE_TARGET: JSON.stringify(target),
};

test("sets distinct dev Access targets and keeps production on its fixed origins", () => {
  const dev = previewSmokeSettings("development", env);
  assert.deepEqual(dev.access, [
    [env.CMS_DEV_ADMIN_ORIGIN, access],
    [env.CMS_DEV_PREVIEW_ORIGIN, access],
  ]);
  const production = previewSmokeSettings("production", env);
  assert.equal(production.admin, "https://admin.njpbs.org");
  assert.equal(production.preview, "https://preview.njpbs.org");
  assert.deepEqual(production.access, []);
  assert.throws(() => previewSmokeSettings("development", { ...env, CMS_DEV_PREVIEW_ORIGIN: production.preview }));
  assert.throws(() =>
    previewSmokeSettings("development", { ...env, CMS_PREVIEW_SMOKE_CREDENTIAL: JSON.stringify(credential) }),
  );
  assert.throws(() =>
    previewSmokeSettings("production", {
      ...env,
      CMS_PREVIEW_SMOKE_TARGET: JSON.stringify({ ...target, editor: "/content/posts/smoke-fixture/edit" }),
    }),
  );
  assert.throws(() =>
    previewSmokeSettings("production", {
      ...env,
      CMS_PREVIEW_SMOKE_TARGET: JSON.stringify({
        ...target,
        editor: "//another.example.org/content/post/fixture/edit",
      }),
    }),
  );
});

test("adds Access headers on one origin and refuses to forward them on redirects", async () => {
  await routePreviewSmokeAccess(
    {
      async route(matches, handle) {
        assert.equal(matches(new URL("https://dev-preview.example.test/p/fixture/")), true);
        assert.equal(matches(new URL("https://dev-preview.example.test.other.example.org/p/fixture/")), false);
        const reply = {
          status: 302,
          async dispose() {
            reply.disposed = true;
          },
        };
        let forwarded;
        await handle({
          request: () => ({ headers: () => ({ origin: env.CMS_DEV_ADMIN_ORIGIN }) }),
          async fetch(options) {
            forwarded = options;
            return reply;
          },
          async fulfill(options) {
            assert.equal(options.response, reply);
          },
          async abort() {
            assert.fail("The redirect must be returned to the browser");
          },
        });
        assert.deepEqual(forwarded, { headers: { origin: env.CMS_DEV_ADMIN_ORIGIN, ...access }, maxRedirects: 0 });
        assert.equal(reply.disposed, true);
      },
    },
    env.CMS_DEV_PREVIEW_ORIGIN,
    access,
  );
});

function fixtureBrowser(
  settings,
  {
    sessionStatus = 204,
    documentStatus = 200,
    headingVisible = true,
    sessionFailure,
    noDocument = false,
    progress = "building",
    later,
    job,
    jobStatus = 200,
    hasProgress = true,
    noPopup = false,
    editorAlert = false,
    refreshAlert = false,
    signInStatus,
    signInFailure,
    editorError,
    documentFailure,
    stalled = false,
    disabledReason,
    archived = false,
    locked = false,
    // What the takeover button does: null shows none, "works" opens the editor, "stays" leaves the lock message.
    takeover = null,
    takeovers = [],
    lockedAfterPreview = false,
    tabClosed = false,
    tabNoise = 0,
    browserExit = false,
    authScreen,
    signInAlert,
    adminLoadFailure = false,
    editorLoadFailure,
    scriptError = false,
    stuckOn,
  } = {},
) {
  const context = new EventEmitter();
  const page = new EventEmitter();
  const frame = { url: () => popupUrl };
  const artifact = `${settings.preview}/p/abcdefghijklmnopqrst/smoke-fixture/`;
  const staffSession = `${settings.preview}/__cms-session`;
  // Like Playwright with its clock off: a wait for something that never comes never ends.
  const wait = (emitter, event, predicate) =>
    new Promise((resolve) => {
      const receive = (value) => {
        if (predicate && !predicate(value)) return;
        emitter.off(event, receive);
        resolve(value);
      };
      emitter.on(event, receive);
    });
  let popupUrl = "about:blank";
  const popup = Object.assign(new EventEmitter(), {
    setDefaultTimeout(value) {
      assert.equal(value, 0);
    },
    mainFrame: () => frame,
    url: () => popupUrl,
    locator(selector) {
      assert.equal(selector, "main.cms-preview-progress");
      // data-state folds each failure into "error", as Admin writes it.
      const folded = ["refresh-failed", "session-slow", "updating"].includes(progress) ? "error" : progress;
      const node = { getAttribute: (name) => (name === "data-progress" ? (hasProgress ? progress : null) : folded) };
      return { evaluateAll: async (read) => read([node]) };
    },
    // A stalled stylesheet or image holds the document's load states open.
    waitForLoadState: (state) => {
      assert.equal(state, "domcontentloaded");
      return stalled ? new Promise(() => {}) : Promise.resolve();
    },
    async waitForURL(matches, options) {
      assert.equal(matches(new URL(artifact)), true);
      assert.deepEqual(options, { waitUntil: "commit" });
    },
    getByRole(role, options) {
      assert.equal(role, "heading");
      assert.equal(options.name, settings.heading);
      assert.equal(options.exact, true);
      return {
        first: () => ({ waitFor: () => (headingVisible ? Promise.resolve() : new Promise(() => {})) }),
        count: async () => (headingVisible ? 1 : 0),
      };
    },
  });
  const response = (url, status, method, navigation) => ({
    url: () => url,
    status: () => status,
    frame: () => frame,
    request: () => ({
      url: () => url,
      method: () => method,
      isNavigationRequest: () => navigation,
      resourceType: () => (navigation ? "document" : "fetch"),
    }),
  });

  let location;
  let password = "";
  // Admin replaces the sign-in screen only after the click; a page that fails to load never shows the form.
  let submitted;
  const clicked = new Promise((resolve) => {
    submitted = resolve;
  });
  let freed;
  const open = new Promise((resolve) => {
    freed = resolve;
  });
  const never = () => new Promise(() => {});
  let heading = null;
  const first = (nodes) => ({ evaluateAll: async (read) => read(nodes()) });
  const shown = () => (heading ? [{ textContent: heading }] : []);
  const alerts = () => (heading && signInAlert ? [{ textContent: signInAlert }] : []);
  Object.assign(page, {
    url: () => location,
    async goto(url) {
      location = url;
      if (editorLoadFailure && url === `${settings.admin}${settings.editor}`) {
        const asset = `${settings.admin}/assets/EditorWorkspace-abc.js`;
        const { status, failed } = editorLoadFailure;
        if (status)
          page.emit("response", { url: () => asset, status: () => status, request: () => ({ method: () => "GET" }) });
        page.emit("requestfailed", {
          url: () => asset,
          method: () => "GET",
          resourceType: () => "script",
          failure: () => ({ errorText: failed }),
        });
      }
      // Admin's module scripts load and run before domcontentloaded, so goto returns after their failures.
      if (adminLoadFailure === "status")
        page.emit("response", {
          url: () => `${settings.admin}/assets/index-abc.js`,
          status: () => 404,
          request: () => ({ method: () => "GET" }),
        });
      if (adminLoadFailure)
        page.emit("requestfailed", {
          url: () => (adminLoadFailure === "document" ? `${settings.admin}/` : `${settings.admin}/assets/index-abc.js`),
          method: () => "GET",
          resourceType: () => (adminLoadFailure === "document" ? "document" : "script"),
          failure: () => ({
            errorText: adminLoadFailure === "status" ? "net::ERR_ABORTED" : "net::ERR_TIMED_OUT",
          }),
        });
      // Playwright rejects goto when the document itself fails.
      if (adminLoadFailure === "document") throw new Error("page.goto: net::ERR_TIMED_OUT");
      if (scriptError) page.emit("pageerror", new TypeError("x is undefined"));
      return { status: () => 200 };
    },
    waitForResponse: (predicate) => wait(page, "response", predicate),
    // The lock message class from the dev editor, Nov. 26, 2026.
    setDefaultTimeout(value) {
      assert.equal(value, 0);
    },
    locator: (selector) =>
      selector === "main.auth-screen"
        ? {
            getByRole: (role) => (
              assert.equal(role, "alert"),
              {
                first: () => ({
                  waitFor: () =>
                    signInAlert
                      ? clicked.then(() => {
                          heading = "Sign in to Boardwalk";
                        })
                      : never(),
                }),
              }
            ),
          }
        : selector === "main.auth-screen h1"
          ? {
              ...first(shown),
              filter({ hasNotText }) {
                assert.equal(
                  hasNotText.test("Sign in to Boardwalk") && hasNotText.test("Preparing your workspace"),
                  true,
                );
                return {
                  first: () => ({
                    waitFor: () =>
                      authScreen
                        ? clicked.then(() => {
                            heading = authScreen;
                          })
                        : never(),
                  }),
                };
              },
            }
          : selector === "h1"
            ? first(shown)
            : selector === "body"
              ? {
                  async ariaSnapshot() {
                    assert.equal(password, "");
                  },
                }
              : selector.includes(".editor-lock-message-readonly")
                ? {
                    getByRole: (role, { name }) => ({
                      count: async () => Number(role === "button" && name === "Take over editing" && takeover !== null),
                      async click() {
                        takeovers.push(takeover);
                        if (takeover !== "works") return;
                        locked = false;
                        freed();
                      },
                    }),
                    first: () => ({
                      waitFor: ({ state }) =>
                        state === "hidden"
                          ? locked
                            ? Promise.reject(new Error("timeout"))
                            : Promise.resolve()
                          : locked
                            ? Promise.resolve()
                            : lockedAfterPreview
                              ? new Promise((resolve) => setTimeout(resolve, 5))
                              : new Promise(() => {}),
                    }),
                  }
                : {
                    getByRole: () => ({
                      async click() {
                        assert.equal(password, credential.password);
                        if (stuckOn) heading = stuckOn;
                        submitted();
                        if (signInFailure)
                          page.emit("requestfailed", {
                            url: () => "https://identity.example.test/v1/accounts:signInWithPassword",
                            method: () => "POST",
                            resourceType: () => "fetch",
                            failure: () => ({ errorText: signInFailure }),
                          });
                        if (signInStatus)
                          page.emit(
                            "response",
                            response(
                              "https://identity.example.test/v1/accounts:signInWithPassword",
                              signInStatus,
                              "POST",
                              false,
                            ),
                          );
                      },
                    }),
                  },
    getByLabel: (label) =>
      label === "Email"
        ? { async fill() {} }
        : {
            waitFor: () => (adminLoadFailure || scriptError ? never() : Promise.resolve()),
            async elementHandle() {
              return {
                async fill(value) {
                  password = value;
                },
                async evaluate() {
                  return true;
                },
                async dispose() {},
              };
            },
          },
    getByText: (pattern) => ({
      first: () => ({
        waitFor: () =>
          editorError && (pattern === editorError || pattern.test?.(editorError))
            ? Promise.resolve()
            : new Promise(() => {}),
      }),
    }),
    getByRole: (role, options) =>
      role === "group"
        ? {
            evaluateAll: async (read) =>
              read(disabledReason ? [{ getAttribute: () => `Preview unavailable: ${disabledReason}` }] : []),
          }
        : role === "alert"
          ? {
              ...first(alerts),
              filter({ hasText }) {
                if (
                  hasText.test("Previews are refreshing after a recent publish. Try again in a minute.") &&
                  !hasText.test("Allow pop-ups for this CMS")
                ) {
                  // The editor commits its text a moment after the stop; without it the bounded wait ends.
                  return {
                    first: () => ({
                      waitFor: async ({ timeout }) => {
                        assert.equal(timeout, 5_000);
                        if (!refreshAlert) throw new Error("Timeout");
                        await new Promise((resolve) => setTimeout(resolve, 20));
                      },
                    }),
                  };
                }
                assert.equal(
                  hasText.test("Allow pop-ups for this CMS, then select Preview again. Your edits have not changed."),
                  true,
                );
                assert.equal(hasText.test("This draft has no preview yet."), false);
                return {
                  first: () => ({
                    waitFor: () =>
                      editorAlert ? new Promise((resolve) => setTimeout(resolve, 5)) : new Promise(() => {}),
                  }),
                };
              },
            }
          : pageButton(options.name),
  });
  const pageButton = (name) => ({
    isDisabled: async () => Boolean(disabledReason),
    // The dev editor for an archived post shows Save draft and Restore to draft and no Preview; a locked one shows neither.
    count: async () =>
      name === "Restore to draft" ? Number(archived) : name === "Preview" && (archived || locked) ? 0 : 1,
    waitFor: () =>
      ((signInStatus || signInFailure || authScreen || signInAlert || stuckOn) && name !== "Preview") ||
      (editorError && name === "Preview") ||
      (archived && name === "Preview")
        ? new Promise(() => {})
        : locked && (name === "Preview" || name === "Save draft")
          ? open
          : Promise.resolve(),
    async click() {
      assert.equal(name, "Preview");
      assert.equal(password, "");
      if (noPopup) return;
      context.emit("page", popup);
      if (browserExit) {
        // Chromium exiting closes Admin's page before it reports the disconnect.
        await new Promise((resolve) => setTimeout(resolve, 5));
        page.emit("close");
        setTimeout(() => browser.emit("disconnected"), 50);
        return;
      }
      if (tabClosed) {
        // Nov. 28, 2026 production run: the tab closed before its document request; what it saw first is the receipt.
        // The smoke attaches its tab listeners on the next tick after the tab opens.
        await new Promise((resolve) => setTimeout(resolve, 5));
        popup.emit("framenavigated", frame);
        popup.emit("console", { type: () => "error" });
        popup.emit("console", { type: () => "log" });
        popup.emit("pageerror", Object.assign(new TypeError("Draft title at /x"), {}));
        popup.emit("requestfailed", {
          url: () => "https://secret.example/?token=x",
          failure: () => ({ errorText: "net::ERR_ABORTED" }),
        });
        for (let warning = 0; warning < tabNoise; warning += 1) popup.emit("console", { type: () => "warning" });
        popup.emit("close");
        return;
      }
      if (sessionFailure)
        page.emit("requestfailed", {
          url: () => staffSession,
          method: () => "POST",
          failure: () => ({ errorText: sessionFailure }),
        });
      else page.emit("response", response(staffSession, sessionStatus, "POST", false));
      // Admin can move the tab after the smoke has already seen a refused session.
      if (later)
        setTimeout(() => {
          if (later.url) popupUrl = later.url;
          if (later.progress) progress = later.progress;
        }, 300);
      if (job) {
        const reply = response("https://dev-cms-api.example.test/cmsPreviewStatus", jobStatus, "POST", false);
        page.emit("response", { ...reply, json: async () => job });
      }
      if (documentFailure) {
        context.emit("requestfailed", {
          url: () => artifact,
          isNavigationRequest: () => true,
          resourceType: () => "document",
          failure: () => ({ errorText: documentFailure }),
        });
        return;
      }
      if (noDocument) return;
      popupUrl = artifact;
      context.emit("response", response(artifact, documentStatus, "GET", true));
      if (documentStatus !== 200) context.emit("response", response(artifact, 200, "GET", true));
    },
  });
  Object.assign(context, {
    closed: 0,
    close: async () => {
      context.closed += 1;
    },
    newPage: async () => page,
    waitForEvent: (event, options) => {
      assert.equal(options.timeout, 0);
      return wait(context, event, options.predicate);
    },
  });
  const browser = Object.assign(new EventEmitter(), { context, newContext: async () => context });
  return browser;
}

// Every failure receipt after the tab opens carries its history. Event times vary; each is a whole millisecond count.
const OPENED = [{ event: "opened" }];
const untimed = (receipt) =>
  receipt.tab
    ? {
        ...receipt,
        tab: receipt.tab.map(({ ms, ...event }) => (assert.equal(Number.isInteger(ms) && ms >= 0, true), event)),
      }
    : receipt;

test("requires staff session, first private document response and fixture heading", async () => {
  const settings = previewSmokeSettings("production", env);
  const atArtifact = { place: "preview", progress: null };
  const browser = fixtureBrowser(settings);
  assert.deepEqual(await checkSignedInPreview(browser, settings), { ok: true, code: "signed_in_private_preview" });
  // Each try ends its own editor session, so a later try is not locked out of the record.
  assert.equal(browser.context.closed, 1);
  for (const [input, receipt] of [
    [
      { sessionStatus: 403 },
      {
        code: "preview_session_failed",
        missing: [],
        session: { status: 403 },
        job: null,
        document: { status: 200 },
        popup: atArtifact,
        tab: OPENED,
      },
    ],
    [
      { documentStatus: 302 },
      {
        code: "preview_document_failed",
        missing: [],
        session: { status: 204 },
        job: null,
        document: { status: 302 },
        popup: atArtifact,
        tab: OPENED,
      },
    ],
    [
      { headingVisible: false },
      {
        code: "preview_heading_missing",
        missing: [],
        session: { status: 204 },
        job: null,
        document: { status: 200 },
        popup: atArtifact,
        tab: OPENED,
      },
    ],
  ]) {
    assert.deepEqual(untimed(await checkSignedInPreview(fixtureBrowser(settings, input), settings)), {
      ok: false,
      ...receipt,
    });
  }
});

test("ends on a refused sign-in and an editor that cannot load its record", async () => {
  const settings = previewSmokeSettings("production", env);
  // The receipt names the refusal: the sign-in service's status, or the browser's network failure.
  assert.deepEqual(await checkSignedInPreview(fixtureBrowser(settings, { signInStatus: 400 }), settings), {
    ok: false,
    code: "staff_sign_in_failed",
    signIn: { status: 400 },
  });
  assert.deepEqual(
    await checkSignedInPreview(fixtureBrowser(settings, { signInFailure: "net::ERR_CONNECTION_RESET" }), settings),
    { ok: false, code: "staff_sign_in_failed", signIn: { failed: "net::ERR_CONNECTION_RESET" } },
  );
  // Admin's document failing ends the page load before sign-in; the receipt names it and no path.
  assert.deepEqual(await checkSignedInPreview(fixtureBrowser(settings, { adminLoadFailure: "document" }), settings), {
    ok: false,
    code: "admin_unavailable",
    reason: "admin_load_failed",
    request: { type: "document", failed: "net::ERR_TIMED_OUT" },
  });
  for (const editorError of [
    "You do not have permission to edit this record.",
    "Deleted records cannot be edited here.",
  ]) {
    assert.deepEqual(await checkSignedInPreview(fixtureBrowser(settings, { editorError }), settings), {
      ok: false,
      code: "editor_unavailable",
    });
  }
});

test("ends the editor wait on a failed Admin file or an Admin error screen", async () => {
  // Dec. 23, 2026: a dev release smoke waited 31 minutes in editor_unavailable with nothing to name (#1722).
  const settings = previewSmokeSettings("production", env);
  const file = { type: "script", asset: "EditorWorkspace-abc.js" };
  for (const [input, receipt] of [
    [
      { editorLoadFailure: { status: 404, failed: "net::ERR_ABORTED" } },
      { reason: "admin_load_failed", request: { ...file, status: 404, failed: "net::ERR_ABORTED" } },
    ],
    [
      { editorLoadFailure: { failed: "net::ERR_TIMED_OUT" } },
      { reason: "admin_load_failed", request: { ...file, failed: "net::ERR_TIMED_OUT" } },
    ],
    [{ editorError: "Boardwalk was updated" }, { reason: "error_screen", screen: "Boardwalk was updated" }],
  ]) {
    assert.deepEqual(await checkSignedInPreview(fixtureBrowser(settings, input), settings), {
      ok: false,
      code: "editor_unavailable",
      ...receipt,
    });
  }
  // The browser cancels the previous screen's requests on the way to the editor. That is not a failed load.
  const cancelled = fixtureBrowser(settings, { editorLoadFailure: { failed: "net::ERR_ABORTED" } });
  assert.equal((await checkSignedInPreview(cancelled, settings)).ok, true);
});

test("ends the sign-in wait on what Admin shows instead of the workspace", async () => {
  // Dec. 1, 2026: a dev release smoke waited 31 minutes in staff_sign_in_failed with nothing to name.
  // Screens and messages from App.tsx (SignedOutView, ErrorView, UnverifiableAccountView, accountActionError).
  const settings = previewSmokeSettings("production", env);
  const network = "Account action failedCheck your internet connection, then try again.";
  for (const [input, receipt] of [
    // Dec. 17, 2026: production run 50190301799 stopped here, and the receipt could not say which request failed.
    [
      { adminLoadFailure: true },
      { reason: "admin_load_failed", request: { type: "script", asset: "index-abc.js", failed: "net::ERR_TIMED_OUT" } },
    ],
    // Dec. 23, 2026: a script that Admin's host answers with an error reads as a cancelled request (#1722).
    [
      { adminLoadFailure: "status" },
      {
        reason: "admin_load_failed",
        request: { type: "script", asset: "index-abc.js", status: 404, failed: "net::ERR_ABORTED" },
      },
    ],
    [{ scriptError: true }, { reason: "admin_script_error" }],
    [{ signInAlert: network }, { reason: "sign_in_alert", screen: "Sign in to Boardwalk", alert: network }],
    [{ authScreen: "We couldn't open the CMS" }, { reason: "account_error", screen: "We couldn't open the CMS" }],
    [
      { authScreen: "This account cannot be used" },
      { reason: "account_unverifiable", screen: "This account cannot be used" },
    ],
    [{ authScreen: "A screen added later" }, { reason: "unlisted", screen: "A screen added later" }],
  ]) {
    assert.deepEqual(await checkSignedInPreview(fixtureBrowser(settings, input), settings), {
      ok: false,
      code: "staff_sign_in_failed",
      ...receipt,
    });
  }
});

test("waits until the live Admin page, each script it names and each built file answer", async () => {
  const settings = previewSmokeSettings("development", env);
  const page =
    '<script type="module" crossorigin src="/assets/index-a.js"></script>' +
    '<link rel="modulepreload" crossorigin href="/assets/Primitives-b.js">' +
    '<link rel="stylesheet" crossorigin href="/assets/index-c.css">';
  const run = async (answer) => {
    let clock = 0;
    const asked = [];
    const result = await waitForAdminFiles(settings, {
      built: ["/assets/index-a.js", "/assets/EditorWorkspace-d.js", "/assets/index-c.css"],
      limitMs: 5_000,
      now: () => clock,
      sleep: async (ms) => void (clock += ms),
      note: () => {},
      request: async (url, { headers }) => {
        assert.deepEqual(headers, access);
        const { origin, pathname } = new URL(url);
        assert.equal(origin, settings.admin);
        asked.push(pathname);
        const [status, type] = answer(pathname, clock);
        return new Response(pathname === "/" ? page : "", { status, headers: { "content-type": type } });
      },
    });
    return { result, clock, asked: new Set(asked) };
  };
  const ready = (path) => [
    200,
    path === "/"
      ? "text/html; charset=utf-8"
      : path.endsWith(".css")
        ? "text/css; charset=utf-8"
        : "application/javascript",
  ];
  const late =
    (status, type, until, file = "/assets/Primitives-b.js") =>
    (path, clock) =>
      path === file && clock < until ? [status, type] : ready(path);

  assert.deepEqual(await run(ready), {
    result: null,
    clock: 0,
    asked: new Set([
      "/",
      "/assets/index-a.js",
      "/assets/Primitives-b.js",
      "/assets/EditorWorkspace-d.js",
      "/assets/index-c.css",
    ]),
  });
  const recovered = await run(late(404, "text/html", 3_000));
  assert.deepEqual([recovered.result, recovered.clock], [null, 3_000]);
  // A missing file can also answer 200 with the page itself. The browser does not run it.
  for (const [status, type] of [
    [404, "text/html"],
    [200, "text/html"],
  ]) {
    const { result, clock } = await run(late(status, type, Infinity));
    assert.deepEqual([result, clock], [{ asset: "Primitives-b.js", status }, 5_000]);
  }
  // A built file that the page does not name: Admin loads it when staff open the editor.
  assert.deepEqual((await run(late(404, "text/html", Infinity, "/assets/EditorWorkspace-d.js"))).result, {
    asset: "EditorWorkspace-d.js",
    status: 404,
  });
  // The page itself: an Access sign-in redirect is not Admin.
  assert.deepEqual((await run(() => [302, "text/html"])).result, { asset: "page", status: 302 });
});

test("names the sign-in screen in the minute note", async () => {
  const settings = previewSmokeSettings("production", env);
  const notes = [];
  // A workspace checklist that never finishes: only the backstop ends it, and the note and receipt name the screen.
  const browser = fixtureBrowser(settings, { stuckOn: "Preparing your workspace" });
  const result = await checkSignedInPreview(browser, settings, {
    stageMs: 80,
    noteMs: 20,
    note: (text) => notes.push(text),
  });
  assert.deepEqual(result, { ok: false, code: "staff_sign_in_failed", screen: "Preparing your workspace" });
  assert.equal(notes.includes('Still waiting: staff_sign_in_failed, {"screen":"Preparing your workspace"}'), true);
});

test("takes over its own record once when another session holds it", async () => {
  const settings = previewSmokeSettings("production", env);
  const takeovers = [];
  const notes = [];
  assert.deepEqual(
    await checkSignedInPreview(fixtureBrowser(settings, { locked: true, takeover: "works", takeovers }), settings, {
      stageMs: 1_000,
      previewMs: 1_000,
      note: (text) => notes.push(text),
    }),
    { ok: true, code: "signed_in_private_preview", takeover: true },
  );
  assert.deepEqual(takeovers, ["works"]);
  assert.deepEqual(notes, ["Another session holds the smoke record; taking it over"]);
  // Once the preview is open, a lock is someone who took the record back: the smoke does not take it again.
  const late = [];
  const result = await checkSignedInPreview(
    fixtureBrowser(settings, { lockedAfterPreview: true, noPopup: true, takeover: "works", takeovers: late }),
    settings,
    { stageMs: 1_000, previewMs: 1_000 },
  );
  assert.equal(result.code, "editor_locked");
  assert.deepEqual(late, []);
});

test("ends at once on a loaded editor with no Preview control", async () => {
  const settings = previewSmokeSettings("production", env);
  // The hang backstop would end these at 1 s; the receipt must come from the editor's own state first.
  const limits = { stageMs: 1_000 };
  assert.deepEqual(await checkSignedInPreview(fixtureBrowser(settings, { archived: true }), settings, limits), {
    ok: false,
    code: "no_preview_control",
    reason: "archived",
  });
  assert.deepEqual(await checkSignedInPreview(fixtureBrowser(settings, { locked: true }), settings, limits), {
    ok: false,
    code: "editor_locked",
  });
  // The takeover is tried once; a lock that stays ends the smoke.
  const takeovers = [];
  assert.deepEqual(
    await checkSignedInPreview(
      fixtureBrowser(settings, { locked: true, takeover: "stays", takeovers }),
      settings,
      limits,
    ),
    { ok: false, code: "editor_locked", takeover: true },
  );
  assert.deepEqual(takeovers, ["stays"]);
  // Taken after Preview appeared: the click never opens a tab, and the lock still ends the wait.
  assert.deepEqual(
    await checkSignedInPreview(fixtureBrowser(settings, { lockedAfterPreview: true, noPopup: true }), settings, {
      ...limits,
      previewMs: 1_000,
    }),
    {
      ok: false,
      code: "editor_locked",
      missing: ["popup", "session", "document"],
      session: null,
      job: null,
      document: null,
      popup: null,
    },
  );
});

test("names a disabled Preview control at once", async () => {
  const settings = previewSmokeSettings("production", env);
  for (const [disabledReason, reason] of [
    ["Wait for a saved page to load before previewing.", "page_not_saved"],
    ["Wait for a saved record to load before previewing.", "record_not_saved"],
    ["Your access does not allow saving these changes for preview.", "save_not_allowed"],
    ["Draft title at /x", "unlisted"],
  ]) {
    assert.deepEqual(await checkSignedInPreview(fixtureBrowser(settings, { disabledReason }), settings), {
      ok: false,
      code: "preview_control_disabled",
      reason,
    });
  }
});

test("names the missing wait and where the preview tab settled", async () => {
  const settings = previewSmokeSettings("production", env);
  // The fixture's waits never time out, so each case ends on its event or on the hang backstop given here.
  const check = async (input, limits) =>
    untimed(await checkSignedInPreview(fixtureBrowser(settings, input), settings, limits));
  const timeoutText = "Preview build did not finish within 45 minutes";
  // Only the hang backstop ends the wait while the job is still building.
  assert.deepEqual(await check({ noDocument: true, job: { status: "building" } }, { previewMs: 20 }), {
    ok: false,
    code: "private_preview_unavailable",
    missing: ["document"],
    session: { status: 204 },
    job: { status: "building" },
    document: null,
    popup: { place: "about:blank", progress: "building" },
    tab: OPENED,
  });
  // A long wait says what it waits for.
  const said = [];
  await check(
    { noDocument: true, job: { status: "building" } },
    { previewMs: 100, noteMs: 20, note: (text) => said.push(text) },
  );
  assert.match(said[0], /^Still waiting: private_preview_unavailable, \{.*"job":\{"status":"building"\}/);
  // A failed older job alone does not end the wait; Admin's terminal state does, and the receipt names the job error.
  assert.deepEqual(
    await check({
      noDocument: true,
      job: { status: "failed", error: timeoutText, previewUrl: null },
      progress: "waiting",
      later: { progress: "error" },
    }),
    {
      ok: false,
      code: "preview_admin_stopped",
      missing: ["document"],
      session: { status: 204 },
      job: { status: "failed", error: "preview_build_timeout" },
      document: null,
      popup: { place: "about:blank", progress: "error" },
      tab: OPENED,
    },
  );
  // The typed reason names a refresh.
  assert.deepEqual(
    (
      await check({
        noDocument: true,
        progress: "refresh-failed",
        job: {
          status: "failed",
          failureReason: "preview_context_refreshing",
          error: "Previews are refreshing after a recent publish. Try again in a minute.",
        },
      })
    ).job,
    { status: "failed", error: "preview_context_refreshing" },
  );
  assert.deepEqual(
    (await check({ noDocument: true, progress: "error", job: { status: "failed", error: "Preview build failed" } }))
      .job,
    { status: "failed", error: "preview_build_failed" },
  );
  assert.deepEqual(
    (
      await check({
        noDocument: true,
        progress: "updating",
        jobStatus: 503,
        job: { error: "Preview renderer is updating; try again shortly", code: "preview-renderer-updating" },
      })
    ).job,
    { http: 503, code: "preview-renderer-updating" },
  );
  // Admin stopping in the tab (for example while the renderer updates) also ends the wait.
  assert.deepEqual(await check({ noDocument: true, progress: "updating" }), {
    ok: false,
    code: "preview_admin_stopped",
    missing: ["document"],
    session: { status: 204 },
    job: null,
    document: null,
    popup: { place: "about:blank", progress: "updating" },
    tab: OPENED,
  });
  // An Admin build without data-progress still ends it through data-state.
  assert.deepEqual(
    (await check({ noDocument: true, hasProgress: false, progress: "updating" })).code,
    "preview_admin_stopped",
  );
  // A blocked popup leaves only the editor's own error.
  assert.deepEqual(await check({ noPopup: true, editorAlert: true }), {
    ok: false,
    code: "preview_admin_stopped",
    missing: ["popup", "session", "document"],
    session: null,
    job: null,
    document: null,
    popup: null,
  });
  // The editor's refresh text names the addressed operation's failure in the receipt.
  assert.equal((await check({ noPopup: true, editorAlert: true, refreshAlert: true })).alert, "context_refreshing");
  // The browser's own failure of the session request ends the wait: nothing else in this fixture can.
  assert.deepEqual(
    await check({ sessionFailure: "net::ERR_HTTP2_PROTOCOL_ERROR", noDocument: true, progress: "session-slow" }),
    {
      ok: false,
      code: "preview_session_failed",
      missing: ["document"],
      session: { failed: "net::ERR_HTTP2_PROTOCOL_ERROR" },
      job: null,
      document: null,
      popup: { place: "about:blank", progress: "session-slow" },
      tab: OPENED,
    },
  );
  // Admin aborts its session request after the preview operation fails; the preview error wins.
  assert.deepEqual(
    await check({
      sessionFailure: "net::ERR_ABORTED",
      noDocument: true,
      progress: "error",
      job: { status: "failed", error: timeoutText },
    }),
    {
      ok: false,
      code: "preview_admin_stopped",
      missing: ["document"],
      session: { failed: "net::ERR_ABORTED" },
      job: { status: "failed", error: "preview_build_timeout" },
      document: null,
      popup: { place: "about:blank", progress: "error" },
      tab: OPENED,
    },
  );
  // A failed document navigation ends the wait at once, and the job's last status stays in the receipt.
  assert.deepEqual(await check({ documentFailure: "net::ERR_CONNECTION_RESET", noDocument: true }), {
    ok: false,
    code: "preview_document_failed",
    missing: [],
    session: { status: 204 },
    job: null,
    document: { failed: "net::ERR_CONNECTION_RESET" },
    popup: { place: "about:blank", progress: "building" },
    tab: OPENED,
  });
  // A tab that closes before its document names what it went through, by event, place and error class only.
  const closed = await check({ tabClosed: true, noDocument: true });
  assert.deepEqual(closed, {
    ok: false,
    code: "preview_tab_closed",
    missing: ["session", "document"],
    session: null,
    job: null,
    document: null,
    popup: { place: "about:blank", progress: "building" },
    tab: [
      { event: "opened" },
      { event: "navigated", place: "about:blank" },
      { event: "console", type: "error" },
      { event: "page_error", name: "TypeError" },
      { event: "request_failed", place: "other", failed: "net::ERR_ABORTED" },
      { event: "closed" },
    ],
  });
  // Closing the browser after the receipt does not change it.
  const settledBrowser = fixtureBrowser(settings, { sessionStatus: 403 });
  const refused = await checkSignedInPreview(settledBrowser, settings);
  const before = JSON.stringify(refused.tab);
  settledBrowser.emit("disconnected");
  assert.equal(JSON.stringify(refused.tab), before);
  // A full history still ends with the tab's close.
  const noisy = (await check({ tabClosed: true, tabNoise: 40, noDocument: true })).tab;
  assert.deepEqual(
    [noisy.length, noisy.at(-2), noisy.at(-1)],
    [25, { event: "console", type: "warning" }, { event: "closed" }],
  );
  const exited = await check({ browserExit: true, noDocument: true });
  assert.deepEqual(
    [exited.code, exited.tab.map(({ event }) => event)],
    ["preview_admin_stopped", ["opened", "browser_disconnected"]],
  );
  // The visible heading passes while the document's other resources are still open.
  assert.deepEqual(await check({ stalled: true }), { ok: true, code: "signed_in_private_preview" });
  // A refused session fails at once; the receipt waits for Admin's sign-in handoff.
  assert.deepEqual(
    await check({ sessionStatus: 401, noDocument: true, later: { url: `${settings.admin}/?staffSite=x` } }),
    {
      ok: false,
      code: "preview_session_failed",
      missing: ["document"],
      session: { status: 401 },
      job: null,
      document: null,
      popup: { place: "admin", progress: null },
      tab: OPENED,
    },
  );
  // Unknown progress values, other hosts and raw failure text never reach the receipt.
  const receipt = await check({
    sessionFailure: "net::ERR_FAILED https://secret.example/?token=x",
    noDocument: true,
    progress: "<b>draft title</b>",
    later: { url: "https://another.example.org/" },
    job: { status: "building", error: "Draft title at /x" },
  });
  assert.deepEqual(
    [receipt.session, receipt.job, receipt.popup],
    [{ failed: "failed" }, { status: "building", error: "unlisted" }, { place: "other", progress: null }],
  );
});

test("keeps each hang backstop past the server's build limit and inside its step", () => {
  const { PREVIEW_BUILD_TIMEOUT_MS, PREVIEW_BUILD_TIMEOUT_ERROR } = createRequire(import.meta.url)(
    "../functions/lib/preview-build-policy.js",
  );
  assert.ok(PREVIEW_HANG_BACKSTOP_MS > 2 * PREVIEW_BUILD_TIMEOUT_MS);
  assert.ok(
    readFileSync(new URL("./smoke-signed-in-preview.mjs", import.meta.url), "utf8").includes(
      `["${PREVIEW_BUILD_TIMEOUT_ERROR}"`,
    ),
  );
  const total = PREVIEW_HANG_BACKSTOP_MS + 2 * STAGE_HANG_BACKSTOP_MS;
  for (const file of ["cms-dev-deploy.yml"]) {
    const source = readFileSync(new URL(`../.github/workflows/${file}`, import.meta.url), "utf8");
    const step = source.slice(source.indexOf("- name: Smoke-test one signed-in private preview"));
    assert.ok(Number(step.match(/timeout-minutes: (\d+)/)[1]) * 60_000 > total, file);
  }
});

test("aborts a failed Access fetch with the upstream failure class", async () => {
  assert.deepEqual(
    [
      "getaddrinfo ENOTFOUND dev-preview.example.test",
      "connect ECONNREFUSED 192.0.2.1:443",
      "socket hang up",
      "Timeout 30000ms exceeded.",
      "unable to verify the first certificate",
    ].map((message) => abortCode(new Error(message))),
    ["namenotresolved", "connectionrefused", "connectionreset", "timedout", "failed"],
  );
  await routePreviewSmokeAccess(
    {
      async route(_matches, handle) {
        let aborted;
        await handle({
          request: () => ({ headers: () => ({}) }),
          async fetch() {
            throw new Error("getaddrinfo ENOTFOUND dev-preview.example.test");
          },
          async fulfill() {
            assert.fail("A failed fetch is never fulfilled");
          },
          async abort(code) {
            aborted = code;
          },
        });
        assert.equal(aborted, "namenotresolved");
      },
    },
    env.CMS_DEV_PREVIEW_ORIGIN,
    access,
  );
});

test("starts again only after a context refresh, inside the total limit, and names the tries", async () => {
  const pause = REFRESH_RETRY.pauseMs;
  const refreshing = {
    ok: false,
    code: "preview_admin_stopped",
    popup: { place: "about:blank", progress: "refresh-failed" },
  };
  const retry = async (results, options = {}) => {
    let clock = 0;
    const spent = [];
    const result = await retryPreviewRefresh(
      async (at) => {
        spent.push(at);
        clock += 1_000;
        return results.shift();
      },
      {
        now: () => clock,
        sleep: async (ms) => {
          clock += ms;
        },
        ...options,
      },
    );
    return { result, spent };
  };
  assert.deepEqual(await retry([refreshing, { ok: true, code: "signed_in_private_preview" }]), {
    result: { ok: true, code: "signed_in_private_preview", tries: 2, ms: pause + 2_000 },
    spent: [0, pause + 1_000],
  });
  assert.deepEqual((await retry([refreshing, refreshing, refreshing, { ok: true }])).result, {
    ...refreshing,
    tries: 3,
    ms: 2 * pause + 3_000,
  });
  // An older Admin folds refresh-failed into "error"; the editor's refresh text still names it.
  const folded = { ok: false, code: "preview_admin_stopped", popup: { place: "about:blank", progress: "error" } };
  assert.equal((await retry([{ ...folded, alert: "context_refreshing" }, { ok: true }])).result.tries, 2);
  // Final: other failures, and a refresh error that only the job receipt shows (it can be an older blocking job's).
  for (const other of [
    folded,
    { ok: false, code: "editor_locked" },
    { ...folded, job: { status: "failed", error: "preview_context_refreshing" } },
  ]) {
    assert.deepEqual((await retry([other, { ok: true }])).result, { ...other, tries: 1, ms: 1_000 });
  }
  assert.deepEqual((await retry([refreshing, { ok: true }], { totalMs: pause + 1_000 })).result, {
    ...refreshing,
    tries: 1,
    ms: 1_000,
  });
});
