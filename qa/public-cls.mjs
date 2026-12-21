/* global Element: readonly, MutationObserver: readonly, Node: readonly, window: readonly */
// Playwright runs the observer and page callbacks in Chrome's browser context.
import { writeFile } from "node:fs/promises";
import { chromium } from "../site/node_modules/playwright/index.mjs";
import { scenarios, viewports } from "./public-cls-scenarios.mjs";
import { startStream } from "./public-cls-stream.mjs";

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

const upstream = process.env.PUBLIC_CLS_URL ?? "http://127.0.0.1:4618";
// A phase ends when the page is quiet, not after a fixed time. Quiet means no
// same-origin request in flight, fonts loaded, no timer due within 3 s,
// no running finite animation, and two frames with no DOM change, no scroll
// and no new layout shift. The old fixed waits (2.6 s after load, 1.2 s after
// the scroll, 2 s after each click) covered timers up to those lengths; 3 s
// covers them all. A page that never goes quiet fails instead of passing.
// SHORT_TIMER_MS sorts timers by the time left, so a long timer counts once
// it is close to firing; it ends no wait. The lab pages set no timer of 3 s
// or less; the shortest was 10,683 ms (one full run on Dec. 15, 2026).
const SHORT_TIMER_MS = 3000;
// Hang backstop only: settling took a median 107 ms, at most 2,005 ms, over
// the 80 settles of that run.
const SETTLE_GUARD_MS = 30_000;
// Hang backstop only: the scroll started a median 37 ms, at most 83 ms, after
// the wheel call over the 24 scrolls of that run.
const SCROLL_START_GUARD_MS = 10_000;
const CONCURRENT_RUNS = 4;

function trackShortTimers(limit) {
  const due = new Map();
  const set = window.setTimeout;
  const clear = window.clearTimeout;
  window.setTimeout = function (handler, delay = 0, ...args) {
    if (typeof handler !== "function") return set.call(this, handler, delay, ...args);
    const id = set.call(this, (...callArgs) => {
      due.delete(id);
      handler(...callArgs);
    }, delay, ...args);
    due.set(id, Date.now() + (Number(delay) || 0));
    return id;
  };
  window.clearTimeout = function (id) {
    due.delete(id);
    return clear.call(this, id);
  };
  window.publicPendingTimers = () => {
    const soon = Date.now() + limit;
    return [...due.values()].filter(at => at <= soon).length;
  };
}

async function quietFrames() {
  await window.document.fonts.ready;
  const shifts = window.publicLayoutShifts().length;
  const scroll = [window.scrollX, window.scrollY];
  let changed = false;
  const observer = new MutationObserver(() => { changed = true; });
  observer.observe(window.document, { subtree: true, childList: true, attributes: true, characterData: true });
  await new Promise(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(resolve)));
  observer.disconnect();
  const animating = window.document.getAnimations().some(animation =>
    animation.playState === "running" && Number.isFinite(animation.effect?.getComputedTiming().endTime));
  return !changed && !animating && window.publicPendingTimers() === 0 &&
    window.publicLayoutShifts().length === shifts && window.scrollX === scroll[0] && window.scrollY === scroll[1];
}

// A page call that never returns (a font load that stalls, animation frames
// that stop) ends at the deadline with the fallback, so the settle backstop
// fails the scenario instead of hanging the run.
function untilDeadline(call, deadline, fallback) {
  let stop;
  const late = new Promise(resolve => { stop = setTimeout(resolve, Math.max(0, deadline - Date.now()), fallback); });
  return Promise.race([call.catch(() => fallback), late]).finally(() => clearTimeout(stop));
}

async function settle(page, network) {
  const deadline = Date.now() + SETTLE_GUARD_MS;
  for (;;) {
    const started = network.started;
    // A navigation can replace the document during a check; check again.
    const quiet = await untilDeadline(page.evaluate(quietFrames), deadline, false);
    if (quiet && network.inFlight.size === 0 && network.started === started) return;
    if (Date.now() > deadline) {
      const timers = await untilDeadline(page.evaluate(() => window.publicPendingTimers()), Date.now() + SETTLE_GUARD_MS, "unknown");
      throw new Error(`Page did not settle within ${SETTLE_GUARD_MS} ms: ${network.inFlight.size} requests in flight, ${timers} timers due within ${SHORT_TIMER_MS} ms`);
    }
  }
}

