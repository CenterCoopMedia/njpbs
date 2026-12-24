import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { launchCmsBrowser, parseBrowserCredential, submitCmsSignIn } from "./cms-debug-browser.mjs";
import { editorPath } from "./lib/cms-development-settings.mjs";
import { developmentInstallAccess } from "./lib/development-install-credentials.mjs";
import { abortCode, routeOriginAccess as routePreviewSmokeAccess } from "./lib/origin-access-route.mjs";
import { developmentValues } from "./render-development-config.mjs";

export { abortCode, routePreviewSmokeAccess };

const production = { admin: "https://admin.njpbs.org", preview: "https://preview.njpbs.org" };
const previewPath = /^\/p\/[A-Za-z0-9]{20}\//;

export function previewSmokeSettings(environment, env) {
  if (!env.CMS_PREVIEW_SMOKE_CREDENTIAL) throw new Error("missing_credential");
  if (!env.CMS_PREVIEW_SMOKE_TARGET) throw new Error("missing_target");
  const input = JSON.parse(env.CMS_PREVIEW_SMOKE_CREDENTIAL);
  const credential = parseBrowserCredential(env.CMS_PREVIEW_SMOKE_CREDENTIAL);
  const { editor, heading } = JSON.parse(env.CMS_PREVIEW_SMOKE_TARGET);
  if (
    typeof editor !== "string" ||
    !editorPath.test(editor) ||
    typeof heading !== "string" ||
    !heading.trim() ||
    heading.length > 300
  )
    throw new Error("invalid_target");

  if (environment === "production") return { ...production, credential, editor, heading, access: [] };
  if (environment !== "development") throw new Error("invalid_environment");
  const { CMS_DEV_ADMIN_ORIGIN: admin, CMS_DEV_PREVIEW_ORIGIN: preview } = developmentValues(env, {
    only: ["CMS_DEV_ADMIN_ORIGIN", "CMS_DEV_PREVIEW_ORIGIN"],
  });
  if ([admin, preview].some((origin) => Object.values(production).includes(origin)))
    throw new Error("invalid_environment");
  const access = [
    [admin, developmentInstallAccess(JSON.stringify(input.adminAccess))],
    [preview, developmentInstallAccess(JSON.stringify(input.previewAccess))],
  ];
  return { admin, preview, credential, editor, heading, access };
}

class PreviewSmokeFailure extends Error {}

// Directly after an Admin deploy, one of the page's files can still answer an error. Chrome reports a module
// script with an HTTP error as net::ERR_ABORTED, and the smoke stopped the release three times on it (#1722).
// This waits until the live page, every script it names and every built file answer; Admin loads most built
// files later, when staff open a screen. It sends the Access headers only to Admin.
// It resolves to null when all are ready, or at the limit to the first file that is not, with its last answer.
// The limit only ends a hang: on Dec. 23, 2026 a file failed 38 s after the deploy ended. The notes measure the wait.
export async function waitForAdminFiles(
  { admin, access },
  {
    built = builtAdminFiles(),
    limitMs = 120_000,
    pauseMs = 1_000,
    request = fetch,
    now = Date.now,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    note = (text) => console.error(text),
  } = {},
) {
  const headers = access.find(([origin]) => origin === admin)?.[1] ?? {};
  const read = async (path, type) => {
    try {
      const response = await request(`${admin}${path}`, {
        headers,
        redirect: "manual",
        signal: AbortSignal.timeout(30_000),
      });
      const text = await response.text();
      const ready = response.status === 200 && type.test(response.headers.get("content-type") ?? "");
      return { ready, status: response.status, text };
    } catch {
      return { ready: false, status: "no answer", text: "" };
    }
  };
  const started = now();
  const answered = new Set();
  let reported;
  for (;;) {
    const page = await read("/", /^text\/html\b/);
    const named = page.ready ? adminPageScripts(page.text) : [];
    const files = named.length ? [...new Set([...named, ...built])].filter((path) => !answered.has(path)) : [];
    const answers = [];
    // Twenty at a time, so the check does not open one connection for each of about 200 files.
    for (let index = 0; index < files.length; index += 20)
      answers.push(
        ...(await Promise.all(
          files
            .slice(index, index + 20)
            .map((path) => read(path, path.endsWith(".css") ? /\bcss\b/ : /\bjavascript\b/)),
        )),
      );
    files.forEach((path, index) => answers[index].ready && answered.add(path));
    const waiting = answers.findIndex(({ ready }) => !ready);
    if (named.length && waiting < 0) {
      if (reported) note(`Admin files are ready after ${now() - started} ms`);
      return null;
    }
    const late = files.length
      ? { asset: files[waiting].slice("/assets/".length), status: answers[waiting].status }
      : { asset: "page", status: page.status };
    const seen = `${late.asset} answered ${late.status}`;
    if (seen !== reported) note(`Waiting for Admin files: ${seen}`);
    reported = seen;
    if (now() - started >= limitMs) return late;
    await sleep(pauseMs);
  }
}

