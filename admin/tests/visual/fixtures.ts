import { readFileSync } from "node:fs";
import { test as base, type BrowserContext, type Locator, type Page } from "@playwright/test";
export * from "@playwright/test";

/** Serve proof fonts on a context or a page with its own request guard. */
export async function installProofFonts(context: BrowserContext | Page): Promise<void> {
  await context.route(/\/brand\/fonts\/PBSSans[\w-]*\.woff2$/, route => {
    const face = route.request().url().endsWith("PBSSans-Black.woff2") ? "Black"
      : route.request().url().endsWith("PBSSans-Bold.woff2") ? "Bold" : "Regular";
    return route.fulfill({ contentType: "font/ttf", headers: { "access-control-allow-origin": "*" },
      body: readFileSync(new URL(`../../../site/src/assets/pdf-fonts/PublicSans-${face}.ttf`, import.meta.url)) });
  });
}

/** Visual proof uses the repository's open fonts instead of a live media server. */
export const test = base.extend<{ proofFonts: void }>({
  proofFonts: [async ({ context }, use) => {
    await installProofFonts(context);
    await use();
  }, { auto: true }],
});

// Text shown on the page, without the polite announcer's spoken copy of a result (#720). The
// announcer repeats each success and warning for screen readers in a visually hidden region.
export function shownText(scope: Page | Locator, text: string | RegExp, options?: { exact?: boolean }): Locator {
  return scope.getByText(text, options).and(scope.locator(":not([data-polite-announcer] *)"));
}
