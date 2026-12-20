import { expect, test } from "./fixtures";
import { openSpecimen } from "./capture";

// After a card delete the page reloads in place: focus goes to the next card once the reloaded
// page is on screen, and Undo puts it on the restored card. It never falls back to search.
for (const width of [1280, 390]) {
  test(`delete and Undo keep focus on the cards at ${width}px`, async ({ page }) => {
    // A slow phone CPU lets a frame run before the reloaded page drops `inert`; without the
    // throttle the old frame-timed focus failed in about 3 runs of 100, with it in about half.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });
    await openSpecimen(page, { id: "audio-library", title: "Media delete focus", width, presentation: "text" }, { normalizeGeneratedIds: false });
    const card = (name: string) => page.locator("[data-media-open]").filter({ hasText: name });
    const search = page.locator("#media-search-input");

    await page.getByRole("button", { name: "More actions: Station interview" }).click();
    await page.getByRole("menuitem", { name: "Delete…" }).click();
    await page.getByRole("dialog", { name: "Delete “Station interview”?" }).getByRole("button", { name: "Delete" }).click();
    await expect(card("Station interview")).toHaveCount(0);
    await expect(card("Station identification")).toBeFocused();
    await expect(search).not.toBeFocused();

    await page.getByRole("button", { name: "Undo" }).click();
    await expect(card("Station interview")).toBeFocused();
    await expect(search).not.toBeFocused();
  });
}
