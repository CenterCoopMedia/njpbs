import { createHash } from "node:crypto";
import { expect, expectSamePlace, test, type Page } from "./fixtures";

// A video transfer whose Videos panel closed shows in the shell upload tray (#282). jsdom has no
// layout, so only a browser can prove the tray does not move the workspace when it appears or grows.
const PART = "part";
const session = { sessionId: "session", assetId: "video-new", partSize: PART.length, totalParts: 2, expiresAt: "2099-01-01T00:00:00Z", version: 1 };

async function fakeVideoUploads(page: Page) {
  await page.route("**/cmsStartSourceMediaUpload", (route) => route.fulfill({ json: { success: true, upload: session } }));
  // The first part is already stored, so the row holds at half its bytes while part two uploads.
  await page.route("**/cmsResumeSourceMediaUpload", (route) => route.fulfill({ json: { success: true, upload: {
    ...session, originalName: "harbor-interview.mp4", sizeBytes: PART.length * 2, lastModified: 42,
    completedParts: [{ partNumber: 1, etag: "etag-1", checksumSha256: createHash("sha256").update(PART).digest("base64") }],
  } } }));
  await page.route("**/cmsSignSourceMediaUploadParts", (route) => route.fulfill({ json: { success: true, version: 2, parts: [
    { partNumber: 2, url: "https://storage.example.org/part-2", expiresAt: "2099-01-01T00:00:00Z", requiredHeaders: {} },
  ] } }));
  // Part two never finishes, so the screenshot shows a transfer in progress.
  await page.route("https://storage.example.org/**", () => {});
}

/** Staff chose videos on the Videos page, started one, then left. */
async function leaveVideosWithTransfers(page: Page, names: readonly string[], library = "video-library") {
  await page.evaluate(async ({ files, library }) => {
    const store = await import(/* @vite-ignore */ `${location.origin}/src/lib/video-transfer-store.ts`);
    const queue = store.videoTransferQueue("staff", library);
    const close = queue.attach({ current: { getIdToken: async () => "token", presentation: "sheet" } });
    await new Promise<void>((resolve) => {
      if (queue.getSnapshot().ownsQueue) { resolve(); return; }
      const stop = queue.subscribe(() => { if (queue.getSnapshot().ownsQueue) { stop(); resolve(); } });
    });
    const before = queue.getSnapshot().transfers.length;
    queue.addFiles(files.map((name: string) => new File(["part", "part"], name, { type: "video/mp4", lastModified: 42 })));
    if (before === 0) queue.resume(queue.getSnapshot().transfers[0]);
    close();
  }, { files: names, library });
}

for (const [width, height] of [[1280, 900], [390, 844]]) {
  test(`a video transfer stays in the shell upload tray at ${width}x${height} without moving the workspace`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height });
    await fakeVideoUploads(page);
    await page.goto("/gallery.html?embed=shell-home");
    const main = page.getByRole("main");
    await main.waitFor();
    const heading = main.getByRole("heading").first();
    await heading.waitFor();
    const workspaceBefore = await heading.boundingBox();

    await leaveVideosWithTransfers(page, ["harbor-interview.mp4"]);
    const tray = page.getByRole("region", { name: "Upload progress in the background" });
    await expect(tray.getByRole("status")).toHaveText("0 of 1 done");
    expectSamePlace(await heading.boundingBox(), workspaceBefore);
    await page.screenshot({ path: testInfo.outputPath(`after-${width}.png`) });

    // A second video waits for its details review; the tray grows without moving the page.
    await leaveVideosWithTransfers(page, ["council-meeting.mp4"]);
    await expect(tray.getByRole("status")).toHaveText("0 of 2 done");
    expectSamePlace(await heading.boundingBox(), workspaceBefore);

    // Narrow screens list the rows in a drawer that opens from the tray.
    const compact = width < 992;
    if (compact) await tray.getByRole("button", { name: "Open upload details, 0 of 2 done" }).click();
    const rows = compact ? page.getByRole("list", { name: "Uploads" }) : tray;
    await expect(rows.getByRole("button", { name: "Pause harbor-interview.mp4" })).toBeEnabled();
    await expect(rows.getByRole("button", { name: "Cancel harbor-interview.mp4" })).toBeEnabled();
    await expect(rows.getByRole("progressbar", { name: "harbor-interview.mp4 upload progress" })).toHaveAttribute("value", "50");
    await expect(rows.getByRole("button", { name: "Review details for council-meeting.mp4" })).toBeEnabled();
    await page.screenshot({ path: testInfo.outputPath(`after-two-${width}.png`) });
    // The details sheet takes a pointer: staff can close it.
    if (compact) {
      await page.getByRole("button", { name: "Close uploads" }).click();
      await expect(rows).toBeHidden();
    }
  });
}

