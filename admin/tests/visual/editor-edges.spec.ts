import { expect, test } from "./fixtures";

// Titles, labels and check boxes of the Details pane once stood 6 to 8 px beside the fields they
// belong to, and some settings showed large empty boxes (#1731).
test("the titles and rows of the Post details start on the edge of the fields", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/gallery.html?embed=shell-post-mobile-draft");
  const left = async (text: string) => {
    const item = page.locator(".editor-workspace-pane-details").getByText(text, { exact: true }).locator("visible=true").first();
    await expect(item).toBeVisible();
    return (await item.boundingBox())!.x;
  };
  const edge = await left("Published layout");
  for (const text of ["Post identity", "Byline", "Presentation", "Images"]) expect(await left(text), text).toBeCloseTo(edge, 0);
  const box = (await page.getByRole("checkbox", { name: "Skip automatic CTAs" }).boundingBox())!;
  expect((await left("Skip automatic CTAs")) - (box.x + box.width)).toBeCloseTo(8, 0);
});

for (const width of [390, 1280]) {
  test(`Live updates starts on the edge of the article at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/gallery.html?embed=shell-post-saved");
    const start = page.getByRole("button", { name: "Start live blog draft" });
    await expect(start).toBeVisible();
    const article = (await page.locator('.editor-bento-card[data-panel-id="post-live-blog"]').boundingBox())!;
    expect((await start.boundingBox())!.x).toBeCloseTo(article.x, 0);
  });
}

test("the card of a short setting ends with its last field", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/settings-workspace.html?section=public-site-chrome");
  const card = page.locator(".settings-section-fields.settings-card").locator("visible=true").first();
  const last = card.getByText("Applies to web addresses", { exact: false });
  await expect(last).toBeVisible();
  const [outer, inner] = [(await card.boundingBox())!, (await last.boundingBox())!];
  expect(outer.y + outer.height - (inner.y + inner.height)).toBeLessThan(40);
});

test("a short window does not cut the settings card", async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 390 });
  await page.goto("/settings-workspace.html?section=public-site-chrome");
  const card = page.locator(".settings-section-fields.settings-card").locator("visible=true").first();
  await expect(card).toBeVisible();
  expect(await card.evaluate((element) => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(0);
});