// The scripts and styles of the build that this checkout deployed; none without a build here.
function builtAdminFiles() {
  const folder = new URL("../admin/dist/assets/", import.meta.url);
  if (!existsSync(folder)) return [];
  // The deploy adds the files of earlier builds; this file runs from partial checkouts, so it reads the list itself.
  const list = new URL("../admin/dist/admin-files.json", import.meta.url);
  const listed = existsSync(list) ? JSON.parse(readFileSync(list, "utf8")).files : {};
  return readdirSync(folder)
    .filter((name) => listed[name]?.keepUntil === undefined)
    .filter((name) => /\.(?:js|css)$/.test(name))
    .map((name) => `/assets/${name}`);
}

// The entry script and its preloaded modules. Files that Admin loads later are not named in the page.
function adminPageScripts(html) {
  const tags = html.match(/<(?:script|link)\b[^>]*>/gi) ?? [];
  const paths = tags
    .filter((tag) => /\b(?:type="module"|rel="modulepreload")/i.test(tag))
    .map((tag) => /\b(?:src|href)="(\/assets\/[\w.-]{1,120}\.js)"/i.exec(tag)?.[1]);
  return [...new Set(paths.filter(Boolean))];
}

export async function checkSignedInPreview(
  browser,
  { admin, preview, credential, editor, heading, access },
  {
    stageMs = STAGE_HANG_BACKSTOP_MS,
    previewMs = PREVIEW_HANG_BACKSTOP_MS,
    noteMs,
    note = (text) => console.error(text),
  } = {},
) {
  let phase = "admin_unavailable";
  let context;
  let page;
  let popup;
  let watchTab;
  const saw = {};
  const hang = hangBackstop();
  const notes =
    noteMs &&
    setInterval(async () => {
      const shown = phase === "staff_sign_in_failed" ? await readScreen(page, credential) : {};
      note(`Still waiting: ${phase}, ${JSON.stringify({ ...saw, ...shown })}`);
    }, noteMs);
  try {
    context = await browser.newContext({ serviceWorkers: "block", acceptDownloads: false });
    // Every wait below ends on what the browser, Admin or the preview reports; the backstop only ends a hang.
    // The clock is off per page and per context wait, never on the context: context.request, which
    // route.fetch uses, shares the context's setting, and with it off a stalled Access fetch never failed.
    for (const [origin, headers] of access) await routePreviewSmokeAccess(context, origin, headers);
    page = await context.newPage();
    page.setDefaultTimeout(0);
    hang.limit(stageMs);
    // Admin's scripts load and run before domcontentloaded, so their failures are watched from the start.
    const signInStop = watchSignInStop(page, admin, saw);
    const entry = await hang.over(page.goto(`${admin}/`, { waitUntil: "domcontentloaded" }));
    if (entry?.status() !== 200 || new URL(page.url()).origin !== admin) throw new Error();

    phase = "staff_sign_in_failed";
    // The sign-in wait ends on the Account menu, on the sign-in service's refusal, or on what Admin shows
    // instead of the workspace. Dec. 1, 2026: a dev release smoke waited 31 min on a screen it did not watch.
    const refusedSignIn = refusal(page, /\/accounts:signInWithPassword$/, saw);
    await hang.over(
      Promise.race([
        signInStop.stopped,
        submitCmsSignIn(
          page,
          async () => credential,
          () =>
            Promise.race([
              refusedSignIn,
              signInStop.stopped,
              page.getByRole("button", { name: /^Account menu for |, account menu$/ }).waitFor({ state: "visible" }),
            ]),
        ),
      ]),
    );
    signInStop.disarm();
    if (new URL(page.url()).origin !== admin) throw new Error();

    phase = "editor_unavailable";
    const editorUrl = `${admin}${editor}`;
    // An editor that cannot load its record says so and has no Preview button.
    const unavailable = page
      .getByText(editorUnavailable)
      .first()
      .waitFor({ state: "visible" })
      .then(() => {
        throw new Error();
      });
    unavailable.catch(() => {});
    const stoppedEditor = watchEditorStop(page, admin, saw);
    await hang.over(Promise.race([stoppedEditor, page.goto(editorUrl, { waitUntil: "domcontentloaded" })]));
    if (page.url() !== editorUrl) throw new Error();
    const button = page.getByRole("button", { name: "Preview", exact: true });
    // A loaded editor shows Save draft; Preview renders in the same pass or not at all (an archived
    // record shows Restore to draft instead). Another session's lock leaves the editor read-only.
    // Nov. 25, 2026: an archived fixture held the release smoke for 31 minutes.
    const noPreview = page
      .getByRole("button", { name: "Save draft", exact: true })
      .waitFor({ state: "visible" })
      .then(async () => {
        if (await button.count()) return new Promise(() => {});
        // count() reads the page once; it never waits.
        saw.reason = (await page.getByRole("button", { name: "Restore to draft", exact: true }).count())
          ? "archived"
          : "unlisted";
        throw new PreviewSmokeFailure("no_preview_control");
      });
    // The fixture record belongs to the smoke, so a session that still holds it does not stop a release: on
    // Dec. 23, 2026 one did, and the whole run was repeated. The smoke uses the editor's own takeover, once
    // and only while the editor opens. The person keeps their unsaved work, and a take-back ends the smoke.
    // When firestore.rules refuses the takeover, the person keeps the record and Admin opens the editor
    // without the lease (useEditorLock.ts); the smoke only previews the saved version, so it goes on.
    const lockMessage = page
      .locator(".editor-lock-message-readonly, .editor-lock-message-displaced, .editor-lock-message-requested")
      .first();
    const watchLock = async () => {
      await lockMessage.waitFor({ state: "visible" });
      const takeOver = page
        .locator(".editor-lock-message-readonly")
        .getByRole("button", { name: "Take over editing", exact: true });
      if (phase === "editor_unavailable" && !saw.takeover && (await takeOver.count())) {
        saw.takeover = true;
        note("Another session holds the smoke record; taking it over");
        // The limit covers a claim that never settles. A lock that ended by itself has no button left to click.
        await takeOver.click({ timeout: TAKEOVER_LIMIT_MS }).catch(() => {});
        const freed = await lockMessage.waitFor({ state: "hidden", timeout: TAKEOVER_LIMIT_MS }).then(
          () => true,
          () => false,
        );
        if (freed) return watchLock();
      }
      throw new PreviewSmokeFailure("editor_locked");
    };
    const locked = watchLock();
    for (const end of [noPreview, locked]) end.catch(() => {});
    await hang.over(
      Promise.race([stoppedEditor, unavailable, noPreview, locked, button.waitFor({ state: "visible" })]),
    );
    // The editor shows the button only after its load, with the saved receipt already recorded
    // (EditorWorkspace.tsx), so a button that is disabled when it appears stays disabled.
    // The lock watcher stays in every wait until the click lands.
    if (await hang.over(Promise.race([locked, button.isDisabled()]))) {
      const label = await hang.over(
        Promise.race([
          locked,
          page
            .getByRole("group", { name: /^Preview unavailable: / })
            .evaluateAll((nodes) => nodes[0]?.getAttribute("aria-label") ?? null)
            .catch(() => null),
        ]),
      );
      saw.reason = disabledReasons.get(label?.replace(/^Preview unavailable: /, "")) ?? "unlisted";
      throw new PreviewSmokeFailure("preview_control_disabled");
    }

    phase = "private_preview_unavailable";
    const session = `${preview}/__cms-session`;
    const isSession = (request) => request.url() === session && request.method() === "POST";
    // The preview wait ends on the preview job, not on a clock. Admin follows the addressed
    // job (an older blocking job can fail before the requested one is made), so its terminal
    // state ends the wait at once: the progress state in the tab, or the error it shows in the
    // editor. A ready job is followed by the document. A failed session request and a closed
    // tab end it too.
    // Coordinator ruling (Nov. 24, 2026, review of e74c821): this state-based wait and the
    // backstop below are this change's scope, because a 60 s timer failed a working preview.
    let stop;
    const stopped = new Promise((_, reject) => {
      stop = (code) => reject(new PreviewSmokeFailure(code));
    });
    stopped.catch(() => {});
    const opened = context.waitForEvent("page", { timeout: 0 });
    opened.catch(() => {});
    page.on("requestfailed", (request) => {
      if (!isSession(request) || saw.session) return;
      saw.session = { failed: failureName(request.failure()?.errorText) };
      // Admin aborts its own session request after the preview operation fails. It shows the preview
      // error first, so that error wins and this failure stays in the receipt as its consequence.
      void Promise.race([opened.then(readProgress), readCap()]).then((state) =>
        stop(previewErrorStates.has(state) ? "preview_admin_stopped" : "preview_session_failed"),
      );
    });
    // The receipt keeps the last job status and error code from Admin's own replies.
    page.on("response", (reply) => void readJob(reply, saw));
    for (const ended of ["close", "crash"]) page.on(ended, () => stop("preview_admin_stopped"));
    // The popup document's own network failure is its end: no response or terminal state follows it.
    const isDocument = (request) => {
      const url = new URL(request.url());
      return (
        url.origin === preview &&
        previewPath.test(url.pathname) &&
        request.isNavigationRequest() &&
        request.resourceType() === "document"
      );
    };
    context.on("requestfailed", (request) => {
      if (!isDocument(request)) return;
      saw.document = { ...saw.document, failed: failureName(request.failure()?.errorText) };
      stop("preview_document_failed");
    });
    page
      .getByRole("alert")
      .filter({ hasText: editorStop })
      .first()
      .waitFor({ state: "visible" })
      .then(
        () => stop("preview_admin_stopped"),
        () => {},
      );
    hang.limit(previewMs);
    // What the preview tab went through, by event name, time and place only: a tab that closes shows what came before.
    const clickedAt = Date.now();
    // Up to 24 events; the end of the tab or browser is always kept.
    const mark = (event, detail = {}) => {
      saw.tab ??= [];
      if (saw.tab.length < 24 || ["closed", "crashed", "browser_disconnected"].includes(event))
        saw.tab.push({ ms: Date.now() - clickedAt, event, ...detail });
    };
    browser.on?.("disconnected", () => mark("browser_disconnected"));
    const [, , document] = await hang.over(
      Promise.race([
        stopped,
        locked,
        Promise.all([
          opened.then((value) => {
            popup = value;
            saw.popup = true;
            value.setDefaultTimeout(0);
            mark("opened");
            value.on("framenavigated", (frame) => {
              if (frame === value.mainFrame()) mark("navigated", { place: place(frame.url(), { admin, preview }) });
            });
            value.on("domcontentloaded", () => mark("domcontentloaded"));
            value.on("requestfailed", (request) =>
              mark("request_failed", {
                place: place(request.url(), { admin, preview }),
                failed: failureName(request.failure()?.errorText),
              }),
            );
            value.on("console", (message) => {
              if (["error", "warning"].includes(message.type())) mark("console", { type: message.type() });
            });
            value.on("pageerror", (error) =>
              mark("page_error", { name: /^[A-Za-z]{1,40}$/.test(error?.name ?? "") ? error.name : "Error" }),
            );
            value.on("close", () => {
              mark("closed");
              stop("preview_tab_closed");
            });
            value.on("crash", () => {
              mark("crashed");
              stop("preview_tab_closed");
            });
            watchTab = watchAdminStop(value, () => stop("preview_admin_stopped"));
            return value;
          }),
          page
            .waitForResponse((reply) => isSession(reply.request()))
            .then((reply) => {
              saw.session = { status: reply.status() };
              if (reply.status() !== 204) throw new PreviewSmokeFailure("preview_session_failed");
            }),
          context
            .waitForEvent("response", { predicate: (reply) => isDocument(reply.request()), timeout: 0 })
            .then((reply) => {
              saw.document = { status: reply.status() };
              if (reply.status() !== 200) throw new PreviewSmokeFailure("preview_document_failed");
              return reply;
            }),
          button.click(),
        ]),
      ]),
    );
    clearInterval(watchTab);
    phase = "preview_heading_missing";
    if (document.frame() !== popup.mainFrame()) throw new Error();
    hang.limit(stageMs);
    await hang.over(
      Promise.race([stopped, popup.waitForURL((url) => url.href === document.url(), { waitUntil: "commit" })]),
    );
    // The named heading is the success, whatever else is still loading. A parsed document without it has failed.
    const found = popup.getByRole("heading", { name: heading, exact: true });
    const absent = popup.waitForLoadState("domcontentloaded").then(async () => {
      if (!(await popup.getByRole("heading", { name: heading, exact: true, includeHidden: true }).count()))
        throw new Error();
      return new Promise(() => {});
    });
    absent.catch(() => {});
    await hang.over(Promise.race([stopped, found.first().waitFor({ state: "visible" }), absent]));
    return { ok: true, code: "signed_in_private_preview", ...(saw.takeover ? { takeover: true } : {}) };
  } catch (error) {
    const code = error instanceof PreviewSmokeFailure ? error.message : phase;
    if (phase === "staff_sign_in_failed") {
      return {
        ok: false,
        code,
        ...(saw.reason ? { reason: saw.reason } : {}),
        ...(saw.request ? { request: saw.request } : {}),
        ...(saw.signIn ? { signIn: saw.signIn } : {}),
        ...(await readScreen(page, credential)),
      };
    }
    if (phase !== "private_preview_unavailable" && phase !== "preview_heading_missing") {
      // Admin's own document failing rejects the page load, so its receipt names that request too.
      return {
        ok: false,
        code,
        ...(saw.takeover ? { takeover: true } : {}),
        ...(saw.reason ? { reason: saw.reason } : {}),
        ...(saw.request ? { request: saw.request } : {}),
        ...(saw.screen ? { screen: saw.screen } : {}),
      };
    }
    // The tab history is read after the tab description, so events that arrive while it settles are in it
    // (a browser that exits closes Admin first and reports the tab and the disconnect later).
    const tab = await describePopup(popup, { admin, preview });
    // Admin queues this text with the tab's terminal state, so React can commit it just after the stop.
    // Only an Admin stop the tab does not already name waits, and 5 s is the most it adds.
    const refreshing =
      code === "preview_admin_stopped" &&
      tab?.progress !== "refresh-failed" &&
      (await page
        .getByRole("alert")
        .filter({ hasText: refreshingAlert })
        .first()
        .waitFor({ state: "visible", timeout: 5_000 })
        .then(
          () => true,
          () => false,
        ));
    return {
      ok: false,
      code,
      missing: ["popup", "session", "document"].filter((key) => !saw[key]),
      session: saw.session ?? null,
      job: saw.job ?? null,
      document: saw.document ?? null,
      // A copy: closing the browser afterward fires the tab's close and disconnect into the live list.
      popup: tab,
      ...(saw.tab ? { tab: [...saw.tab] } : {}),
      ...(refreshing ? { alert: "context_refreshing" } : {}),
    };
  } finally {
    clearInterval(watchTab);
    clearInterval(notes);
    hang.clear();
    // Ends this try's editor session, so its lease heartbeat stops before another try signs in.
    await Promise.race([context?.close(), new Promise((resolve) => setTimeout(resolve, 10_000).unref())]).catch(
      () => {},
    );
  }
}

