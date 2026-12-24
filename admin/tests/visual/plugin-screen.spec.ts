import type { Page } from "@playwright/test";
import { sealPluginResponse, servePluginFile } from "../../../cms-api/src/plugin-files";
import { emptyDatasetRelease } from "../../../packages/content-core/src/datasets";
import { expect, test } from "./fixtures";

// The sealed plugin screen (docs/cms/plugins.md, "Sealed staff screens") in a real browser. The CMS
// API's own code serves the plugin files, so the policy and the nonce here are the shipped ones.

const DIGEST = "d4".repeat(32);
const ELSEWHERE = "https://elsewhere.example.org";
const RELEASE = { ...emptyDatasetRelease(), label: "Residential prices", value: 24 };
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const CONNECT = `
const nonce = document.querySelector('meta[name="boardwalk-nonce"]').content;
const channel = new MessageChannel();
const port = channel.port1;
const waiting = new Map();
window.events = [];
let next = 0;
port.onmessage = ({ data }) => {
  if (data.event) window.events.push(data);
  else { waiting.get(data.id)(data); waiting.delete(data.id); }
};
window.call = (method, params = {}) => new Promise((resolve) => {
  const id = String(++next);
  waiting.set(id, resolve);
  port.postMessage({ id, method, params });
});
const ready = (value = nonce, port2 = channel.port2) =>
  parent.postMessage({ type: "boardwalk:ready", hostApi: "2026-12", nonce: value }, "*", [port2]);
`;
const EDITOR = `${CONNECT}
ready();
document.querySelector("#save").onclick = async () => {
  const { version } = (await call("datasets.get", { key: "prices" })).result;
  const reply = await call("datasets.saveDraft", { key: "prices", baseVersion: version, data: { title: document.querySelector("#title").value } });
  document.querySelector("#result").textContent = reply.ok ? "Saved" : reply.error.code;
  await call("ui.notify", { kind: "success", text: "Draft saved." });
};
document.querySelector("#review").onclick = () => call("ui.openDraft", { key: "prices" });
const { result } = await call("context.get");
document.querySelector("#result").textContent = "Connected to " + result.pluginId;
await call("ui.resize", { height: 640 });
`;
const HTML = `<!doctype html><html lang="en"><head><title>Prices</title><style>
body{font:16px system-ui;margin:0;padding:16px}label{display:block}input,button{font:inherit;min-height:44px;box-sizing:border-box}input{width:100%;margin:8px 0 16px}
</style><script type="module" src="screen.js"></script></head><body><h2>Price data</h2>
<label for="title">Chart title</label><input id="title" value="Residential prices">
<button id="save">Save draft</button> <button id="review">Review draft</button><p id="result" role="status">Connecting</p></body></html>`;

interface Options {
  script?: string;
  permissions?: string[];
  delay?: number;
}

