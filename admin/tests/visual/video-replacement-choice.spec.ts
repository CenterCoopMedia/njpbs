import { expect, test, expectSamePlace } from "./fixtures";
import { openSpecimen } from "./capture";
import { VIDEO_LIBRARY_RECORD } from "./video-library-fixtures";

// The new file of a video on the site waits. Staff watch it on a slow network, then use it. Nothing on the page moves by itself.
for (const width of [390, 1440]) {
  test(`${width}px lets staff watch and use a waiting file without a layout shift`, async ({ page }) => {
    const current = {
      ...VIDEO_LIBRARY_RECORD, preview: "browser", rightsStatus: "complete", fileVersion: "file-1",
      approvalVersions: { original: "original-1", viewingCopy: "copy-1" },
      viewingCopy: { state: "ready", durationSeconds: 1, width: 1280, height: 720 },
      replacement: { state: "review", requestedAt: null, requestedBy: "Sample editor" },
    };
    const replaced = { ...current, version: 2, fileVersion: "file-2", originalName: "corrected.mp4", replacement: { state: "complete", requestedAt: null, requestedBy: "Sample editor" },
      approvalVersions: { original: "original-2", viewingCopy: "copy-2" } };
    let state: "review" | "complete" = "review";
    const asset = () => (state === "review" ? current : replaced);
    const choices: unknown[] = [];
    await page.route("**/cms*", async route => {
      const request = route.request();
      const endpoint = new URL(request.url()).pathname.split("/").at(-1);
      const reply = async (json: unknown) => {
        await new Promise(resolve => setTimeout(resolve, 400));
        return route.fulfill({ json });
      };
      if (endpoint === "cmsListSourceMedia")
        return reply({ success: true, records: [asset()], nextCursor: null, hasMore: false, total: 1, posters: [] });
      if (endpoint === "cmsGetSourceVideoReplacement") return reply({
        asset: asset(), scope: "file", state, errorCode: null, lastAction: state === "complete" ? "replace" : null,
        candidate: state === "review" ? { id: "waiting-1", originalName: "corrected.mp4" } : null,
        migrationPending: false, transcriptPending: false,
        previous: state === "complete"
          ? { id: "file-1", scope: "file", originalName: "county-interview.mp4", expiresAt: new Date(Date.now() + 86_400_000).toISOString() } : null,
        previousExpired: false, history: [], olderHistory: false,
      });
      if (endpoint === "cmsChooseSourceVideoReplacement") {
        choices.push(request.postDataJSON());
        state = "complete";
        return reply({ asset: asset() });
      }
      if (endpoint === "cmsGetVideoTranscript") return reply({ success: true, cached: false, transcript: { state: "not_requested" } });
      if (endpoint === "cmsListVideoTranscripts") return reply({ success: true, transcripts: [], nextCursor: null });
      if (endpoint === "cmsListMediaFavorites") return reply({ success: true, states: [] });
      if (endpoint === "cmsCreateSourceMediaRead") {
        const { action, replacementId } = request.postDataJSON();
        return reply({ success: true, access: { assetId: current.id, fileVersion: asset().fileVersion, action, url: `https://media.example.test/${replacementId ?? asset().fileVersion}.mp4`,
          expiresAt: "2026-08-20T20:00:00.000Z", mimeType: "video/mp4", disposition: "inline", supportsRange: true, credit: null } });
      }
      return route.fallback();
    });
    await page.route("https://media.example.test/**", async route => {
      await new Promise(resolve => setTimeout(resolve, 400));
      return route.fulfill({ contentType: "video/mp4", path: new URL("./fixtures/media-frame-preview.mp4", import.meta.url).pathname });
    });

    await openSpecimen(page, { id: "video-library", title: "Video library", width, presentation: "icons" }, { normalizeGeneratedIds: false });
    await page.getByRole("button", { name: /County interview/ }).first().click();
    const versions = page.getByRole("region", { name: "Video file versions" });
    if (width < 1024) await page.getByRole("button", { name: "Details", exact: true }).click();
    const history = versions.getByRole("button", { name: "View file history" });
    await expect(history).toBeVisible();
    const offset = async () => (await history.boundingBox())!.y - (await versions.boundingBox())!.y;
    const place = await offset();
    const watch = versions.getByRole("button", { name: "Watch and choose" });
    await expect(watch).toBeEnabled();
    expect(await offset()).toBeCloseTo(place, 1);

    await watch.click();
    const dialog = page.getByRole("dialog", { name: "Watch the new file" });
    const use = dialog.getByRole("button", { name: "Use this file" });
    await expect(dialog.getByText("Opening the new file")).toBeVisible();
    await page.evaluate(() => {
      const shifts = ((window as unknown as { shifts: number[] }).shifts = []) as number[];
      new PerformanceObserver(list => {
        for (const entry of list.getEntries()) shifts.push((entry as unknown as { value: number }).value);
      }).observe({ type: "layout-shift" });
    });
    const box = await dialog.boundingBox();
    const usePlace = await use.boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    const player = dialog.getByLabel("New file of County interview");
    await expect(player).toHaveAttribute("src", /waiting-1\.mp4$/);
    await expect(use).toBeDisabled();
    await player.evaluate((video: HTMLVideoElement) => { video.muted = true; return video.play(); });
    await expect(use).toBeEnabled();
    expectSamePlace(await dialog.boundingBox(), box);
    expectSamePlace(await use.boundingBox(), usePlace);
    expect(await page.evaluate(() => (window as unknown as { shifts: number[] }).shifts)).toEqual([]);

    // React schedules the render after a reply with a message. On a busy page a frame comes before it, as here.
    await page.evaluate(() => {
      const post = MessagePort.prototype.postMessage;
      MessagePort.prototype.postMessage = function (this: MessagePort, ...message: unknown[]) {
        setTimeout(() => Reflect.apply(post, this, message), 100);
      } as typeof post;
    });
    await use.click();
    await expect(use).toHaveAttribute("aria-disabled", "true");
    await expect(use, "the button keeps the focus while the choice is sent").toBeFocused();
    await expect(dialog).toBeHidden();
    await expect(versions.getByRole("heading", { name: "File versions" })).toBeFocused();
    expect(choices).toEqual([{ sourceId: "video-library", assetId: current.id, replacementId: "waiting-1", action: "use" }]);
    await expect(versions.getByRole("button", { name: "Restore previous file" })).toBeVisible();
    expect(await offset()).toBeCloseTo(place, 1);
  });
}
