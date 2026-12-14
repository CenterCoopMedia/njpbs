/* global Element: readonly, Node: readonly, window: readonly */
// Playwright runs the observer and page callbacks in Chrome's browser context.
import { writeFile } from "node:fs/promises";
import { chromium } from "../site/node_modules/playwright/index.mjs";
import { scenarios, viewports } from "./public-cls-scenarios.mjs";

function installObserver() {
  const shifts = [];
  const rect = ({ x, y, width, height }) => [x, y, width, height].map(Math.round);
  const describe = (node) => {
    const parts = [];
    const textNode = node?.nodeType === Node.TEXT_NODE;
    for (let element = textNode ? node.parentElement : node; element instanceof Element && parts.length < 4; element = element.parentElement) {
      const classes = [...element.classList].filter(name => !name.startsWith("astro-")).slice(0, 2);
      parts.unshift(element.localName + (element.id ? `#${element.id}` : "") + classes.map(name => `.${name}`).join(""));
    }
    if (textNode) parts.push("#text");
    return parts.join(" > ") || node?.nodeName;
  };
  const record = entries => {
    for (const entry of entries) shifts.push({
      at: entry.startTime, score: entry.value, input: entry.hadRecentInput,
      sources: entry.sources.map(source => ({ node: describe(source.node),
        from: rect(source.previousRect), to: rect(source.currentRect) })),
    });
  };
  const observer = new PerformanceObserver(list => record(list.getEntries()));
  observer.observe({ type: "layout-shift", buffered: true });
  window.publicLayoutShifts = () => {
    record(observer.takeRecords());
    return shifts;
  };
}

function cls(entries) {
  let start = -Infinity;
  let previous = -Infinity;
  let windowScore = 0;
  let maximum = 0;
  for (const { at, score, input } of entries) {
    if (input) continue;
    if (at - previous >= 1000 || at - start >= 5000) {
      start = at;
      windowScore = 0;
    }
    previous = at;
    windowScore += score;
    maximum = Math.max(maximum, windowScore);
  }
  return maximum;
}

const base = process.env.PUBLIC_CLS_URL ?? "http://127.0.0.1:4618";
const origin = new URL(base).origin;
const settle = (page, milliseconds) => page.waitForTimeout(milliseconds);
const documentBox = element => element.evaluate(node => {
  const { x, y, width, height } = node.getBoundingClientRect();
  return [x + window.scrollX, y + window.scrollY, width, height];
});

// The browser clock stands at the scenario's instant; the server built the page
// earlier. Count frames that paint a booking outside its window, from the first
// frame on, so a correction after the first paint fails the check.
async function installClock(page, clock) {
  if (!clock) return;
  await page.clock.install({ time: clock.at });
  if (clock.cross) return;
  await page.addInitScript(() => {
    window.publicStaleFrames = 0;
    const watch = () => {
      const now = Date.now();
      for (const node of window.document.querySelectorAll(".underwriting:not([hidden])")) {
        if (now < Date.parse(node.dataset.startsAt) || now >= Date.parse(node.dataset.endsAt)) {
          window.publicStaleFrames += 1;
        }
      }
      window.requestAnimationFrame(watch);
    };
    window.requestAnimationFrame(watch);
  });
}

// Cross the boundary in the open page when asked, then require that only live
// bookings show and that the spot is not left empty.
async function checkBookings(page, clock) {
  if (!clock) return;
  if (clock.cross) {
    await page.clock.fastForward(clock.cross);
    await settle(page, 1200);
  }
  const shown = await page.evaluate(() => [...window.document.querySelectorAll(".underwriting:not([hidden])")]
    .map(node => [Date.parse(node.dataset.startsAt), Date.parse(node.dataset.endsAt), Date.now()]));
  if (!shown.length || shown.some(([start, end, now]) => now < start || now >= end)) {
    throw new Error(`Expected only live bookings after the boundary, saw ${JSON.stringify(shown)}`);
  }
  const stale = await page.evaluate(() => window.publicStaleFrames ?? 0);
  if (stale) throw new Error(`${stale} frames painted a booking outside its window`);
}