// The wait ends when a listed request is refused or fails; its absence leaves the next state to end it.
// The receipt names which: the refusing HTTP status, or the browser's network failure name.
function refusal(page, path, saw) {
  const matches = (request) => request.method() === "POST" && path.test(new URL(request.url()).pathname);
  const refused = new Promise((_, reject) => {
    page.on("response", (reply) => {
      if (reply.status() < 400 || !matches(reply.request())) return;
      saw.signIn ??= { status: reply.status() };
      reject(new Error("refused"));
    });
    page.on("requestfailed", (request) => {
      if (!matches(request)) return;
      saw.signIn ??= { failed: failureName(request.failure()?.errorText) };
      reject(new Error("refused"));
    });
  });
  refused.catch(() => {});
  return refused;
}

// Admin's screens that replace the sign-in form and the workspace checklist (App.tsx), as receipt reasons.
// Any other heading there is "unlisted": every screen except those two ends the sign-in wait.
const signInWaiting = /^(?:Sign in to Boardwalk|Preparing your workspace)$/;
const waitingAlerts = new Map([
  ["Sign in to Boardwalk", "sign_in_alert"],
  ["Preparing your workspace", "workspace_alert"],
]);
const accountScreens = new Map([
  ["We couldn't open the CMS", "account_error"],
  ["This account cannot be used", "account_unverifiable"],
  ["Verify your email", "email_unverified"],
  ["Checking your access request", "access_check"],
  ["Your request is waiting for an administrator", "access_pending"],
  ["This request was not approved", "access_refused"],
  ["This request expired", "access_expired"],
  ["Request staff access", "access_missing"],
]);

