import { expect, test } from "./fixtures";

// Page text and controls once touched the edge of the work area on some pages, because each page
// set its own margin (#1731). The standard is in src/design-system/layout.css. Remove this check
// when a lint rule or the build refuses a page margin outside that file.
const PAGES = ["shell-home", "content-library", "queue", "media-browsing", "media-favorites", "audio-library", "media-collections", "media-collections-detail", "shell-plugins"];

for (const [width, margin] of [[390, 16], [1920, 24]]) {
  for (const id of PAGES) {
    test(`${id} keeps the page margin at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/gallery.html?embed=${id}&frame=shell`);
      await expect(page.locator(".content-area :is(h1, h2, button, a)").first()).toBeVisible();
      const gaps = await page.locator(".content-area").evaluate((area) => {
        const frame = area.getBoundingClientRect();
        const boxes = [...area.querySelectorAll(":is(h1, h2, h3, p, a, button, input, img, table):not(.sr-only, .sr-only *)")]
          .filter((element) => element.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
          // Text that scrolls sideways in its own box, or floats over the page, has no page margin.
          .filter((element) => {
            for (let parent: Element | null = element; parent && parent !== area; parent = parent.parentElement) {
              const { position, overflowX } = getComputedStyle(parent);
              if (position === "fixed" || (parent !== element && overflowX !== "visible")) return false;
            }
            return true;
          })
          // A button without a visible box meets the margin with its label.
          .map((element) => {
            const { left, right, width, height } = element.getBoundingClientRect();
            const { backgroundColor, borderLeftWidth, paddingLeft, paddingRight } = getComputedStyle(element);
            const open = element.matches("button") && backgroundColor === "rgba(0, 0, 0, 0)";
            const border = parseFloat(borderLeftWidth);
            return {
              left: open ? left + border + parseFloat(paddingLeft) : left,
              right: open ? right - border - parseFloat(paddingRight) : right,
              width,
              height,
            };
          })
          .filter((box) => box.width > 1 && box.height > 1);
        return {
          left: Math.min(...boxes.map((box) => box.left)) - frame.left,
          right: frame.right - Math.max(...boxes.map((box) => box.right)),
          // The tabs can stand on the margin while the grid under them has a second padding.
          records: [...area.querySelectorAll(".media-grid, .media-collection-grid, .table-frame")]
            .filter((element) => element.checkVisibility())
            .map((element) => element.getBoundingClientRect().left - frame.left),
        };
      });
      expect(gaps.left).toBeGreaterThanOrEqual(margin - 0.5);
      expect(gaps.right).toBeGreaterThanOrEqual(margin - 0.5);
      for (const left of gaps.records) expect(left).toBeCloseTo(margin, 0);
      if (!id.startsWith("shell-")) expect(gaps.records.length).toBeGreaterThan(0);
    });
  }
}

// A title or its tools stand 16 px above the list they belong to. The gap comes from the shared
// standard, so a page that sets its own number fails here.
const LISTS = [
  ["browsing-family-shell&family=directory", ".content-studio-layout"],
  ["browsing-family-shell&family=record-list", ".content-studio-layout"],
  ["browsing-family-shell&family=library", ".content-studio-layout"],
  ["queue", ".queue-surface"],
  ["activity-populated", ".activity-surface"],
  ["shell-plugins", ".plugins-library"],
  ["reports-page", ".reports-route"],
] as const;

for (const width of [390, 1440]) {
  for (const [id, root] of LISTS) {
    test(`${id} keeps one gap between the title and the list at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/gallery.html?embed=${id}&frame=shell`);
      const parts = page.locator(root).first();
      await expect(parts).toBeVisible();
      const gaps = () =>
        parts.evaluate((element) => {
          const boxes = [...element.children]
            .filter((child) => child.checkVisibility() && getComputedStyle(child).position !== "absolute")
            .map((child) => child.getBoundingClientRect());
          return boxes.slice(1).map((box, index) => Math.round(box.top - boxes[index].bottom));
        });
      await expect.poll(async () => (await gaps()).length).toBeGreaterThan(0);
      expect(new Set(await gaps())).toEqual(new Set([16]));
    });
  }
}