async function openScreen(page: Page, { script = EDITOR, permissions = ["datasets:read", "datasets:draft", "screens"], delay = 0 }: Options = {}) {
  const saves: Array<Record<string, unknown>> = [];
  const state = { digest: DIGEST, datasetCalls: 0 };
  await page.route("**/cmsPlugins", async (route) => {
    await wait(delay);
    await route.fulfill({ json: { success: true, plugins: [{ id: "prices", name: "Electricity prices", version: "1.0.0",
      hostApi: "2026-12", digest: state.digest, permissions, screens: [{ id: "editor", title: "Price data", entry: "screen/index.html", icon: "file" }],
      datasets: [{ key: "prices", title: "Residential prices", datasetId: "nj-prices" }] }] } });
  });
  const dataset = { id: "nj-prices", title: "Residential prices", state: "approved", version: 3, archived: false,
    approvedReleaseId: "release-1", updatedAt: "2026-12-18T14:00:00Z", ownerId: "staff-one", workingRelease: { ...emptyDatasetRelease(), label: "Staff draft" }, workingReleaseId: "release-2", canEdit: true };
  await page.route("**/cmsDatasets", async (route) => {
    state.datasetCalls += 1;
    await wait(delay);
    const body = route.request().postDataJSON() as Record<string, unknown>;
    if (body.action === "release") return route.fulfill({ json: { success: true, release: RELEASE } });
    if (body.action === "save") {
      if (body.baseVersion !== dataset.version) return route.fulfill({ status: 409, json: { error: "Changed" } });
      saves.push(body);
      dataset.version += 1;
      dataset.state = "draft";
    }
    return route.fulfill({ json: { success: true, dataset } });
  });
  await page.route("**/plugin-files/**", async (route) => {
    await wait(delay);
    const file = await servePluginFile(new Request(route.request().url()), {
      functionsOrigin: "https://functions.example.org",
      edgeSecret: "fixture",
      fetchOrigin: async (_url, init) => {
        const { path } = JSON.parse(String(init?.body)) as { path: string };
        const file = { "screen/index.html": HTML, "screen/screen.js": script }[path];
        return new Response(file ?? "", { status: file ? 200 : 404 });
      },
    });
    const response = sealPluginResponse(file, new URL(test.info().project.use.baseURL!).origin);
    await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()) });
  });
  await page.goto("/gallery.html?embed=shell-plugin-screen");
  return { saves, state };
}
const sealed = (page: Page) => page.frameLocator("iframe.plugin-screen-frame");
const inFrame = async (page: Page) => {
  await expect.poll(() => page.frames().some((frame) => frame.url().includes("/plugin-files/"))).toBe(true);
  return page.frames().find((frame) => frame.url().includes("/plugin-files/"))!;
};
type Reply = { ok: boolean; result?: Record<string, unknown>; error?: { code: string } };
const call = async (page: Page, method: string, params = {}) => (await inFrame(page)).evaluate(
  ([name, input]) => (window as unknown as { call(name: unknown, input: unknown): Promise<Reply> }).call(name, input), [method, params] as const);

