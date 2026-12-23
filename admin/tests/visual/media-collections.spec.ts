import { expect, test, type Page, expectSamePlace } from "./fixtures";
import type { MediaCollectionSummary } from "../../src/lib/media-collections";
import type { MediaAssetRef } from "../../src/lib/media-identity";

async function openCollectionSpecimen(page: Page, id: string, width: number): Promise<void> {
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`/gallery.html?embed=${id}&presentation=text`);
}

async function expectNoPageOverflow(page: Page): Promise<void> {
  expect(await page.evaluate(() =>
    document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
  )).toBe(true);
}

const privateDestination: MediaCollectionSummary = {
  id: "a".repeat(64), name: "Personal selects", scope: "private", description: "", color: "slate",
  lifecycle: "active", version: 1, membershipVersion: 1, cover: null, canEdit: true, itemCount: 0,
  createdAt: "2026-11-20T12:00:00.000Z", updatedAt: "2026-11-20T12:00:00.000Z",
};
const sharedDestination: MediaCollectionSummary = {
  ...privateDestination, id: "b".repeat(64), name: "Team selects", scope: "all_staff", itemCount: undefined,
};

async function servePickerCollections(page: Page) {
  const writes: { collectionId: string; present: boolean; refs: MediaAssetRef[] }[] = [];
  await page.route("**/cmsListMediaCollections", async route => {
    const { scope } = route.request().postDataJSON();
    await route.fulfill({ json: {
      success: true, nextCursor: null, hasMore: false,
      collections: scope === "shared" ? [] : [scope === "private" ? privateDestination : sharedDestination],
    } });
  });
  await page.route("**/cmsSetMediaCollectionItems", async route => {
    const { collectionId, present, refs } = route.request().postDataJSON();
    writes.push({ collectionId, present, refs });
    await route.fulfill({ json: {
      success: true, changed: true, replayed: false, collectionId, version: 2, membershipVersion: 2,
      changedRefs: refs, hiddenChangedCount: 0,
    } });
  });
  return writes;
}