// Reports each Admin page or script that fails to load.
function watchAdminLoads(page, admin, failed) {
  // Chrome gives a module script with an HTTP error only as net::ERR_ABORTED, so keep the status for the receipt.
  const refused = new Map();
  page.on("response", (response) => {
    if (response.status() >= 400) refused.set(response.url(), response.status());
  });
  page.on("requestfailed", (request) => {
    const url = new URL(request.url());
    if (url.origin !== admin) return;
    const type = request.resourceType();
    if (!["document", "script"].includes(type)) return;
    // Built script names are public build output; any other path stays out of the receipt.
    const asset = /^\/assets\/([\w.-]{1,120}\.js)$/.exec(url.pathname)?.[1];
    const status = refused.get(request.url());
    failed({
      type,
      ...(asset ? { asset } : {}),
      ...(status ? { status } : {}),
      failed: failureName(request.failure()?.errorText),
    });
  });
}

// Rejects when the editor's page load cannot end in an editor: an Admin file fails, or Admin shows one of its
// error screens (RouteError.tsx, PageFileRecovery.tsx). Dec. 23, 2026: a dev release smoke waited 31 min here.
const editorErrorScreens = [
  "Boardwalk was updated",
  "This part of Boardwalk could not load",
  "This part of the newsroom stopped working",
];
function watchEditorStop(page, admin, saw) {
  const stopped = new Promise((_, reject) => {
    const stop = (reason, detail) => {
      if (saw.reason) return;
      Object.assign(saw, { reason, ...detail });
      reject(new PreviewSmokeFailure("editor_unavailable"));
    };
    watchAdminLoads(page, admin, (request) => {
      // Leaving the previous screen cancels its open requests, with this text and no HTTP error.
      if (request.failed !== "net::ERR_ABORTED" || request.status) stop("admin_load_failed", { request });
    });
    for (const screen of editorErrorScreens)
      page
        .getByText(screen, { exact: true })
        .first()
        .waitFor({ state: "visible" })
        .then(
          () => stop("error_screen", { screen }),
          () => {},
        );
  });
  stopped.catch(() => {});
  return stopped;
}