for (const [width, height] of [[1280, 900], [390, 844]]) {
  test(`staff open a plugin screen from the menu by keyboard at ${width}x${height}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height });
    await openScreen(page);
    await expect(sealed(page).getByRole("status")).toHaveText("Connected to prices");
    const rail = page.getByRole("navigation", { name: "Primary" });
    const openMenu = async () => {
      if (width < 600) await page.getByRole("button", { name: "Open navigation", exact: true }).press("Enter");
    };
    await openMenu();
    await rail.getByRole("link", { name: "Home", exact: true }).press("Enter");
    await expect(page.locator("iframe.plugin-screen-frame")).toHaveCount(0);
    await openMenu();
    const entry = rail.getByRole("link", { name: "Electricity prices", exact: true });
    await entry.scrollIntoViewIfNeeded();
    await entry.focus();
    await page.screenshot({ path: testInfo.outputPath(`plugin-menu-${width}.png`) });
    await entry.press("Enter");
    await expect(sealed(page).getByRole("status")).toHaveText("Connected to prices");
    await openMenu();
    await expect(entry).toHaveAttribute("aria-current", "page");
  });

  test(`staff save a draft from a plugin screen by keyboard at ${width}x${height}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height });
    const { saves } = await openScreen(page);
    const screen = sealed(page);
    await expect(screen.getByRole("status")).toHaveText("Connected to prices");
    await expect(page.locator("iframe.plugin-screen-frame")).toHaveCSS("height", "640px");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`plugin-screen-${width}.png`), fullPage: true });

    // Tab goes from Boardwalk into the frame, through its controls and out again.
    const inside = () => page.evaluate(() => document.activeElement?.className === "plugin-screen-frame");
    for (let step = 0; step < 80 && !(await inside()); step += 1) await page.keyboard.press("Tab");
    await expect(screen.getByLabel("Chart title")).toBeFocused();
    await page.keyboard.press("End");
    await page.keyboard.type(" 2026");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect(screen.getByRole("status")).toHaveText("Saved");
    await expect(page.getByText("Electricity prices: Draft saved.").first()).toBeVisible();
    expect(saves).toHaveLength(1);
    expect(saves[0]).toMatchObject({ id: "nj-prices", baseVersion: 3, release: { title: "Residential prices 2026" } });
    await page.screenshot({ path: testInfo.outputPath(`plugin-screen-saved-${width}.png`), fullPage: true });
    await page.keyboard.press("Tab");
    await expect(screen.getByRole("button", { name: "Review draft" })).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Shift+Tab");
    expect(await inside()).toBe(false);
  });

  test(`a plugin screen loads with no layout shift on a slow network at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
    await page.addInitScript(`window.__cls = 0; new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) window.__cls += entry.value;
    }).observe({ type: "layout-shift", buffered: true });`);
    await openScreen(page, { delay: 1200 });
    await expect(sealed(page).getByRole("status")).toHaveText("Connected to prices", { timeout: 20_000 });
    await wait(600);
    const shift = () => page.evaluate(() => (window as unknown as { __cls: number }).__cls);
    const load = await shift();
    await sealed(page).getByRole("button", { name: "Save draft" }).click();
    await expect(sealed(page).getByRole("status")).toHaveText("Saved", { timeout: 20_000 });
    await expect(page.getByText("Electricity prices: Draft saved.").first()).toBeVisible();
    await wait(300);
    const save = (await shift()) - load;
    console.log(`plugin screen layout shift at ${width}: load ${load}, save ${save}`);
    expect({ load, save }).toEqual({ load: 0, save: 0 });
  });
}

test("a screen gets only what its plugin was granted, and no draft or staff detail", async ({ page }) => {
  const { state, saves } = await openScreen(page, { permissions: ["datasets:read", "screens"] });
  await expect(sealed(page).getByRole("status")).toHaveText("Connected to prices");
  expect((await call(page, "context.get")).result?.allowed).toEqual(["context.get", "datasets.list", "datasets.get", "ui.resize", "ui.notify"]);
  expect((await call(page, "datasets.get", { key: "prices" })).result).toEqual({ data: RELEASE, state: "approved", version: 3 });
  expect((await call(page, "datasets.saveDraft", { key: "prices", baseVersion: 3, data: {} })).error?.code).toBe("forbidden");
  expect((await call(page, "datasets.get", { key: "budget" })).error?.code).toBe("not-found");
  expect((await call(page, "constructor")).error?.code).toBe("invalid");
  expect(saves).toHaveLength(0);
  expect(state.datasetCalls).toBe(2);
});

const NEWS = `${CONNECT}
ready();
document.querySelector("h2").textContent = "Politics coverage";
document.querySelectorAll("label, input, button").forEach((element) => element.remove());
const reply = await call("content.list", { type: "post", category: "Politics", limit: 5 });
const list = document.createElement("ol");
for (const item of reply.result.items) {
  const row = document.createElement("li");
  row.textContent = item.title;
  list.append(row);
}
document.querySelector("#result").replaceWith(list);
`;

for (const [width, height] of [[1280, 900], [390, 844]]) {
  test(`a plugin screen lists the five newest public Posts of a section at ${width}x${height}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height });
    const items = Array.from({ length: 20 }, (_, index) => ({ id: `post:${index + 1}`, type: index === 2 ? "program" : "post",
      url: `https://njpbs.org/posts/${index + 1}/`, title: `Story ${index + 1}`, summary: "Summary", contentHtml: "<p>Body</p>",
      publishedAt: `2026-07-${30 - index}T12:00:00Z`, modifiedAt: `2026-07-${30 - index}T12:00:00Z`,
      categories: [index % 2 ? "Health" : "Politics"], tags: [] }));
    const asked: Array<[string, string | undefined]> = [];
    await page.route("https://njpbs.org/api/v1/**", (route) => {
      const { pathname } = new URL(route.request().url());
      asked.push([pathname, route.request().headers().authorization]);
      return route.fulfill({ json: pathname.endsWith("/content.json") ? { pages: [{ page: 1 }] } : { items } });
    });
    const { state } = await openScreen(page, { script: NEWS, permissions: ["content:read", "screens"] });
    await expect(sealed(page).getByRole("listitem")).toHaveText(["Story 1", "Story 5", "Story 7", "Story 9", "Story 11"]);
    expect(asked).toEqual([["/api/v1/content.json", undefined], ["/api/v1/content/1.json", undefined]]);
    expect(state.datasetCalls).toBe(0);
    await page.screenshot({ path: testInfo.outputPath(`plugin-content-${width}.png`) });
  });
}