for (const width of [1280, 390]) {
  test(`Keyboard adds an image and video to one collection at ${width}px`, async ({ page }) => {
    const writes = await servePickerCollections(page);
    await openCollectionSpecimen(page, "media-favorites-grid", width);
    const grid = page.getByRole("grid", { name: "Favorite media" });
    await grid.getByRole("button", { name: /^Station image, image/ }).press("Space");
    await grid.getByRole("button", { name: /^Archive interview, video/ }).press("Space");
    const trigger = page.getByRole("group", { name: "Favorite selection" })
      .getByRole("button", { name: "Add to collection", exact: true });
    await trigger.press("Enter");

    const picker = page.getByRole("dialog", { name: "Add selected to collection" });
    const close = picker.getByRole("button", { name: "Close Add selected to collection", exact: true });
    await expect(close).toBeFocused();
    const personal = picker.getByRole("radio", { name: /Personal selects/ });
    const team = picker.getByRole("radio", { name: /Team selects/ });
    await expect(personal).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(personal).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(picker).toBeHidden();
    await expect(trigger).toBeFocused();
    expect(writes).toEqual([]);

    await trigger.press("Enter");
    await expect(personal).toBeVisible();
    await expect(team).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(personal).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(team).toBeChecked();
    await page.keyboard.press("Tab");
    const add = picker.getByRole("button", { name: "Add to collection", exact: true });
    await expect(add).toBeFocused();
    await expectNoPageOverflow(page);
    await page.keyboard.press("Enter");
    await expect(picker).toBeHidden();
    await expect(trigger).toBeFocused();
    expect(writes).toEqual([{
      collectionId: sharedDestination.id, present: true,
      refs: [{ backend: "r2", id: "gallery-image" }, { backend: "s3", sourceId: "archive", id: "gallery-video" }],
    }]);
  });

  test(`Collections list exposes Status and Scope at ${width}px`, async ({ page }) => {
    await openCollectionSpecimen(page, "media-collections-list", width);
    await expect(page.getByRole("heading", { level: 2, name: "Collections" })).toBeVisible();

    const filters = page.getByRole("group", { name: "Applied filters" });
    await expect(filters.getByRole("button", { name: "Edit filter Status: Archived" })).toBeVisible();
    await expect(filters.getByRole("button", { name: "Edit filter Scope: All staff" })).toBeVisible();
    await expect(filters).toContainText("on this page");
    await expect(page.getByRole("button", { name: /^Archived pledge drive/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Retired station IDs/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Old draft package/ })).toHaveCount(0);

    await page.getByRole("button", { name: "Filter, 2 applied" }).click();
    const dialog = page.getByRole("dialog", { name: "Filter" });
    await expect(dialog.getByRole("button", { name: "Status" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Scope" })).toBeVisible();
    await dialog.getByRole("button", { name: "Status" }).click();
    await expect(dialog.getByRole("group", { name: "Status" })
      .getByRole("checkbox", { name: "Archived" })).toBeChecked();
    await dialog.getByRole("button", { name: "All filters" }).click();
    await dialog.getByRole("button", { name: "Scope" }).click();
    await expect(dialog.getByRole("group", { name: "Scope" })
      .getByRole("checkbox", { name: "All staff" })).toBeChecked();

    await expectNoPageOverflow(page);
  });

  test(`Keyboard opens, creates in and moves a nested collection at ${width}px`, async ({ page }) => {
    await openCollectionSpecimen(page, "media-collections-detail", width);
    const inside = page.getByRole("region", { name: "Collections inside" });
    await inside.getByRole("button", { name: /^Budget hearing/ }).press("Enter");
    await expect(page.getByRole("heading", { name: "Budget hearing", exact: true })).toBeVisible();
    const path = page.getByRole("navigation", { name: "Collection path" });
    await expect(path.getByRole("button", { name: "Statehouse reporting package" })).toBeVisible();
    await expect(inside.getByRole("button", { name: /^Witness interviews/ })).toBeVisible();
    await inside.getByRole("button", { name: "New collection inside" }).press("Enter");
    await expect(page.getByRole("heading", { name: "New collection inside Budget hearing" })).toBeVisible();
    await expectNoPageOverflow(page);
    await inside.getByRole("button", { name: "Close new collection" }).press("Enter");

    const trigger = page.getByRole("button", { name: "Move", exact: true });
    await trigger.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Move Budget hearing" });
    const move = dialog.getByRole("button", { name: "Move here" });
    await expect(move).toBeEnabled();
    await dialog.getByRole("button", { name: "New reporting package" }).press("Enter");
    await expect(dialog.getByRole("heading", { name: "New reporting package" })).toBeFocused();
    await expect(dialog.getByText("No collections inside.")).toBeVisible();
    await expectNoPageOverflow(page);
    await move.press("Enter");
    // This move changes who has access, so the dialog lists the people first.
    await expect(dialog.getByRole("list", { name: "Access changes" })).toBeVisible();
    await expectNoPageOverflow(page);
    const confirm = dialog.getByRole("button", { name: "Move and change access", exact: true });
    await confirm.focus();
    await confirm.press("Enter");
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
    await expect(path.getByRole("button", { name: "New reporting package" })).toBeVisible();
    await expect(path.getByRole("button", { name: "Statehouse reporting package" })).toHaveCount(0);
    await expectNoPageOverflow(page);
  });

  test(`Keyboard shares a collection, changes access and removes it at ${width}px`, async ({ page }) => {
    await openCollectionSpecimen(page, "media-collection-share", width);
    const trigger = page.getByRole("button", { name: "Share", exact: true });
    await trigger.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Share Statehouse reporting package" });
    const people = dialog.getByRole("heading", { name: "People with access" });
    await expect(people).toBeVisible();
    const person = dialog.getByRole("combobox", { name: "Staff member" });
    await person.press("ArrowDown");
    await expect(dialog.getByRole("listbox").getByRole("option")).toHaveCount(4);
    await person.pressSequentially("che");
    await person.press("Enter");
    await expect(person).toHaveValue("Riley Chen, Contributor");
    const list = dialog.getByRole("list");
    const top = async () => (await list.boundingBox())?.y;
    const place = await top();
    await dialog.getByRole("button", { name: "Share", exact: true }).press("Enter");
    await expect(dialog.locator("footer").getByRole("status")).toHaveText("Saved. Riley Chen can view.");
    await dialog.getByLabel("Access for Riley Chen").selectOption({ label: "Can organize" });
    await expect(dialog.locator("footer").getByRole("status")).toHaveText("Saved. Riley Chen can view and organize.");
    expectSamePlace(await top(), place);
    await expectNoPageOverflow(page);
    await dialog.getByRole("button", { name: "Remove Riley Chen" }).press("Enter");
    await expect(dialog.locator("footer").getByRole("status")).toHaveText("Saved. Riley Chen no longer has access.");
    await expect(people).toBeFocused();
    await dialog.getByRole("button", { name: "Done", exact: true }).press("Enter");
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
  });

  test(`Keyboard sorts a collection and the next visit keeps the order at ${width}px`, async ({ page }) => {
    await openCollectionSpecimen(page, "media-collections-detail", width);
    const names = page.getByRole("grid", { name: "Collection media" }).getByRole("button", { name: /, (image|video|PDF)/ });
    await expect(names.first()).toHaveAccessibleName(/^Statehouse newsroom still/);
    const sort = page.getByRole("toolbar", { name: "Library controls" }).getByRole("button", { name: /^Sort/ });
    await sort.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("radio", { name: "Date added" })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("radio", { name: "Name" })).toBeChecked();
    await expect(page.getByRole("radio", { name: "A–Z" })).toBeChecked();
    await expect(names.first()).toHaveAccessibleName(/^Archive interview excerpt/);
    await page.keyboard.press("Escape");
    await expect(sort).toBeFocused();
    await page.reload();
    await expect(names.first()).toHaveAccessibleName(/^Archive interview excerpt/);
  });

  test(`Collections detail keeps mixed controls and viewer bodies at ${width}px`, async ({ page }) => {
    await openCollectionSpecimen(page, "media-collections-detail", width);
    const grid = page.getByRole("grid", { name: "Collection media" });
    await expect(grid).toBeVisible();
    await expect(grid.getByRole("button", { name: /^Statehouse newsroom still, image/ })).toBeVisible();
    await expect(grid.getByRole("button", { name: /^Archive interview excerpt, video/ })).toBeVisible();
    await expect(grid.getByRole("button", { name: /^Field production guide, PDF/ })).toBeVisible();
    await expect(grid.getByRole("button", { name: "Unavailable item", exact: true })).toBeVisible();

    await grid.getByRole("button", { name: "More actions: Statehouse newsroom still" }).click();
    const itemMenu = page.getByRole("menu", { name: "Statehouse newsroom still" });
    await expect(itemMenu.getByRole("menuitem", { name: "Remove from collection" })).toBeVisible();
    await expect(itemMenu.getByRole("menuitem", { name: "Add to collection" })).toHaveCount(0);
    await page.keyboard.press("Escape");

    await grid.getByRole("checkbox", { name: "Select Statehouse newsroom still" }).click();
    await grid.getByRole("checkbox", { name: "Select unavailable collection item" }).click();
    const selection = page.getByRole("group", { name: "Collection selection" });
    await expect(selection).toContainText("2 of 30 selected");
    await expect(selection.getByRole("button", { name: "Remove from collection" })).toBeVisible();
    await expect(selection.getByRole("button", { name: "Add to collection" })).toHaveCount(0);
    await selection.getByRole("button", { name: "Clear selection" }).click();
    await expect(selection).toHaveCount(0);

    await page.getByRole("toolbar", { name: "Library controls" })
      .getByRole("button", { name: "Display" }).click();
    const display = page.getByRole("dialog", { name: "Display" });
    await expect(display).toBeVisible();
    await display.getByRole("radio", { name: "List" }).click();
    await page.keyboard.press("Escape");
    await expect(grid).toHaveAttribute("data-layout", "list");
    const unavailableRow = grid.getByRole("row", { name: /Unavailable item/ });
    await expect(unavailableRow).toBeVisible();
    await expect(unavailableRow.getByRole("button", { name: "Unavailable item", exact: true })).toBeVisible();

    await grid.getByRole("button", { name: /^Statehouse newsroom still, image/ }).click();
    let viewer = page.getByRole("dialog", { name: "Statehouse newsroom still" });
    const nextFile = async (position: string) => {
      if (width === 390) {
        await viewer.getByRole("button", { name: "More preview actions", exact: true }).click();
        const menu = page.getByRole("menu", { name: "More preview actions" });
        await expect(menu).toContainText(`Current results · ${position}`);
        await expect(menu.getByRole("menuitem", { name: "Add to collection" })).toHaveCount(0);
        return menu.getByRole("menuitem", { name: /^Next file/ });
      }
      await expect(viewer.getByRole("group", { name: "Step through this page" })).toContainText(position);
      return viewer.getByRole("button", { name: "Next file" });
    };
    await expect(viewer.getByRole("region", { name: "Image viewer" })).toBeVisible();
    let next = await nextFile("1 of 3");
    await expect(viewer.getByRole("button", { name: "Add to collection" })).toHaveCount(0);

    await next.click();
    viewer = page.getByRole("dialog", { name: "Archive interview excerpt" });
    await expect(viewer.getByRole("region", { name: "Video viewer" })).toBeVisible();
    next = await nextFile("2 of 3");
    await expect(viewer.locator(".media-preview-header-facts")).toContainText("Archive");
    await expect(viewer.getByRole("toolbar", { name: "Preview actions" }).getByRole("button", { name: "Download", exact: true })).toBeVisible();

    await next.click();
    viewer = page.getByRole("dialog", { name: "Field production guide" });
    await expect(viewer.getByRole("region", { name: "Document viewer" })).toBeVisible();
    next = await nextFile("3 of 3");
    await expect(viewer).toContainText("A preview is not available for this PDF.");
    if (width === 390) {
      await expect(next).toHaveAttribute("aria-disabled", "true");
      await expect(next).toContainText("Last file in these results.");
      await next.focus();
      await next.press("Enter");
      await expect(page.getByRole("menu", { name: "More preview actions" })).toBeVisible();
      await expect(viewer).toBeVisible();
      await page.keyboard.press("Escape");
    } else {
      await expect(next).toBeDisabled();
    }

    await expectNoPageOverflow(page);
  });
}

test("Image picker restores the card action or falls back to the card after adding", async ({ page }) => {
  await servePickerCollections(page);
  await openCollectionSpecimen(page, "media-browsing", 1280);
  const grid = page.getByRole("grid");
  const image = grid.getByRole("button", { name: /^NJ Spotlight News, image/ });
  const directAction = grid.getByRole("button", { name: "Add to collection: NJ Spotlight News", exact: true });
  const picker = page.getByRole("dialog", { name: "Add selected to collection" });
  await image.hover();
  await directAction.click();
  await picker.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(picker).toBeHidden();
  await expect(directAction).toBeFocused();

  await image.press("Space");
  const trigger = page.getByRole("group", { name: "Media selection" })
    .getByRole("button", { name: "Add to collection", exact: true });
  await trigger.press("Enter");
  const personal = picker.getByRole("radio", { name: /Personal selects/ });
  await expect(personal).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(personal).toBeFocused();
  await page.keyboard.press("Space");
  await page.keyboard.press("Tab");
  await expect(picker.getByRole("button", { name: "Add to collection", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(picker).toBeHidden();
  await expect(trigger).toHaveCount(0);
  await expect(image).toBeFocused();
});

test("Empty collections offer browse actions only when the collection can be organized", async ({ page }) => {
  await openCollectionSpecimen(page, "media-collections", 390);
  const browseImages = page.getByRole("button", { name: "Browse images", exact: true });
  const browseVideos = page.getByRole("button", { name: "Browse videos", exact: true });
  await page.getByRole("button", { name: /^New reporting package/ }).press("Enter");
  await expect(page.getByText("This collection is empty", { exact: true })).toBeVisible();
  await expect(browseImages).toBeEnabled();
  await expect(browseVideos).toBeEnabled();
  await browseImages.press("Enter");
  await expect(page.getByRole("heading", { name: "New reporting package", exact: true })).toHaveCount(0);

  await page.getByRole("button", { name: /^Reporting team selects/ }).press("Enter");
  await expect(page.getByText("No accessible items to show", { exact: true })).toBeVisible();
  await expect(browseImages).toBeEnabled();
  await expect(browseVideos).toBeEnabled();

  await openCollectionSpecimen(page, "media-collections-list", 390);
  await page.getByRole("button", { name: /^Archived pledge drive/ }).press("Enter");
  await expect(page.getByRole("button", { name: "Restore collection", exact: true })).toBeVisible();
  await expect(browseImages).toHaveCount(0);
  await expect(browseVideos).toHaveCount(0);
});

test("Collections controls stay usable when the list scrolls on narrow and short screens", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 501 });
  await page.goto("/gallery.html?embed=media-collections-list&presentation=text");
  const filter = page.getByRole("button", { name: "Filter, 2 applied" });
  const lastCollection = page.getByRole("button", { name: /^Retired station IDs/ });
  await expect(filter).toBeVisible();
  await expect(lastCollection).toBeVisible();
  // The loaded rows use additional font faces that can still reflow the page.
  await page.evaluate(async () => { await document.fonts.ready; });
  const filterDocumentTop = () => filter.evaluate(button => button.getBoundingClientRect().top + window.scrollY);
  const beforeScroll = await filterDocumentTop();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  // A shorter list can end before the filter leaves the viewport. At this
  // height it must move with the document rather than sticking over its rows.
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0);
  await expect.poll(async () => Math.abs(await filterDocumentTop() - beforeScroll)).toBeLessThanOrEqual(1);
  await expect(lastCollection).toBeInViewport();

  await page.setViewportSize({ width: 640, height: 390 });
  const display = page.getByRole("button", { name: "Display", exact: true });
  await expect(display).toBeInViewport();
  await display.click();
  await expect(page.getByRole("dialog", { name: "Display" })).toBeVisible();
  await expectNoPageOverflow(page);
});