// Requests in flight, from the page's own network events. Other origins are aborted.
async function trackNetwork(cdp) {
  const network = { inFlight: new Set(), started: 0 };
  cdp.on("Network.requestWillBeSent", ({ requestId }) => {
    network.inFlight.add(requestId);
    network.started += 1;
  });
  for (const event of ["Network.loadingFinished", "Network.loadingFailed"]) {
    cdp.on(event, ({ requestId }) => network.inFlight.delete(requestId));
  }
  return network;
}

const documentBox = element => element.evaluate(node => {
  const { x, y, width, height } = node.getBoundingClientRect();
  return [x + window.scrollX, y + window.scrollY, width, height];
});

// The browser clock stands at the scenario's instant; the server built the page
// earlier. Count frames that paint a booking outside its window, from the first
// frame on, so a correction after the first paint fails the check. A booking
// counts when the frame renders it, whatever hides it.
async function installClock(page, clock) {
  if (!clock) return;
  await page.clock.install({ time: clock.at });
  if (clock.cross) return;
  await page.addInitScript(() => {
    window.publicStaleFrames = 0;
    const watch = () => {
      const now = Date.now();
      for (const node of window.document.querySelectorAll(".underwriting")) {
        if (node.checkVisibility() && (now < Date.parse(node.dataset.startsAt) || now >= Date.parse(node.dataset.endsAt))) {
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
async function checkBookings(page, clock, network) {
  if (!clock) return;
  if (clock.cross) {
    await page.clock.fastForward(clock.cross);
    await settle(page, network);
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
  // Each run reads the site through its own streaming proxy (public-cls-stream.mjs).
  const stream = await startStream(upstream);
  const { base } = stream;
  let page;
  try {
    await context.addInitScript(installObserver);
    // The lab covers public markup, the site's own resources and player placement.
    // Unrelated third-party uptime does not decide the result of a source check.
    await context.route(url => url.origin !== base, route => route.abort());
    page = await context.newPage();
    await installClock(page, scenario.clock);
    await page.addInitScript(trackShortTimers, SHORT_TIMER_MS);
    const cdp = await context.newCDPSession(page);
    const network = await trackNetwork(cdp);
    stream.attach(cdp, page);
    await cdp.send("Network.enable");
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false, latency: 400, downloadThroughput: 50_000, uploadThroughput: 50_000,
    });
    const response = await page.goto(new URL(scenario.path, base).href, { waitUntil: "load", timeout: 35_000 });
    if (!response?.ok()) throw new Error(`HTTP ${response?.status()}`);
    if (scenario.booking) await page.locator(".underwriting--banner:not([hidden])").first().waitFor({ state: "visible" });
    await settle(page, network);
    await checkBookings(page, scenario.clock, network);
    const read = () => page.evaluate(() => window.publicLayoutShifts());
    const load = await read();
    const initialScroll = await page.evaluate(() => window.scrollY);
    await page.mouse.move(viewport.width / 2, viewport.height / 2);
    await page.mouse.wheel(0, Math.round(viewport.height * 0.75));
    // The wheel call returns before the page handles the event. Wait for the
    // scroll to start, then for the page to go quiet.
    await page.waitForFunction(start => window.scrollY > start, initialScroll, { timeout: SCROLL_START_GUARD_MS })
      .catch(() => { throw new Error("First scroll did not start"); });
    await settle(page, network);
    if (await page.evaluate(() => window.scrollY) <= initialScroll) throw new Error("First scroll did not move the page");
    let previous = await read();
    const scroll = previous.slice(load.length);
    const click = [];
    let clickBoxes;
    for (const [selector, destination, ready] of scenario.steps) {
      const target = page.locator(selector).first();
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
      await settle(page, network);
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
    await stream.close();
  }
}

async function main() {
  const endpoint = process.env.PW_TEST_CONNECT_WS_ENDPOINT;
  const browser = endpoint ? await chromium.connect(endpoint) : await chromium.launch({ channel: "chrome", chromiumSandbox: true });
  const runs = viewports.flatMap(viewport => scenarios
    .filter(scenario => !process.argv[3] || scenario.name === process.argv[3])
    .map(scenario => ({ viewport, scenario })));
  const results = [];
  let errors = 0;
  let next = 0;
  // Each run has its own browser context, network throttle and clock, so runs
  // share only the CPU. The throttled network, not the CPU, sets their pace.
  async function worker() {
    while (next < runs.length) {
      const { viewport, scenario } = runs[next++];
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
  try {
    await Promise.all(Array.from({ length: CONCURRENT_RUNS }, worker));
  } finally {
    await browser.close();
  }
  await writeFile(process.argv[2], `${JSON.stringify(results, null, 2)}\n`);
  if (errors) process.exitCode = 1;
}

await main();