// The server makes two viewing copies per person at a time. A sent file waits until a place is free,
// then finishes by itself (#2275).
for (const [width, height] of [[1440, 900], [390, 844]]) {
  test(`a sent video waits for its turn and then finishes at ${width}x${height}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height });
    await fakeVideoUploads(page);
    await page.route("https://storage.example.org/**", (route) => route.fulfill({
      headers: { etag: '"etag-2"', "access-control-allow-origin": "*", "access-control-expose-headers": "ETag" } }));
    let free = false;
    let asked = 0;
    await page.route("**/cmsCompleteSourceMediaUpload", (route) => {
      asked += 1;
      return free
        ? route.fulfill({ json: { success: true, asset: { id: "video-new", sourceId: "video-library", name: "Harbor interview", viewingCopy: { state: "processing" } } } })
        : route.fulfill({ status: 429, json: { error: "Wait for your viewing copies to finish", code: "wait_for_turn" } });
    });
    await page.clock.install();
    await page.goto("/gallery.html?embed=shell-home");
    const heading = page.getByRole("main").getByRole("heading").first();
    await heading.waitFor();
    const workspaceBefore = await heading.boundingBox();
    await leaveVideosWithTransfers(page, ["harbor-interview.mp4"]);
    await expect.poll(() => asked).toBe(1);
    const tray = page.getByRole("region", { name: "Upload progress in the background" });
    const compact = width < 992;
    if (compact) await tray.getByRole("button", { name: /Open upload details/ }).click();
    const rows = compact ? page.getByRole("list", { name: "Uploads" }) : tray;
    await expect(rows.getByRole("button", { name: "Cancel harbor-interview.mp4" })).toBeEnabled();
    await page.screenshot({ path: testInfo.outputPath(`waiting-${width}.png`) });
    await expect(rows.getByText("Waiting for its turn. Keep this tab open.")).toBeVisible();
    expectSamePlace(await heading.boundingBox(), workspaceBefore);

    free = true;
    await page.clock.runFor(15_000);
    await expect(rows.getByText("Harbor interview uploaded. Its viewing copy is processing.")).toBeVisible();
    expect(asked).toBe(2);
    await page.screenshot({ path: testInfo.outputPath(`finished-${width}.png`) });
    expectSamePlace(await heading.boundingBox(), workspaceBefore);
  });
}

// A release replaces the build's files. The shell's video rows load with the video store, and a
// failed first load is tried once more, so a dropped request does not hide the uploads.
test("a failed first load of the shell's video rows recovers quietly", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await fakeVideoUploads(page);
  let refused = 0;
  await page.route("**/ShellVideoTransfers*", (route) => {
    if (refused++ === 0) return route.abort();
    return route.continue();
  });
  await page.goto("/gallery.html?embed=shell-home");
  await page.getByRole("main").getByRole("heading").first().waitFor();
  await leaveVideosWithTransfers(page, ["harbor-interview.mp4"]);
  const tray = page.getByRole("region", { name: "Upload progress in the background" });
  await expect(tray.getByRole("button", { name: "Pause harbor-interview.mp4" })).toBeEnabled();
  await expect(page.getByText("Video uploads not shown here")).toHaveCount(0);
  expect(refused).toBeGreaterThan(1);
});

for (const [width, height] of [[1280, 900], [390, 844]]) {
  test(`the video notice stays in view at ${width}x${height} when the video rows cannot load`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height });
    await fakeVideoUploads(page);
    await page.route("**/ShellVideoTransfers*", (route) => route.abort());
    await page.goto("/gallery.html?embed=shell-home");
    const heading = page.getByRole("main").getByRole("heading").first();
    await heading.waitFor();
    const before = await heading.boundingBox();
    await leaveVideosWithTransfers(page, ["harbor-interview.mp4"]);
    const notice = page.locator(".inline-message", { hasText: "Video uploads not shown here" });
    await expect(notice).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("button", { name: "Open Videos" })).toBeInViewport({ ratio: 1 });
    expectSamePlace(await heading.boundingBox(), before);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    await page.screenshot({ path: testInfo.outputPath(`notice-${width}.png`) });
  });
}

// A closed photo upload and failed video rows share one dock: the notice sits above the tray. On
// a short screen a long tray scrolls inside, so the notice keeps Open Videos in view.
for (const [width, height, photos] of [[1280, 900, 1], [390, 844, 1], [1280, 600, 20]]) {
  test(`the video notice and ${photos} photo upload${photos === 1 ? "" : "s"} both stay in view at ${width}x${height}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height });
    await fakeVideoUploads(page);
    await page.route("**/ShellVideoTransfers*", (route) => route.abort());
    await page.goto("/gallery.html?embed=shell-home");
    await page.getByRole("main").getByRole("heading").first().waitFor();
    await page.evaluate(async (count) => {
      const store = await import(/* @vite-ignore */ `${location.origin}/src/lib/upload-batch-store.ts`);
      const owner = store.newUploadOwner();
      const detach = store.attachUploadOwner(owner);
      store.publishUploadQueue(owner, Array.from({ length: count }, (_, index) => (
        { id: `photo-${index}`, name: `dock-${index + 1}.jpg`, status: index === 0 ? "uploading" : "pending", asset: null })));
      store.setUploadBatchRunning(owner, true);
      detach();
    }, photos);
    await leaveVideosWithTransfers(page, ["harbor-interview.mp4"]);
    const open = page.getByRole("button", { name: "Open Videos" });
    const tray = page.getByRole("region", { name: "Upload progress in the background" });
    await expect(open).toBeInViewport({ ratio: 1 });
    await expect(tray).toBeInViewport({ ratio: 1 });
    const button = (await open.boundingBox())!;
    const trayBox = (await tray.boundingBox())!;
    expect(button.y + button.height).toBeLessThanOrEqual(trayBox.y);
    await page.screenshot({ path: testInfo.outputPath(`notice-and-tray-${width}x${height}.png`) });
  });
}

