import { expect, test, type Locator } from "./fixtures";
import { openSpecimen } from "./capture";

// The upload dialog and the Uploads tray (#1490, piece 11): the tray floats over the library and
// never takes a grid column, the upload in progress is the grid's first card, and the dialog fits.

type Box = { x: number; y: number; width: number; height: number };

async function box(locator: Locator): Promise<Box> {
  const value = await locator.boundingBox();
  expect(value).not.toBeNull();
  return value!;
}

function overlaps(a: Box, b: Box) {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

for (const width of [1280, 1024, 820, 390]) {
  test(`the Uploads tray floats over the library at ${width}px`, async ({ page }) => {
    await openSpecimen(page, { id: "media-upload-progress", presentation: "text", title: "Uploads tray", width });

    // Upload stays in reach beside the tray: visible, in the viewport, and not covered.
    const upload = page.getByRole("button", { name: "Upload media" });
    await expect(upload).toBeInViewport();
    await upload.click({ trial: true });

    const grid = page.getByRole("grid", { name: "Images" });
    const uploads = grid.getByRole("row", { name: "Uploads in progress" });
    await expect(uploads.getByRole("heading", { name: "news-desk.png" })).toBeVisible();
    // The upload in progress is the first card, in the grid's first column.
    const firstCard = uploads.locator(".media-upload-card");
    expect(Math.abs((await box(firstCard)).x - (await box(grid)).x)).toBeLessThanOrEqual(1);

    const dock = page.locator(".shell-upload-dock");
    expect(await dock.evaluate((element) => getComputedStyle(element).position)).toBe("fixed");
    const dockBox = await box(dock);
    expect(dockBox.x + dockBox.width).toBeLessThanOrEqual(width);
    expect(dockBox.y + dockBox.height).toBeLessThanOrEqual(width >= 1024 ? 900 : 800);

    if (width >= 1024) {
      // The tray takes no column: the grid keeps the width of its results area and three columns or more.
      const results = page.locator(".media-results");
      expect(Math.abs((await box(grid)).width - (await box(results)).width)).toBeLessThanOrEqual(1);
      const columns = await grid.evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(" ").length);
      expect(columns).toBeGreaterThanOrEqual(3);
      const tray = page.getByRole("region", { name: "Upload progress in the background" });
      await expect(tray.getByRole("button", { name: "Stop news-desk.png" })).toBeVisible();
      await expect(tray.getByRole("button", { name: "Open station-id.png" })).toBeVisible();
      await expect(tray.getByRole("button", { name: "Try again for field-briefing.pdf" })).toBeVisible();
      await expect(tray.getByRole("button", { name: "Remove field-briefing.pdf" })).toBeVisible();

      // A selection's bar stays clear of the tray.
      await page.getByRole("checkbox", { name: "Select Garden State Stories" }).check();
      const selection = page.getByRole("group", { name: /selection/i }).first();
      await expect(selection).toBeVisible();
      await expect.poll(async () => overlaps(await box(selection), await box(tray))).toBe(false);
    } else {
      const pill = page.getByRole("button", { name: /^Open upload details,/ });
      await expect(pill).toBeVisible();
      await pill.click();
      for (const name of ["Try again for field-briefing.pdf", "Remove field-briefing.pdf"]) {
        const action = page.getByRole("button", { name });
        await expect(action).toBeInViewport();
        await action.click({ trial: true });
      }
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
  });
}

for (const width of [1280, 820, 390]) {
  test(`the upload dialog fits with a mixed file list at ${width}px`, async ({ page }) => {
    await openSpecimen(page, { id: "media-upload-dialog", presentation: "text", title: "Upload dialog", width });

    const dialog = page.getByRole("dialog", { name: "Upload media" });
    await expect(dialog).toBeVisible();
    const files = dialog.getByRole("list", { name: "Files to upload" });
    await expect(files.getByRole("listitem")).toHaveCount(5);
    await expect(files.getByText("This file is empty (0 bytes). Export it again from the source, then add it.")).toBeVisible();
    const start = dialog.getByRole("button", { name: /^Start upload \(4 files\)/ });
    await expect(start).toBeVisible();
    await expect(start).toBeEnabled();
    await expect(dialog.getByText("4 files ready · 1 needs attention")).toBeVisible();
    for (const control of [start, dialog.getByRole("button", { name: "Cancel" }), dialog.getByRole("button", { name: "Choose files" })]) {
      await expect(control).toBeInViewport();
      await control.click({ trial: true });
    }
    const dialogBox = await box(dialog);
    expect(dialogBox.x).toBeGreaterThanOrEqual(0);
    expect(dialogBox.x + dialogBox.width).toBeLessThanOrEqual(width);
    expect(dialogBox.y + dialogBox.height).toBeLessThanOrEqual(width >= 1024 ? 900 : 800);
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);

    // What every file starts with is one line until staff ask for its fields.
    const starting = dialog.getByRole("region", { name: "Every file starts with" });
    await expect(starting.getByText(/^Statehouse reporting package · Credit: Shore desk · No license/)).toBeVisible();
    await expect(starting.getByRole("textbox")).toHaveCount(0);
    const change = starting.getByRole("button", { name: "Change what every file starts with" });
    await change.focus();
    await page.keyboard.press("Enter");
    await expect(change).toBeFocused();
    const credit = starting.getByRole("textbox", { name: "Credit for every file" });
    await credit.fill("Beach desk");
    const save = starting.getByRole("button", { name: "Save as my defaults" });
    const before = await box(starting);
    await save.click();
    await expect(starting.getByText(/^These are your defaults/)).toBeVisible();
    expect((await box(starting)).height, "nothing below the button moves").toBe(before.height);
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  });
}