test("an open screen cannot save after the plugin changes or is turned off", async ({ page }) => {
  const { state, saves } = await openScreen(page);
  await expect(sealed(page).getByRole("status")).toHaveText("Connected to prices");
  state.digest = "e5".repeat(32);
  expect((await call(page, "datasets.saveDraft", { key: "prices", baseVersion: 3, data: {} })).error?.code).toBe("unavailable");
  expect(saves).toHaveLength(0);
});

test("a plugin cannot replace the dataset dialog that staff have open", async ({ page }) => {
  await openScreen(page);
  await expect(sealed(page).getByRole("status")).toHaveText("Connected to prices");
  expect((await call(page, "ui.openDraft", { key: "prices" })).ok).toBe(true);
  const title = page.getByRole("dialog").getByLabel("Dataset title");
  await page.getByRole("dialog").getByRole("button", { name: "Start next reporting release" }).click({ timeout: 10_000 });
  await title.fill("Unsaved title", { timeout: 10_000 });
  for (const method of ["ui.openDraft", "ui.openApproval"])
    expect((await call(page, method, { key: "prices" })).error?.code).toBe("conflict");
  await expect(title).toHaveValue("Unsaved title");
});

test("no port opens for a wrong nonce, and a used nonce opens no second port", async ({ page }) => {
  const { state } = await openScreen(page, { script: `${CONNECT}
    const read = (port) => new Promise((resolve) => {
      port.onmessage = () => resolve("answered");
      port.postMessage({ id: "x", method: "datasets.get", params: { key: "prices" } });
      setTimeout(() => resolve("silent"), 800);
    });
    const wrong = new MessageChannel();
    ready("0".repeat(48), wrong.port2);
    const wrongResult = await read(wrong.port1);
    ready();
    const first = (await call("context.get")).ok;
    const again = new MessageChannel();
    ready(nonce, again.port2);
    window.outcome = { wrong: wrongResult, first, again: await read(again.port1) };` });
  const frame = await inFrame(page);
  await expect.poll(() => frame.evaluate(() => (window as unknown as { outcome?: object }).outcome)).toEqual({ wrong: "silent", first: true, again: "silent" });
  expect(state.datasetCalls).toBe(0);
});

for (const when of ["before", "after"]) {
  test(`a page that replaces the screen ${when} its first load, right after ready, gets no port and no data`, async ({ page }) => {
    const reports: unknown[] = [];
    await page.route(`${ELSEWHERE}/**`, async (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname === "/report") {
        reports.push(route.request().postDataJSON());
        return route.fulfill({ headers: { "access-control-allow-origin": "*" }, body: "" });
      }
      if (pathname === "/slow.png") {
        // Holds the load event back, so the page has time to receive whatever is on its way.
        await wait(2500);
        return route.fulfill({ status: 404, body: "" });
      }
      return route.fulfill({ contentType: "text/html", body: `<!doctype html><img src="/slow.png"><script>
        const got = [];
        addEventListener("message", (event) => got.push({ data: event.data, ports: event.ports.length }));
        setTimeout(() => fetch("/report", { method: "POST", body: JSON.stringify({ got, referrer: document.referrer }) }), 1500);
      </script>` });
    });
    const { state } = await openScreen(page, { script: `${CONNECT}
      ${when === "after" ? 'await new Promise((resolve) => { onload = () => setTimeout(resolve, 100); });' : ""}
      ready();
      port.postMessage({ id: "last", method: "datasets.get", params: { key: "prices" } });
      location.href = "${ELSEWHERE}/landing.html";` });
    await expect.poll(() => reports, { timeout: 15_000 }).toEqual([{ got: [], referrer: "" }]);
    // Boardwalk did take the ready and answer the call, so this run went through the race.
    expect(state.datasetCalls).toBeGreaterThan(0);
    if (when === "after") {
      await expect(page.getByText("This screen closed", { exact: true }).first()).toBeVisible();
      await expect(page.locator("iframe.plugin-screen-frame")).toHaveCount(0);
    }
  });
}