// A box in a box costs a frame and a margin twice (#1731). Messages, choices and pictures keep their
// own box. The settings frame is a set of panes, so only what stands inside a card counts.
const BOXES = [
  ["admin-settings-public-banner", ".settings-section-inspector .public-banner-status > div"],
  ["account-settings-email", ".control-presentation-preview-panel"],
  ["transcription-keys", ".transcription-credential-form"],
  ["loading-users", ".users-surface .table-frame"],
] as const;

for (const [id, inner] of BOXES) {
  test(`${id} puts no box in its panel`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/gallery.html?embed=${id}&frame=shell`);
    if (id === "transcription-keys") await page.locator(".transcription-credentials > summary").first().click();
    await expect(page.locator(inner).first()).toBeVisible();
    const sides = await page.locator(inner).evaluateAll((elements) =>
      elements.map((element) => {
        const style = getComputedStyle(element);
        return [style.borderLeftWidth, style.borderRightWidth, style.borderBottomWidth];
      }),
    );
    for (const side of sides) expect(side).toEqual(["0px", "0px", "0px"]);
  });
}

test("the record cards of a phone list lie on the page, without a white box behind them", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto("/gallery.html?embed=browsing-family-shell&family=record-list&frame=shell");
  const table = page.locator(".record-list .browse-table");
  await expect(table).toBeVisible();
  for (const box of [table, page.locator(".record-list .table-frame")]) {
    await expect(box).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  }
  expect((await table.locator(".content-index-row").first().boundingBox())!.x).toBeCloseTo(16, 0);
});

for (const width of [390, 1440]) {
  test(`an activity name stands on the middle line of its icon at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/gallery.html?embed=activity-populated&frame=shell");
    const middle = async (selector: string) => {
      const box = (await page.locator(selector).first().boundingBox())!;
      return box.y + box.height / 2;
    };
    await expect(page.locator(".activity-card").first()).toBeVisible();
    expect(Math.abs((await middle(".activity-card h4")) - (await middle(".activity-event-icon")))).toBeLessThan(2);
  });
}

test("no text of an activity card runs under its open button on any phone width", async ({ page }) => {
  await page.goto("/gallery.html?embed=activity-populated&frame=shell");
  await expect(page.locator(".activity-card").first()).toBeVisible();
  for (let width = 360; width <= 480; width += 10) {
    await page.setViewportSize({ width, height: 900 });
    const covered = await page.locator(".activity-card").evaluateAll((cards) => cards.map((card) => {
      const button = card.querySelector("summary")!.getBoundingClientRect();
      return [...card.querySelectorAll("h4, .activity-context-item, .activity-event-time")].filter((part) => {
        const box = part.getBoundingClientRect();
        return box.right > button.left && box.left < button.right && box.bottom > button.top && box.top < button.bottom;
      }).length;
    }));
    expect(covered, `${width}px`).toEqual([0, 0]);
  }
});

test("the names of All content have room on every laptop width", async ({ page }) => {
  await page.goto("/gallery.html?embed=browsing-family-shell&family=library&frame=shell");
  const name = page.locator(".content-library .content-browse-table").getByRole("columnheader", { name: "Name" });
  await expect(name).toBeVisible();
  // The name column was 148px at 1366px, so titles broke inside words.
  for (let width = 1280; width <= 1920; width += 40) {
    await page.setViewportSize({ width, height: 900 });
    expect((await name.boundingBox())!.width, `${width}px`).toBeGreaterThanOrEqual(300);
  }
});

test("the details of a Post move no column of All content", async ({ page }) => {
  await page.goto("/gallery.html?embed=browsing-family-shell&family=library&frame=shell");
  const table = page.locator(".content-library .content-browse-table");
  await expect(table).toBeVisible();
  const columns = () =>
    table.locator("thead th").evaluateAll((cells) => cells.map((cell) => Math.round(cell.getBoundingClientRect().width)));
  const closed = new Map<number, number[]>();
  const widths = [1280, 1366, 1440, 1600, 1920];
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    closed.set(width, await columns());
  }
  // The row shows its commands on hover or focus.
  const details = table.getByRole("button", { name: /^Show details for/ }).first();
  await details.focus();
  await details.press("Enter");
  await expect(table.locator(".content-index-detail-row:not([hidden])")).toHaveCount(1);
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    expect(await columns(), `${width}px`).toEqual(closed.get(width));
  }
});
