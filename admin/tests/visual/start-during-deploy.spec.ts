import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

// The real start script of index.html, with small built files that this test answers itself (#2064). In the first
// seconds after a deploy a new file can answer 404, and before this script that gave a blank page.
const SITE = "https://boardwalk.example.org";
const START = /<script data-cfasync="false">[\s\S]*?<\/script>/.exec(readFileSync("index.html", "utf8"))![0];
const PAGE = `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Boardwalk</title>${START}
  <script type="module" crossorigin src="/assets/main-aaaaaaaa.js"></script>
  <link rel="modulepreload" crossorigin href="/assets/react-bbbbbbbb.js">
  <link rel="stylesheet" crossorigin href="/assets/main-cccccccc.css"></head>
  <body><div id="root"></div></body></html>`;
const FILES: Record<string, [type: string, body: string]> = {
  "main-aaaaaaaa.js": ["text/javascript", 'import { start } from "./react-bbbbbbbb.js"; start();'],
  "react-bbbbbbbb.js": ["text/javascript", 'export const start = () => { document.getElementById("root").innerHTML = "<main><h1>Home</h1><input aria-label=Title></main>"; };'],
  "main-cccccccc.css": ["text/css", "h1 { color: rgb(1, 2, 3); }"],
};

const watchShifts = () => {
  const store = window as unknown as { shifts: number };
  store.shifts = 0;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries() as unknown as { value: number }[]) store.shifts += entry.value;
  }).observe({ type: "layout-shift", buffered: true });
};
/** The layout-shift check: nothing that is on screen may move. */
const expectStill = async (page: Page) =>
  expect(await page.evaluate(() => (window as unknown as { shifts: number }).shifts)).toBeLessThan(0.01);

/** Answers 404 for a file until its number of requests is used up. Returns the count of page loads. */
async function serve(page: Page, missing: Record<string, number>) {
  const seen = { loads: 0 };
  await page.addInitScript(watchShifts);
  await page.route(`${SITE}/**`, (route) => {
    const name = new URL(route.request().url()).pathname.replace("/assets/", "");
    if (name === "/") {
      seen.loads += 1;
      return route.fulfill({ contentType: "text/html", body: PAGE });
    }
    if (!FILES[name] || (missing[name] ?? 0) > 0) {
      missing[name] -= 1;
      return route.fulfill({ status: 404, contentType: "text/html", body: "Page not found" });
    }
    const [contentType, body] = FILES[name];
    return route.fulfill({ contentType, body });
  });
  return seen;
}

for (const file of ["main-aaaaaaaa.js", "react-bbbbbbbb.js"]) {
  test(`Boardwalk starts by itself when ${file} comes a few seconds late`, async ({ page }, testInfo) => {
    const seen = await serve(page, { [file]: 4 });
    await page.goto(SITE);
    await expect(page.getByRole("status")).toHaveText("Boardwalk is starting. This can take a moment after an update.");
    await page.screenshot({ path: testInfo.outputPath("starting.png") });
    await expectStill(page);
    await expect(page.getByRole("heading", { name: "Home" })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("status")).toHaveCount(0);
    await expectStill(page);
    expect(seen.loads).toBe(2);
  });
}

test("a late stylesheet joins the running page without a reload", async ({ page }) => {
  const seen = await serve(page, { "main-cccccccc.css": 3 });
  await page.goto(SITE);
  await page.getByRole("textbox", { name: "Title" }).fill("Unsaved words");
  await expect(page.getByRole("heading", { name: "Home" })).toHaveCSS("color", "rgb(1, 2, 3)", { timeout: 15_000 });
  await expect(page.getByRole("textbox", { name: "Title" })).toHaveValue("Unsaved words");
  expect(seen.loads).toBe(1);
});

test("a file that fails after the start does not reload the page", async ({ page }) => {
  const seen = await serve(page, {});
  await page.goto(SITE);
  await page.getByRole("textbox", { name: "Title" }).fill("Unsaved words");
  const answered = page.waitForResponse(/Desk-dddddddd/);
  await page.evaluate(() => {
    for (const rel of ["modulepreload", "script"]) {
      const file = rel === "script"
        ? Object.assign(document.createElement("script"), { type: "module", src: "/assets/Desk-dddddddd.js" })
        : Object.assign(document.createElement("link"), { rel, href: "/assets/Desk-dddddddd.js" });
      document.head.append(file);
    }
  });
  await answered;
  await page.waitForTimeout(2_500);
  await expect(page.getByRole("status")).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Title" })).toHaveValue("Unsaved words");
  expect(seen.loads).toBe(1);
});

test("the last message stays when the files come back but no reload is left", async ({ page }) => {
  await serve(page, { "main-aaaaaaaa.js": 1 });
  await page.addInitScript(() =>
    sessionStorage.setItem("njpbs:start-reloads", JSON.stringify([Date.now(), Date.now(), Date.now()])));
  await page.goto(SITE);
  const button = page.getByRole("button", { name: "Reload the page" });
  await expect(button).toBeVisible();
  await page.waitForTimeout(2_000);
  await expect(button).toBeVisible();
  await expect(page.getByRole("status")).toContainText("Boardwalk could not start.");
  await expectStill(page);
});

test("a check that hangs does not hold the page in the starting message", async ({ page }) => {
  await serve(page, { "main-aaaaaaaa.js": Number.POSITIVE_INFINITY });
  await page.route(`${SITE}/assets/main-aaaaaaaa.js`, (route) => route.request().method() === "HEAD" ? undefined : route.fallback());
  await page.addInitScript(() => sessionStorage.setItem("njpbs:start-reloads", JSON.stringify([Date.now()])));
  await page.goto(SITE);
  await expect(page.getByRole("button", { name: "Reload the page" })).toBeVisible({ timeout: 25_000 });
});

for (const width of [1440, 390]) {
  test(`a lasting fault ends with a message and a button at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 844 });
    await page.clock.install();
    const seen = await serve(page, { "main-aaaaaaaa.js": Number.POSITIVE_INFINITY });
    await page.goto(SITE);
    const button = page.getByRole("button", { name: "Reload the page" });
    await expect(async () => {
      await page.clock.runFor(2_000);
      await expect(button).toBeVisible({ timeout: 50 });
    }).toPass({ timeout: 40_000 });
    await expect(page.getByRole("status")).toContainText("Boardwalk could not start. Check your connection, then reload the page.");
    expect(seen.loads).toBe(2);
    expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await expectStill(page);
    await page.screenshot({ path: testInfo.outputPath(`start-fault-${width}.png`) });
    await page.keyboard.press("Tab");
    await expect(button).toBeFocused();
    await page.keyboard.press("Enter");
    await expect.poll(() => seen.loads).toBe(3);
  });
}