async function measure(browser, viewport, scenario) {
  const isMobile = viewport.width === 390;
  const context = await browser.newContext({ viewport, isMobile, hasTouch: isMobile });
  let page;
  try {
    await context.addInitScript(installObserver);
    // The lab covers public markup, the site's own resources and player placement.
    // Unrelated third-party uptime does not decide the result of a source check.
    await context.route(url => url.origin !== origin, route => route.abort());
    page = await context.newPage();
    await installClock(page, scenario.clock);
    const cdp = await context.newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false, latency: 400, downloadThroughput: 50_000, uploadThroughput: 50_000,
    });
    const response = await page.goto(new URL(scenario.path, base).href, { waitUntil: "load", timeout: 35_000 });
    if (!response?.ok()) throw new Error(`HTTP ${response?.status()}`);
    if (scenario.booking) await page.locator(".underwriting--banner:not([hidden])").first().waitFor({ state: "visible" });
    await settle(page, 2600);
    await checkBookings(page, scenario.clock);
    const read = () => page.evaluate(() => window.publicLayoutShifts());
    const load = await read();
    const initialScroll = await page.evaluate(() => window.scrollY);
    await page.mouse.move(viewport.width / 2, viewport.height / 2);
    await page.mouse.wheel(0, Math.round(viewport.height * 0.75));
    await settle(page, 1200);
    if (await page.evaluate(() => window.scrollY) <= initialScroll) throw new Error("First scroll did not move the page");
    let previous = await read();
    const scroll = previous.slice(load.length);
    const click = [];
    let clickBoxes;
    for (const [selector, destination, ready, optional] of scenario.steps) {
      const target = page.locator(selector).first();
      // The menu is optional on wide screens. The picker and the resulting
      // pointer choice are required at both widths.
      if (optional && !(await target.isVisible())) continue;
      const before = scenario.preserveClickBox ? await documentBox(target) : undefined;
      if (destination) {
        const [navigation] = await Promise.all([
          page.waitForNavigation({ waitUntil: "load", timeout: 35_000 }), target.click({ timeout: 10_000 }),
        ]);
        if (!navigation?.ok() || page.url() !== new URL(destination, base).href) throw new Error(`Expected ${destination}`);
      } else {
        await target.click({ timeout: 10_000 });
      }
      if (ready) await page.locator(ready).waitFor({ state: "visible", timeout: 10_000 });
      await settle(page, 2000);
      if (before) {
        // CLS excludes the synchronous poster swap because it follows input.
        const after = await documentBox(page.locator(ready));
        clickBoxes = { before, after };
        if (before.some((value, index) => value !== after[index])) {
          throw new Error(`Click changed the player box from [${before}] to [${after}]`);
        }
      }
      const entries = await read();
      click.push(entries.slice(destination ? 0 : previous.length));
      previous = entries;
    }
    return { path: scenario.name, width: viewport.width, load, scroll, click, clickBoxes,
      scores: { load: cls(load), scroll: cls(scroll), click: Math.max(...click.map(cls)) } };
  } catch (error) {
    const state = await page?.evaluate(() => {
      const menu = window.document.querySelector(".nav-toggle");
      const picker = window.document.querySelector("[data-reader-text-size-picker]");
      const choice = picker?.querySelector("label[title='Large text size']");
      function hitTarget(element) {
        if (!element?.getClientRects().length) return null;
        const { x, y, width, height } = element.getBoundingClientRect();
        const hit = window.document.elementFromPoint(x + width / 2, y + height / 2);
        return { x, y, width, height, hit: hit?.localName, classes: hit?.getAttribute("class"), reached: element.contains(hit) };
      }
      return {
        path: window.location.pathname,
        menuVisible: Boolean(menu?.getClientRects().length),
        menuExpanded: menu?.getAttribute("aria-expanded"),
        pickerPresent: Boolean(picker),
        pickerVisible: Boolean(picker?.getClientRects().length),
        pickerOpen: picker?.open,
        pickerReady: window.document.documentElement.hasAttribute("data-reader-text-size-ready"),
        pickerToggle: hitTarget(picker?.querySelector("summary")),
        choice: hitTarget(choice),
      };
    }).catch(() => null);
    const message = String(error).split("\n").slice(0, 10).join(" ");
    throw new Error(state ? `${message}; header state ${JSON.stringify(state)}` : message, { cause: error });
  } finally {
    await context.close();
  }
}

async function main() {
  const endpoint = process.env.PW_TEST_CONNECT_WS_ENDPOINT;
  const browser = endpoint ? await chromium.connect(endpoint) : await chromium.launch({ channel: "chrome", chromiumSandbox: true });
  const results = [];
  let errors = 0;
  try {
    for (const viewport of viewports) {
      for (const scenario of scenarios) {
        if (process.argv[3] && scenario.name !== process.argv[3]) continue;
        try {
          const result = await measure(browser, viewport, scenario);
          results.push(result);
          await writeFile(process.argv[2], `${JSON.stringify(results, null, 2)}\n`);
          console.log(result.width, result.path, ...Object.values(result.scores).map(value => value.toFixed(5)));
        } catch (error) {
          errors += 1;
          console.error(`${viewport.width} ${scenario.path} ${String(error).split("\n").slice(0, 3).join(" ")}`);
        }
      }
    }
  } finally {
    await browser.close();
  }
  await writeFile(process.argv[2], `${JSON.stringify(results, null, 2)}\n`);
  if (errors) process.exitCode = 1;
}

await main();
