import { expect, test, type Locator, type Page } from "@playwright/test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { errors } from "playwright";
import { freezeGallery, GALLERY_PATH, routeGalleryFixtures } from "../visual/capture";
import { routeVideoLibraryFixture } from "../visual/video-library-fixtures";
import { galleryShotIds, readBaseline, SHIFT_WIDTHS, type ShiftResult } from "./shift-results.ts";

// Boardwalk layout shift on a slow connection (#1036). Every specimen in the gallery
// registry loads at 1280 and 390 px over Lighthouse's mobile network profile with the cache
// off, then takes its main click. Each phase must stay at or below its recorded
// baseline. An unlisted specimen starts with a 0.00 limit.
//
// Loading specimens hold their data for DATA_DELAY_MS (gallery ?delay=), so the swap from
// the loading shape to loaded content is part of the load phase.

const DATA_DELAY_MS = 1500;
// Lighthouse's simulated mobile connection: 150 ms round trip, 1.6 Mbps down, 750 kbps up.
const NETWORK = { offline: false, latency: 150, downloadThroughput: (1638.4 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 };
// The page is settled once no request is open and nothing has moved for this long.
const QUIET_MS = 1500;
const SETTLE_LIMIT_MS = 10_000;

type ClickTarget = { role: "button" | "tab" | "link" | "combobox" | "radio"; name: string | RegExp };

/**
 * The main click on a screen, by accessible role and name. A specimen without an entry
 * takes the first actionable tab, button or form control in the content area.
 */
const MAIN_CLICKS: Partial<Record<string, ClickTarget>> = {
  "account-settings-email": { role: "radio", name: "Everything" },
  "analytics": { role: "tab", name: "Content performance" },
  // The row "..." menu opens over the list; the rows below must not move.
  "content-library": { role: "button", name: "Transit funding explained actions" },
  "cost-ledger-wide": { role: "tab", name: "History" },
  "guide-unsaved-changes": { role: "button", name: "Save and leave" },
  "lead-media-picker": { role: "radio", name: "Videos" },
  "lead-media-picker-videos": { role: "radio", name: "Images" },
  // A quick view loads another set of rows; the heading's buttons come first on the page.
  // The result of the copy shows beside the button, and the question stays in place.
  "load-saved-version": { role: "button", name: "Copy my text" },
  "loading-content-library": { role: "button", name: /^Assigned to me/ },
  "loading-posts": { role: "button", name: /^Assigned to me/ },
  "media-collections": { role: "button", name: "New collection" },
  "media-collections-list": { role: "button", name: "Filter, 2 applied" },
  "media-collections-filter": { role: "button", name: "Status" },
  "media-collections-detail": { role: "button", name: "Pin Statehouse reporting package" },
  "media-collections-nested": { role: "button", name: "Move" },
  "media-collection-archived": { role: "button", name: "Delete collection" },
  "media-collection-share": { role: "button", name: "Share" },
  "media-collection-picker": { role: "button", name: "Cancel" },
  "media-collection-shared-link": { role: "button", name: "Open clip Opening interview" },
  // Choosing another file swaps the details beside the list; the first control would close the dialog.
  "media-search-all": { role: "button", name: "Try again: Videos" },
  "media-search-all-empty": { role: "button", name: "Try again: Videos" },
  // Turning the page off replaces the address and the texts above the form.
  "my-space": { role: "button", name: "Turn off my page" },
  "media-upload-dialog": { role: "button", name: /^storm-surge-long-branch\.mp4/ },
  // The tray's own control: Collapse at desktop widths, the summary pill on phones.
  "media-upload-progress": { role: "button", name: /^(?:Collapse upload tray|Open upload details,)/ },
  "newsroom-home": { role: "button", name: "Customize Home shortcuts" },
  "page-directory": { role: "button", name: "Home actions" },
};

// Buttons the default must not press: they would reload or leave the page.
const DEFAULT_CLICK_SKIP = /\b(?:reload|sign out|log out|open in new tab|download)\b/i;

const ids = galleryShotIds();
const baseline = readBaseline();

test.beforeEach(async ({ context, baseURL }) => {
  // Specimen-specific page routes take precedence over this network boundary.
  await context.route((url) => url.origin !== baseURL, (route) => route.abort());
  // The preview serves these public seed images. Aborting them would measure
  // the failed-image fallback in a specimen that expects the images to load.
  await context.route(
    (url) => url.origin === "https://njpbs.org" && /^\/brand\/(spotlight|starthere)\/[\w-]+\.(jpg|webp)$/.test(url.pathname),
    (route) => {
      const { pathname } = new URL(route.request().url());
      return route.fulfill({ status: 302, headers: { location: new URL(pathname, baseURL).href } });
    },
  );
});

test("the specimen list matches the gallery registry", async ({ page }) => {
  // Use a single embed. Mounting the gallery index would start every fixture at once.
  await page.goto(`${GALLERY_PATH}?embed=${ids[0]}`, { waitUntil: "domcontentloaded" });
  const published = await page.waitForFunction(() => window.__ADMIN_GALLERY_SPECIMENS__?.map((shot) => shot.id));
  const registry = (await published.jsonValue()) as string[];
  expect(ids).toEqual(registry);
  expect(Object.keys(baseline).filter((id) => !registry.includes(id)), "Remove baselines for retired specimens").toEqual([]);
});

test("a move that the first code makes still counts", async ({ page, context, baseURL }) => {
  // Text in the page before the code, which the code then moves. Without the paint before the code, nobody sees the move.
  await page.route((url) => url.pathname === GALLERY_PATH, async (route) => {
    const response = await route.fetch();
    const html = (await response.text()).replace('<div id="gallery-root">', '<p id="shell" style="height:200px;margin:0">Before the code</p>$&');
    await route.fulfill({ response, body: html });
  });
  await page.addInitScript(() => {
    const state = { entries: [] as ShiftEntry[], last: 0 };
    window.__boardwalkLayoutShift = state;
    new PerformanceObserver((list) => {
      for (const { startTime, value, hadRecentInput } of list.getEntries() as unknown as ShiftRecord[])
        state.entries.push({ startTime, value, hadRecentInput, moved: [] });
    }).observe({ type: "layout-shift", buffered: true });
    // The gallery's first code sets this when it runs.
    Object.defineProperty(window, "__ADMIN_GALLERY_SPECIMENS__", {
      set: () => { document.querySelector<HTMLElement>("#shell")!.style.marginTop = "80px"; },
    });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", NETWORK);
  await sendFirstCodeAfterPaint(page, baseURL!);
  await page.goto(`${GALLERY_PATH}?embed=${ids[0]}`, { waitUntil: "load" });
  await expect(page.locator("#shell")).toHaveCSS("margin-top", "80px");
  await expect.poll(async () => (await score(page, 0)).cls).toBeGreaterThan(0.01);
});

type ShiftEntry = { startTime: number; value: number; hadRecentInput: boolean; moved: string[] };
type ShiftRecord = Omit<ShiftEntry, "moved"> & {
  sources: { node: Node | null; previousRect: DOMRectReadOnly; currentRect: DOMRectReadOnly }[];
};

declare global {
  interface Window {
    __boardwalkLayoutShift: { entries: ShiftEntry[]; last: number };
  }
}

for (const id of ids) {
  for (const width of SHIFT_WIDTHS) {
    test(`${id} at ${width}`, async ({ page, context, baseURL }, testInfo) => {
      const net = { open: 0, last: Date.now() };
      const touch = (delta: number) => { net.open += delta; net.last = Date.now(); };
      page.on("request", () => touch(1));
      page.on("requestfinished", () => touch(-1));
      page.on("requestfailed", () => touch(-1));

      const pageStatusFixture = await routeGalleryFixtures(page, id, { delay: DATA_DELAY_MS });
      if (["video-library", "shell-video-library", "shell-media-sources-loading", "shell-recycle-bin"].includes(id)) {
        await routeVideoLibraryFixture(page, DATA_DELAY_MS);
      }
      if (id === "custom-shelves") {
        // The shelf loads gallery artwork through the same throttled preview server.
        await page.route("https://image.pbs.org/contentchannels/*.jpg", (route) =>
          route.fulfill({ status: 302, headers: { location: new URL("/brand/spotlight/about.jpg", baseURL).href } }),
        );
      }
      await freezeGallery(page, id);
      await page.addInitScript(() => {
        const state = { entries: [] as ShiftEntry[], last: performance.now() };
        window.__boardwalkLayoutShift = state;
        const name = (node: Node | null) => {
          const element = node instanceof Element ? node : node?.parentElement;
          if (!element) return "removed element";
          const classes = [...element.classList].map((item) => `.${item}`).join("");
          return `${element.localName}${classes} "${(node?.textContent ?? "").trim().slice(0, 40)}"`;
        };
        const box = ({ x, y, width, height }: DOMRectReadOnly) => `${x},${y} ${width}x${height}`;
        new PerformanceObserver((list) => {
          for (const { startTime, value, hadRecentInput, sources } of list.getEntries() as unknown as ShiftRecord[]) {
            const moved = sources.map((source) => `${name(source.node)} from ${box(source.previousRect)} to ${box(source.currentRect)}`);
            state.entries.push({ startTime, value, hadRecentInput, moved });
            state.last = performance.now();
          }
        }).observe({ type: "layout-shift", buffered: true });
      });
      await page.setViewportSize({ width, height: width >= 1024 ? 900 : 844 });
      const cdp = await context.newCDPSession(page);
      await cdp.send("Network.enable");
      await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
      await cdp.send("Network.emulateNetworkConditions", NETWORK);

      await sendFirstCodeAfterPaint(page, baseURL!);
      const query = new URLSearchParams({ embed: id, delay: String(DATA_DELAY_MS) });
      if (pageStatusFixture) query.set("pageStatusFixture", "1");
      await page.goto(`${GALLERY_PATH}?${query}`, { waitUntil: "load" });
      // A dialog-only specimen renders through a portal, outside the gallery root.
      await page.locator("#gallery-root > *").or(page.getByRole("dialog")).first().waitFor({ state: "attached" });
      let navigated = false;
      page.on("framenavigated", (frame) => { if (frame === page.mainFrame()) navigated = true; });
      await settle(page, net);
      const load = await score(page, 0);

      let click: Score | null = null;
      let clicked: string | null = null;
      const target = await mainClick(page, id);
      if (target) {
        clicked = await describe(target);
        const clickStart = await page.evaluate(() => performance.now());
        await target.click();
        await settle(page, net);
        expect(navigated, `the click on ${clicked} left the page; give ${id} a main click in MAIN_CLICKS`).toBe(false);
        click = await score(page, clickStart);
      }

      const result: ShiftResult = { id, width, load: round(load.cls), click: click === null ? null : round(click.cls), clicked };
      mkdirSync(testInfo.project.outputDir, { recursive: true });
      writeFileSync(`${testInfo.project.outputDir}/${id}@${width}.json`, `${JSON.stringify(result)}\n`);
      testInfo.annotations.push({ type: "layout-shift", description: JSON.stringify(result) });

      const limit = baseline[id]?.[width];
      expect.soft(result.load, `CLS on load${load.moved}`).toBeLessThanOrEqual(limit?.load ?? 0);
      if (click === null || result.click === null) {
        expect(limit?.click ?? null, "The specimen lost its recorded click target").toBeNull();
      } else {
        expect.soft(result.click, `CLS after clicking ${clicked}${click.moved}`).toBeLessThanOrEqual(limit?.click ?? 0);
      }
    });
  }
}

// Compare and report CLS to the nearest hundredth, the precision of the 0.00 target.
const round = (value: number) => Math.round(value * 100) / 100;

/** The phase's CLS, and a line for each element that moved, for the failure message. */
type Score = { cls: number; moved: string };

async function score(page: Page, phaseStart: number): Promise<Score> {
  const entries = await page.evaluate(() => window.__boardwalkLayoutShift.entries);
  let first = -Infinity;
  let previous = -Infinity;
  let sum = 0;
  let max = 0;
  let lines = "";
  // CLS is the largest session window: less than one second between shifts
  // and less than five seconds from the start. Chrome excludes recent input.
  for (const { startTime, value, hadRecentInput, moved } of entries) {
    if (hadRecentInput || startTime < phaseStart) continue;
    if (startTime - previous >= 1_000 || startTime - first >= 5_000) {
      first = startTime;
      sum = 0;
    }
    previous = startTime;
    sum += value;
    max = Math.max(max, sum);
    for (const element of moved) lines += `\n  ${Math.round(startTime)} ms, ${value.toFixed(4)}: ${element}`;
  }
  return { cls: max, moved: lines };
}

/**
 * The first code of the gallery is the same 2 MB for each specimen, and on the slow network it was most of the time of
 * a test. It comes from the disk instead. It waits until the styles are in and the page has had two frames after that,
 * so a page still paints before its code, and a move that the code makes still counts. All else stays slow.
 */
async function sendFirstCodeAfterPaint(page: Page, baseURL: string): Promise<void> {
  const html = readFileSync("dist-gallery/gallery.html", "utf8");
  const first = new Set([...html.matchAll(/(?:src|href)="([^"]+\.js)"/g)].map((match) => match[1]));
  expect(first.size, "gallery.html names its first code").toBeGreaterThan(0);
  await page.route((url) => url.origin === baseURL && first.has(url.pathname), async (route) => {
    await page.evaluate(() => new Promise<void>((done) => {
      const styled = () => document.readyState !== "loading" &&
        [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].every((link) => link.sheet);
      const check = () => {
        if (styled()) requestAnimationFrame(() => requestAnimationFrame(() => done()));
        else requestAnimationFrame(check);
      };
      check();
    }));
    await route.fulfill({ path: `dist-gallery${new URL(route.request().url()).pathname}` });
  });
}

async function settle(page: Page, net: { open: number; last: number }): Promise<void> {
  const start = Date.now();
  await expect.poll(async () => {
    if (net.open > 0 || Date.now() - Math.max(net.last, start) < QUIET_MS) return false;
    return page.evaluate((quiet) => document.fonts.status === "loaded" &&
      performance.now() - window.__boardwalkLayoutShift.last >= quiet, QUIET_MS);
  }, { timeout: SETTLE_LIMIT_MS, message: "The specimen should settle after its requests, fonts and layout shifts" }).toBe(true);
}

async function mainClick(page: Page, id: string): Promise<Locator | null> {
  const named = MAIN_CLICKS[id];
  if (named) return page.getByRole(named.role, { name: named.name, exact: true });
  const dialog = page.getByRole("dialog").filter({ visible: true }).last();
  if (await dialog.count()) return firstActionable(dialog);
  const main = page.getByRole("main").filter({ visible: true }).first();
  return (await main.count() ? await firstActionable(main) : null) ?? firstActionable(page);
}

async function firstActionable(surface: Locator | Page): Promise<Locator | null> {
  const controls = [
    surface.getByRole("tab", { selected: false }),
    surface.getByRole("button").and(surface.locator(":not([aria-pressed=true], [aria-current=page], [aria-current=true])")),
    surface.getByRole("checkbox"),
    surface.getByRole("radio", { checked: false }),
    surface.getByRole("switch"),
    surface.getByRole("combobox"),
  ];
  for (const group of controls) {
    for (const candidate of await group.all()) {
      if (!(await candidate.isVisible()) || !(await candidate.isEnabled())) continue;
      if (DEFAULT_CLICK_SKIP.test(await describe(candidate))) continue;
      try {
        // A fixture may leave an overlay open. A covered control is visible but cannot be clicked.
        await candidate.click({ trial: true, timeout: 500 });
        return candidate;
      } catch (error) {
        if (!(error instanceof errors.TimeoutError)) throw error;
      }
    }
  }
  return null;
}

async function describe(target: Locator): Promise<string> {
  const label = (await target.getAttribute("aria-label")) ?? (await target.innerText()).trim();
  return label.replace(/\s+/g, " ").slice(0, 60);
}