// Ends the sign-in wait on what stops Admin before the workspace: an Admin page or script that fails
// to load, or a script error, before the sign-in form (the page stays blank); the sign-in form's error
// alert; or another account screen. The reason names which; the receipt adds the heading and alert text.
function watchSignInStop(page, admin, saw) {
  let armed = true;
  let formShown = false;
  let stop;
  const stopped = new Promise((_, reject) => {
    stop = (reason) => {
      if (!armed) return;
      armed = false;
      saw.reason = reason;
      reject(new PreviewSmokeFailure("staff_sign_in_failed"));
    };
  });
  stopped.catch(() => {});
  page
    .getByLabel("Password", { exact: true })
    .waitFor({ state: "visible" })
    .then(
      () => {
        formShown = true;
      },
      () => {},
    );
  watchAdminLoads(page, admin, (request) => {
    if (!armed) return;
    saw.request = request;
    stop("admin_load_failed");
  });
  page.on("pageerror", () => {
    if (!formShown) stop("admin_script_error");
  });
  // An alert or a heading other than the two waiting screens ends it; the heading names the reason.
  const named = async () => {
    const heading = await Promise.race([
      page
        .locator("main.auth-screen h1")
        .evaluateAll((nodes) => nodes[0]?.textContent?.trim() ?? null)
        .catch(() => null),
      readCap(),
    ]);
    return accountScreens.get(heading) ?? waitingAlerts.get(heading) ?? "unlisted";
  };
  for (const shown of [
    page.locator("main.auth-screen").getByRole("alert"),
    page.locator("main.auth-screen h1").filter({ hasNotText: signInWaiting }),
  ]) {
    shown
      .first()
      .waitFor({ state: "visible" })
      .then(
        async () => stop(await named()),
        () => {},
      );
  }
  return {
    stopped,
    disarm: () => {
      armed = false;
    },
  };
}