// The title row names one failed file. A long line there must not push the buttons out of the tray.
for (const width of [1440, 1000]) {
  test(`one failed upload keeps every tray button in view at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await fakeVideoUploads(page);
    await page.route("**/cmsSignSourceMediaUploadParts", (route) => route.fulfill({ status: 403, json: { error: "You cannot upload videos." } }));
    await page.goto("/gallery.html?embed=shell-home");
    await page.getByRole("main").getByRole("heading").first().waitFor();
    await leaveVideosWithTransfers(page, ["harbor-interview.mp4"]);
    const tray = page.getByRole("region", { name: "Upload progress in the background" });
    await expect(tray.getByRole("status")).toHaveText("0 of 1 done, not uploaded: harbor-interview.mp4");
    await page.screenshot({ path: testInfo.outputPath(`one-failed-${width}.png`) });
    for (const name of ["Collapse upload tray", "Try again for harbor-interview.mp4", "Cancel harbor-interview.mp4"]) {
      await expect(tray.getByRole("button", { name })).toBeInViewport({ ratio: 1 });
    }
  });
}

// The tray's chunk cannot load: its fallback lists the failed uploads and keeps Stop upload reachable.
test("the upload-list fallback keeps Stop upload in view at 1280x600", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.route("**/ShellUploadTrayView*", (route) => route.abort());
  await page.goto("/gallery.html?embed=shell-home");
  await page.getByRole("main").getByRole("heading").first().waitFor();
  await page.evaluate(async () => {
    const store = await import(/* @vite-ignore */ `${location.origin}/src/lib/upload-batch-store.ts`);
    const owner = store.newUploadOwner();
    const detach = store.attachUploadOwner(owner);
    store.publishUploadQueue(owner, [
      { id: "photo-0", name: "dock-1.jpg", status: "uploading", asset: null },
      ...Array.from({ length: 30 }, (_, index) => ({
        id: `photo-${index + 1}`, name: `harbor-${index + 1}.jpg`, status: "failed" as const,
        message: "The file did not upload. Check the connection and try again.", asset: null })),
    ]);
    detach();
  });
  const message = page.locator(".inline-message", { hasText: "Upload list unavailable" });
  await expect(message).toBeVisible();
  const box = (await message.boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(600);
  const stop = page.getByRole("button", { name: "Stop upload" });
  await stop.scrollIntoViewIfNeeded();
  await expect(stop).toBeInViewport({ ratio: 1 });
});

/** A closed photo upload form left these rows: the first uploading, the rest in the given state. */
async function leavePhotoUploads(page: Page, count: number, rest: "pending" | "failed") {
  await page.evaluate(async ({ count, rest }) => {
    const store = await import(/* @vite-ignore */ `${location.origin}/src/lib/upload-batch-store.ts`);
    const owner = store.newUploadOwner();
    const detach = store.attachUploadOwner(owner);
    store.publishUploadQueue(owner, Array.from({ length: count }, (_, index) => ({
      id: `photo-${index}`, name: `dock-${index + 1}.jpg`, status: index === 0 ? "uploading" : rest, asset: null,
      ...(index > 0 && rest === "failed" ? { message: "The file did not upload. Check the connection and try again." } : {}),
    })));
    store.setUploadBatchRunning(owner, true);
    detach();
  }, { count, rest });
}

// Failed video rows in many libraries make a tall notice; the tray below keeps up to half the dock.
test("a tall video notice leaves the photo upload tray usable at 1280x600", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  await fakeVideoUploads(page);
  await page.route("**/ShellVideoTransfers*", (route) => route.abort());
  await page.goto("/gallery.html?embed=shell-home");
  await page.getByRole("main").getByRole("heading").first().waitFor();
  await leavePhotoUploads(page, 20, "pending");
  // The fake upload resumes harbor-interview.mp4, so every library starts that file.
  for (let library = 1; library <= 10; library += 1) {
    await leaveVideosWithTransfers(page, ["harbor-interview.mp4"], `video-library-${library}`);
  }
  const tray = page.getByRole("region", { name: "Upload progress in the background" });
  await expect(page.getByRole("button", { name: "Open Videos for harbor-interview.mp4 (library 1 of 10)" })).toBeInViewport({ ratio: 1 });
  await expect(tray.getByRole("button", { name: "Collapse upload tray" })).toBeInViewport({ ratio: 1 });
  await expect(tray.getByRole("button", { name: "Stop dock-1.jpg" })).toBeInViewport({ ratio: 1 });
});

// Both chunks fail: the upload-list fallback sits under the video notice and keeps Stop upload reachable.
test("the video notice and the upload-list fallback both stay usable at 1280x600", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  await fakeVideoUploads(page);
  await page.route("**/ShellVideoTransfers*", (route) => route.abort());
  await page.route("**/ShellUploadTrayView*", (route) => route.abort());
  await page.goto("/gallery.html?embed=shell-home");
  await page.getByRole("main").getByRole("heading").first().waitFor();
  await leavePhotoUploads(page, 31, "failed");
  await leaveVideosWithTransfers(page, ["harbor-interview.mp4"]);
  await expect(page.getByRole("button", { name: "Open Videos" })).toBeInViewport({ ratio: 1 });
  const fallback = page.locator(".inline-message", { hasText: "Upload list unavailable" });
  const box = (await fallback.boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(600);
  const stop = page.getByRole("button", { name: "Stop upload" });
  await stop.scrollIntoViewIfNeeded();
  await expect(stop).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("button", { name: "Open Videos" })).toBeInViewport({ ratio: 1 });
});