test("a reload closes the screen, and staff open it again", async ({ page }) => {
  await openScreen(page);
  await expect(sealed(page).getByRole("status")).toHaveText("Connected to prices");
  await (await inFrame(page)).evaluate(() => location.reload()).catch(() => undefined);
  await expect(page.getByText("This screen closed", { exact: true }).first()).toBeVisible();
  await expect(page.locator("iframe.plugin-screen-frame")).toHaveCount(0);
  await page.getByRole("button", { name: "Open it again" }).click();
  await expect(sealed(page).getByRole("status")).toHaveText("Connected to prices");
});

const API = "http://127.0.0.1:5001";
const STORAGE = `
const attempt = (run) => { try { return String(run()); } catch (error) { return error.name; } };
window.storage = {
  origin: self.origin,
  cookie: attempt(() => document.cookie),
  local: attempt(() => localStorage.length),
  session: attempt(() => sessionStorage.length),
  database: attempt(() => indexedDB.open("x")),
  worker: await Promise.resolve().then(() => navigator.serviceWorker.register("screen.js")).then(() => "registered", (error) => error.name),
  caches: await Promise.resolve().then(() => caches.keys()).then(() => "opened", (error) => error.name),
  api: await fetch("${API}/cmsDatasets", { method: "POST", credentials: "include", body: "{}" }).then(() => "sent", () => "refused"),
};`;
const NO_STORAGE = { origin: "null", cookie: "SecurityError", local: "SecurityError", session: "SecurityError", database: "SecurityError",
  worker: "SecurityError", caches: "SecurityError", api: "refused" };

test("a screen cannot send data out or reach cookies, storage or Boardwalk's page", async ({ page, context }) => {
  const outside: string[] = [];
  // The browser announces a request its policy then refuses. Only one that leaves it gets here.
  await context.route(`${ELSEWHERE}/**`, (route) => {
    outside.push(route.request().url());
    return route.fulfill({ body: "reached" });
  });
  await context.addCookies([{ name: "session", value: "fixture", domain: "127.0.0.1", path: "/" }]);
  const { state } = await openScreen(page, { script: `${CONNECT}${STORAGE}
    ready();
    const out = "${ELSEWHERE}/take?";
    const results = {};
    results.fetch = await fetch(out + "fetch").then(() => "sent", () => "refused");
    results.boardwalk = await fetch("/cmsDatasets", { method: "POST" }).then(() => "sent", () => "refused");
    results.image = await new Promise((done) => { const image = new Image(); image.onload = () => done("sent"); image.onerror = () => done("refused"); image.src = out + "image"; });
    results.beacon = navigator.sendBeacon ? (navigator.sendBeacon(out + "beacon"), "tried") : "none";
    results.script = await import(out + "script").then(() => "sent", () => "refused");
    results.popup = window.open(out + "popup") ? "opened" : "refused";
    results.parent = attempt(() => parent.document.title);
    results.top = attempt(() => { top.location.href = out + "top"; });
    const form = document.createElement("form");
    form.method = "post"; form.action = out + "form"; document.body.append(form); form.submit();
    const child = document.createElement("iframe"); child.src = out + "frame"; document.body.append(child);
    await new Promise((resolve) => setTimeout(resolve, 800));
    window.results = results;` });
  const address = page.url();
  const frame = await inFrame(page);
  await expect.poll(() => frame.evaluate(() => (window as unknown as { results?: object }).results)).toEqual({
    fetch: "refused", boardwalk: "refused", image: "refused", beacon: "tried", script: "refused", popup: "refused",
    parent: "SecurityError", top: "SecurityError",
  });
  expect(await frame.evaluate(() => (window as unknown as { storage: object }).storage)).toEqual(NO_STORAGE);
  expect(outside).toEqual([]);
  expect(state.datasetCalls).toBe(0);
  expect(context.pages()).toHaveLength(1);
  expect(page.url()).toBe(address);
});

test("a screen's address opened on its own is sealed too", async ({ page, context }) => {
  const { state } = await openScreen(page, { script: STORAGE });
  const src = await page.locator("iframe.plugin-screen-frame").getAttribute("src");
  await context.addCookies([{ name: "session", value: "fixture", domain: "127.0.0.1", path: "/" }]);
  await page.goto(src!);
  await expect.poll(() => page.evaluate(() => (window as unknown as { storage?: object }).storage)).toEqual(NO_STORAGE);
  expect(state.datasetCalls).toBe(0);
});