// The sign-in stage's receipt and minute note name what Admin shows: its first heading and alert text,
// read without waiting. Admin's own copy only; the smoke account's address is masked.
async function readScreen(page, credential) {
  const text = async (locator) => {
    const value = await Promise.race([
      locator.evaluateAll((nodes) => nodes[0]?.textContent ?? null).catch(() => null),
      readCap(),
    ]);
    return typeof value === "string" && value.trim()
      ? value.replace(/\s+/g, " ").trim().split(credential.email).join("[smoke account]").slice(0, 200)
      : null;
  };
  if (!page) return {};
  const [screen, alert] = await Promise.all([text(page.locator("h1")), text(page.getByRole("alert"))]);
  return { ...(screen ? { screen } : {}), ...(alert ? { alert } : {}) };
}

// One timer for the current stage. It ends a hang with the structured receipt, inside the step's own limit.
function hangBackstop() {
  let timer, end;
  const expired = new Promise((_, reject) => {
    end = () => reject(new Error("hang"));
  });
  expired.catch(() => {});
  return {
    limit(milliseconds) {
      clearTimeout(timer);
      timer = setTimeout(end, milliseconds);
    },
    over: (work) => Promise.race([expired, work]),
    clear: () => clearTimeout(timer),
  };
}

// A publish during the smoke can leave the preview job without a settled context inside its 240 s
// window; Admin then says "Previews are refreshing after a recent publish. Try again in a minute."
// (SavedPreview.tsx shows refresh-failed only for that). Dec. 2, 2026: a dev release stopped in the
// CMS step that way. That one failure starts the smoke again, as staff would; every other result
// is final. A new try starts only within 20 min, and its preview backstop is shortened by the time
// already spent, so all tries end inside one smoke's limit. The receipt names the tries and time.
// The pause outlasts the editor lease (EDITOR_LOCK_LEASE_MS, 120 s, admin/src/lib/editor-locks.ts),
// so a try whose exit release did not land cannot lock the next one out of the record.
export const REFRESH_RETRY = { tries: 3, pauseMs: 150_000, totalMs: 20 * 60_000 };
// Only the addressed operation's refresh failure counts: Admin skips an older blocking job's result
// (saved-preview-operation.ts), then shows refresh-failed in the tab and this text in the editor
// (SavedPreview.tsx). The job error alone can belong to that older job, so it never decides.
const contextRefreshing = ({ code, popup, alert }) =>
  code === "preview_admin_stopped" && (popup?.progress === "refresh-failed" || alert === "context_refreshing");
