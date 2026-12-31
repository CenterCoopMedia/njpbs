import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test as base, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { publicStatusBody } from "../public-site";
import { startClock } from "./capture";
export * from "@playwright/test";

/**
 * Serve the proof fonts and start the fixed time. The `test` below does this for its own context; a test that opens
 * another context, or a page with its own request guard, calls it there.
 */
export async function installProof(context: BrowserContext | Page): Promise<void> {
  await startClock(context);
  await context.route(/\/brand\/fonts\/PBSSans[\w-]*\.woff2$/, route => {
    const face = route.request().url().endsWith("PBSSans-Black.woff2") ? "Black"
      : route.request().url().endsWith("PBSSans-Bold.woff2") ? "Bold" : "Regular";
    return route.fulfill({ contentType: "font/ttf", headers: { "access-control-allow-origin": "*" },
      body: readFileSync(new URL(`../../../site/src/assets/pdf-fonts/PublicSans-${face}.ttf`, import.meta.url)) });
  });
}

// Addresses that specimen records and the Firestore SDK carry. The test gets a failed load, which no check depends on.
const UNANSWERED = [
  /^https:\/\/image\.pbs\.org\/contentchannels\//,
  /^https:\/\/media\.njpbs\.org\/cms-media\//,
  /^https:\/\/www\.youtube-nocookie\.com\/embed\//,
  /^https:\/\/www\.google\.com\/images\/cleardot\.gif/, // the SDK's connection check, after the absent emulator
  /^https?:\/\/[^/]+\.test\//,
];

/** Answers for the public site come from the repository. Any other request outside this machine is refused and listed. */
async function keepLocal(context: BrowserContext, outside: string[]): Promise<void> {
  await context.route(({ hostname }) => !["127.0.0.1", "localhost", "[::1]"].includes(hostname), route => {
    const address = route.request().url();
    const url = new URL(address);
    const json = publicStatusBody(url);
    if (json) return route.fulfill({ json });
    if (url.origin === "https://njpbs.org" && url.pathname.startsWith("/brand/"))
      return route.fulfill({ path: fileURLToPath(new URL(`../../../site/public${url.pathname}`, import.meta.url)) });
    if (!UNANSWERED.some(known => known.test(address))) outside.push(`${route.request().method()} ${address}`);
    return route.abort();
  });
}

/** Visual proof uses the repository's open fonts instead of a live media server, and one fixed start time. */
export const test = base.extend<{ proof: void; local: void }, { outside: string[] }>({
  // Every context comes from this browser, also one that a test opens itself.
  outside: [async ({ browser }, use) => {
    const outside: string[] = [];
    const open = browser.newContext.bind(browser);
    browser.newContext = async options => {
      const context = await open(options);
      await keepLocal(context, outside);
      return context;
    };
    await use(outside);
  }, { scope: "worker", auto: true }],
  local: [async ({ outside }, use) => {
    outside.length = 0;
    await use();
    expect(outside, "Requests outside this machine. Answer them from a fixture.").toEqual([]);
  }, { auto: true }],
  proof: [async ({ context }, use) => {
    await installProof(context);
    await use();
  }, { auto: true }],
});

// Text shown on the page, without the polite announcer's spoken copy of a result (#720). The
// announcer repeats each success and warning for screen readers in a visually hidden region.
export function shownText(scope: Page | Locator, text: string | RegExp, options?: { exact?: boolean }): Locator {
  return scope.getByText(text, options).and(scope.locator(":not([data-polite-announcer] *)"));
}

/**
 * Compares two measurements of one place: numbers, boxes, or lists of them. Use it when the page changed between
 * the two, or when two elements share an edge. Layout works in fractions of a pixel, and a height that a page keeps
 * as a whole number (offsetHeight) differs from the real one by up to one pixel. No person sees that, so the limit is
 * 1 px. A size that the design sets, such as a 44 px target, keeps its exact check.
 */
export function expectSamePlace(after: unknown, before: unknown, part = "place"): void {
  if (typeof before === "number" && typeof after === "number") {
    expect(Math.abs(after - before), `${part}: ${after} is within 1 px of ${before}`).toBeLessThanOrEqual(1);
    return;
  }
  expect(before, `${part} was measured`).toEqual(expect.any(Object));
  expect(after, `${part} was measured again`).toEqual(expect.any(Object));
  const [now, then] = [after, before] as Record<string, unknown>[];
  expect(Object.keys(now), `${part} has the same parts`).toEqual(Object.keys(then));
  for (const key of Object.keys(then)) expectSamePlace(now[key], then[key], `${part}.${key}`);
}
