import { expect, type Page } from "@playwright/test";
import { openSpecimen } from "./capture";
import type { MediaFrameState } from "./media-frame-fixtures";

export async function openMediaRefinement(page: Page, width: number, presentation: "icons" | "text" = "icons",
  options: { originalState?: "available" | "archived" | "restoring" | "restored" } = {}) {
  const state: MediaFrameState = { originalState: options.originalState ?? "available", requests: [] };
  await openSpecimen(page, { id: "media-refinement-frame", title: "Media frame", width, presentation }, { normalizeGeneratedIds: false, mediaFrame: state });
  // The workspace opens the saved transcript at every width (#1490).
  if (await page.getByRole("region", { name: "Saved video transcript", exact: true }).isVisible()) {
    await expect.poll(() => page.locator("video").evaluate((video: HTMLVideoElement) => video.readyState)).toBeGreaterThanOrEqual(1);
    return state.requests;
  }
  const action = page.getByRole("button", { name: "Open transcript", exact: true });
  if (await action.isVisible()) await action.click();
  else if (await page.getByRole("button", { name: "Transcript", exact: true }).isVisible()) {
    await page.getByRole("button", { name: "Transcript", exact: true }).click();
  } else {
    await page.getByRole("button", { name: "More preview actions", exact: true }).click();
    await page.getByRole("menuitem", { name: "Transcript", exact: true }).click();
  }
  await expect(page.getByRole("region", { name: "Saved video transcript", exact: true })).toBeVisible();
  await expect.poll(() => page.locator("video").evaluate((video: HTMLVideoElement) => video.readyState)).toBeGreaterThanOrEqual(1);
  return state.requests;
}