export async function retryPreviewRefresh(
  run,
  {
    tries = REFRESH_RETRY.tries,
    pauseMs = REFRESH_RETRY.pauseMs,
    totalMs = REFRESH_RETRY.totalMs,
    now = Date.now,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  } = {},
) {
  const started = now();
  for (let attempt = 1; ; attempt += 1) {
    const result = await run(now() - started);
    if (result.ok || !contextRefreshing(result) || attempt >= tries || now() - started + pauseMs >= totalMs) {
      return { ...result, tries: attempt, ms: now() - started };
    }
    await sleep(pauseMs);
  }
}

// Each half of one takeover: the click, and the lock message that then goes away.
export const TAKEOVER_LIMIT_MS = 30_000;

// Hang backstops only; they end a smoke that no reported state ends. Both start at their stage.
// Sign-in and editor, and the opened document's heading: the whole smoke measured 25 s
// (run 45191230409) and 15 s (dev run 45310500950); 5 min is 12 times the longer one.
export const STAGE_HANG_BACKSTOP_MS = 5 * 60_000;
// Preview job: measured on dev, Nov. 24, 2026, with an idle container on a cached image the
// document arrived 30 s after the click. The first job after a renderer image rollout did not
// reach the document within 60 s in run 45436441069, and a cold start has not been measured to
// its end, so no smaller number is safe. The server fails a job by itself at
// PREVIEW_BUILD_TIMEOUT_MS (45 min), and an older job can hold the requested one for the same
// time first; 95 min is two of those limits and 5 min for Admin to show the result.
export const PREVIEW_HANG_BACKSTOP_MS = 95 * 60_000;
// deploy-cms.mjs waits longer (--wait) and prints a line each minute: 30 min past the longest
// measured smoke for a stage, and 30 min past the limits above for the preview job.
export const DEPLOY_WAIT = { stageMs: 31 * 60_000, previewMs: 125 * 60_000, noteMs: 60_000 };
// The errors that the editor shows when its record cannot load (ContentTab.tsx, EditorWorkspace.tsx).
const editorUnavailable =
  /(?:do not have permission to edit this (?:page|record)\.|This page is no longer available\.|The (?:page|record) could not be loaded\. Reload to try again\.|Deleted records cannot be edited here\.)/;
// The reasons the editor gives for a disabled Preview button (EditorWorkspace.tsx), as receipt codes.
const disabledReasons = new Map([
  ["Wait for a saved page to load before previewing.", "page_not_saved"],
  ["Wait for a saved record to load before previewing.", "record_not_saved"],
  ["Your access does not allow saving these changes for preview.", "save_not_allowed"],
  ["Finish or cancel the media changes before previewing.", "media_changes_open"],
]);
// The errors that Admin's Preview action shows in the editor when it stops (SavedPreview.tsx).
const refreshingAlert = /Previews are refreshing after a recent publish\./;
const editorStop =
  /(?:Allow pop-ups for this CMS|Preview could not open\.|Preview is temporarily unavailable\.|The preview service is updating\.|Previews are refreshing after a recent publish\.|Private preview access is taking longer)/;
const jobStatuses = new Set(["pending", "building", "ready", "failed", "expired"]);

// The server's fixed failure texts and typed codes, as receipt codes. Any other text is "unlisted".
const jobErrors = new Map([
  ["Preview build did not finish within 45 minutes", "preview_build_timeout"],
  ["Preview build failed. Try again or contact an administrator.", "preview_build_failed"],
  ["Preview build failed", "preview_build_failed"],
  ["Previews are refreshing after a recent publish. Try again in a minute.", "preview_context_refreshing"],
]);
const replyCodes = new Set(["preview-renderer-updating", "preview-version-unavailable"]);

// A preview reply comes from the preview function.
function isPreviewReply(request, url) {
  return request.method() === "POST" && /\/cmsPreview(?:Status)?$/.test(url.pathname);
}

// Record the last job status and error code from Admin's preview replies.
async function readJob(reply, saw) {
  try {
    if (!isPreviewReply(reply.request(), new URL(reply.url()))) return;
    const body = await reply.json().catch(() => null);
    if (reply.status() < 200 || reply.status() > 299) {
      saw.job = { ...saw.job, http: reply.status(), ...(replyCodes.has(body?.code) ? { code: body.code } : {}) };
      return;
    }
    if (!jobStatuses.has(body?.status)) return;
    const error =
      body.failureReason === "preview_context_refreshing"
        ? body.failureReason
        : body.error
          ? (jobErrors.get(body.error) ?? "unlisted")
          : undefined;
    saw.job = { status: body.status, ...(error ? { error } : {}) };
  } catch {
    /* A reply without a readable job leaves the last status in place. */
  }
}

