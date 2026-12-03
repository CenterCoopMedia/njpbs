import { expect, test } from "@playwright/test";

// jsdom has no layout, so only a browser can prove staff see the notice without scrolling.
for (const [width, height] of [[1920, 1080], [1280, 900], [390, 844]]) {
  test(`the upload notice stays in view at ${width}x${height} when the tray cannot load`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.route("**/ShellUploadTrayView*", (route) => route.abort());
    await page.goto("/gallery.html?embed=shell-home");
    await page.getByRole("main").waitFor();
    // A tall workspace puts the end of the page far below the window.
    await page.addStyleTag({ content: "main::before { content: ''; display: block; height: 2400px; flex: none; }" });
    await page.evaluate(async () => {
      const store = await import(/* @vite-ignore */ `${location.origin}/src/lib/upload-batch-store.ts`);
      const owner = store.newUploadOwner();
      const detach = store.attachUploadOwner(owner);
      store.publishUploadQueue(owner, [{ id: "a", name: "dock.jpg", status: "uploading", asset: null }]);
      detach();
    });
    const notice = page.locator(".inline-message", { hasText: "Upload list unavailable" });
    await expect(notice).toBeVisible();
    await expect(notice).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("button", { name: "Stop upload" })).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  });
}