// Reads the progress state now. A build without data-progress still writes data-state, with failures folded into "error".
const readProgress = (tab) =>
  tab
    .locator("main.cms-preview-progress")
    .evaluateAll((nodes) => nodes[0]?.getAttribute("data-progress") ?? nodes[0]?.getAttribute("data-state") ?? null)
    .catch(() => null);

// Caps a progress read of a page that does not answer; diagnostic reads only.
const readCap = () => new Promise((resolve) => setTimeout(resolve, 1_000, null).unref());

// Admin's terminal progress states mean it stopped without opening the preview.
function watchAdminStop(tab, onStop) {
  const timer = setInterval(
    () =>
      void readProgress(tab).then((state) => {
        if (settledStates.has(state)) {
          clearInterval(timer);
          onStop();
        }
      }),
    1_000,
  );
  return timer;
}

// Receipts carry statuses, fixed place names and Admin progress state names only: never configured
// hosts, paths, bodies or page text. The sign-in stage alone adds Admin's heading and alert (readScreen),
// and the file name of a built Admin script that failed to load (watchAdminLoads). The editor stage adds that
// name and the title of an Admin error screen from a fixed list (watchEditorStop).
function place(value, { admin, preview }) {
  try {
    const url = new URL(value);
    if (url.href === "about:blank") return "about:blank";
    if (url.origin === admin) return "admin";
    if (url.origin === preview) return "preview";
  } catch {
    /* An unreadable address is reported as other. */
  }
  return "other";
}

function failureName(text) {
  return typeof text === "string" && /^net::ERR_[A-Z0-9_]{1,60}$/.test(text) ? text : "failed";
}

// Admin writes its preview state on the progress page it opens before navigation.
const progressStates = new Set([
  "preparing",
  "requesting",
  "waiting",
  "pending",
  "building",
  "refreshing",
  "refresh-failed",
  "opening",
  "error",
  "session-slow",
  "updating",
]);
const settledStates = new Set(["refresh-failed", "error", "session-slow", "updating"]);
// The preview operation's own errors; session-slow reports the session request.
const previewErrorStates = new Set(["refresh-failed", "error", "updating"]);

// A fast session failure can arrive before Admin moves the tab, so give it up to 5 s to settle.
// Coordinator ruling (Nov. 24, 2026): the tab can still show an earlier state after a refused
// session when the job takes longer than 5 s; the session status already names that cause.
async function describePopup(popup, origins) {
  if (!popup) return null;
  const deadline = Date.now() + 5_000;
  for (;;) {
    const where = place(popup.url(), origins);
    const state = where !== "about:blank" ? null : await Promise.race([readProgress(popup), readCap()]);
    const progress = progressStates.has(state) ? state : null;
    if (where !== "about:blank" || settledStates.has(progress) || Date.now() >= deadline)
      return { place: where, progress };
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

async function main() {
  let browser;
  let result = { ok: false, code: "preview_smoke_configuration_invalid" };
  try {
    const [environment, mode] = process.argv.slice(2);
    if (
      process.env.DEBUG ||
      process.env.PWDEBUG ||
      process.env.NODE_OPTIONS ||
      process.argv.length > 4 ||
      (mode !== undefined && !["--check-config", "--wait"].includes(mode))
    )
      throw new Error();
    const settings = previewSmokeSettings(environment, process.env);
    delete process.env.CMS_PREVIEW_SMOKE_CREDENTIAL;
    if (mode === "--check-config") {
      result = { ok: true, code: "preview_smoke_configuration_ready" };
    } else {
      const late = mode === "--wait" ? await waitForAdminFiles(settings) : null;
      if (late) {
        result = { ok: false, code: "admin_files_unavailable", request: late };
        throw new Error();
      }
      result = { ok: false, code: "browser_unavailable" };
      const { chromium } = createRequire(import.meta.url)("@playwright/test");
      browser = await launchCmsBrowser(chromium);
      const wait = mode === "--wait" ? DEPLOY_WAIT : {};
      result = await retryPreviewRefresh((spent) =>
        checkSignedInPreview(browser, settings, {
          ...wait,
          previewMs: (wait.previewMs ?? PREVIEW_HANG_BACKSTOP_MS) - spent,
        }),
      );
    }
  } catch {
    /* Browser errors and settings never enter the smoke receipt. */
  } finally {
    await browser?.close().catch(() => {});
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
  if (!result.ok) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
