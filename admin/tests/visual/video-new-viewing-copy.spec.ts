import type { Locator } from "@playwright/test";
import { expect, test } from "./fixtures";
import { openSpecimen } from "./capture";
import { VIDEO_LIBRARY_RECORD } from "./video-library-fixtures";

// Staff ask for a new viewing copy, the conversion runs, and the new copy goes into use in the open viewer.
for (const width of [390, 1280]) {
  test(`${width}px makes a new viewing copy without moving the file controls`, async ({ page }) => {
    const current = {
      ...VIDEO_LIBRARY_RECORD, preview: "browser", rightsStatus: "complete", fileVersion: "file-1",
      approvalVersions: { original: "original-1", viewingCopy: "copy-1" },
      viewingCopy: { state: "ready", durationSeconds: 1, width: 1280, height: 720 },
    };
    const converting = { ...current, replacement: { scope: "viewing_copy", state: "processing", requestedAt: null, requestedBy: "Sample editor" } };
    const renewed = { ...current, version: 2, approvalVersions: { original: "original-1", viewingCopy: "copy-2" } };
    let state: "none" | "processing" | "complete" = "none";
    const asset = () => ({ none: current, processing: converting, complete: renewed })[state];
    const sent: unknown[] = [];
    let previews = 0;
    await page.route("**/cms*", route => {
      const request = route.request();
      const endpoint = new URL(request.url()).pathname.split("/").at(-1);
      const reply = (json: unknown) => route.fulfill({ json });
      if (endpoint === "cmsListSourceMedia")
        return reply({ success: true, records: [asset()], nextCursor: null, hasMore: false, total: 1, posters: [] });
      if (endpoint === "cmsGetSourceVideoReplacement") return reply({
        asset: asset(), scope: state === "none" ? "file" : "viewing_copy", state, errorCode: null,
        lastAction: state === "complete" ? "replace" : null, migrationPending: false, transcriptPending: false,
        previous: state === "complete"
          ? { id: "copy-1", scope: "viewing_copy", originalName: "interview.mp4", expiresAt: new Date(Date.now() + 86_400_000).toISOString() } : null,
        previousExpired: false, history: [], olderHistory: false,
      });
      if (endpoint === "cmsRequestVideoViewingCopy") {
        sent.push(request.postDataJSON());
        state = "processing";
        return reply({ asset: asset() });
      }
      if (endpoint === "cmsGetVideoTranscript") return reply({ success: true, cached: false, transcript: { state: "not_requested" } });
      if (endpoint === "cmsListVideoTranscripts") return reply({ success: true, transcripts: [], nextCursor: null });
      if (endpoint === "cmsListMediaFavorites") return reply({ success: true, states: [] });
      if (endpoint === "cmsCreateSourceMediaRead") {
        const { action } = request.postDataJSON();
        if (action === "preview") previews++;
        return reply({ success: true, access: { assetId: current.id, fileVersion: "file-1", action, url: `https://media.example.test/${action}-${previews}.mp4`,
          expiresAt: "2026-08-20T20:00:00.000Z", mimeType: "video/mp4", disposition: "inline", supportsRange: true, credit: null } });
      }
      return route.fallback();
    });
    await page.route("https://media.example.test/**", route => route.fulfill({ contentType: "video/mp4",
      path: new URL("./fixtures/media-frame-preview.mp4", import.meta.url).pathname }));

    await openSpecimen(page, { id: "video-library", title: "Video library", width, presentation: "icons" }, { normalizeGeneratedIds: false });
    await page.getByRole("button", { name: /County interview/ }).first().click();
    const player = page.locator("video");
    await expect(player).toHaveAttribute("src", /preview-1\.mp4$/);
    const versions = page.getByRole("region", { name: "Video file versions" });
    if (width < 1024) await page.getByRole("button", { name: "Details", exact: true }).click();
    const make = versions.getByRole("button", { name: "Make a new viewing copy" });
    const history = versions.getByRole("button", { name: "View file history" });
    await expect(make).toBeEnabled();
    // Focus can scroll the column, so measure from the top of the section.
    const historyOffset = async () => (await history.boundingBox())!.y - (await versions.boundingBox())!.y;
    const place = await historyOffset();

    await make.click();
    const dialog = page.getByRole("dialog", { name: "Confirm a new viewing copy of County interview" });
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    await dialog.getByRole("button", { name: "Confirm new viewing copy" }).dblclick();
    await expect(versions.getByText(/^Preparing the viewing copy/)).toBeVisible();
    await expect(make).toBeDisabled();
    await expect(versions.getByRole("heading", { name: "File versions" })).toBeFocused();
    expect(await historyOffset()).toBeCloseTo(place, 1);
    expect(sent).toEqual([{ sourceId: "video-library", assetId: current.id, expectedVersion: 1, confirmed: true }]);

    state = "complete";
    await history.click();
    await expect(versions.getByText("New viewing copy in use.")).toBeVisible();
    await expect(versions.getByRole("button", { name: "Restore previous viewing copy" })).toBeVisible();
    expect(await historyOffset()).toBeCloseTo(place, 1);
    await expect(make).toBeEnabled();
    await expect(player).toHaveAttribute("src", /preview-2\.mp4$/);
  });
}

// A conversion failed, so the video has no viewing copy. Staff make one by keyboard on a computer and by touch on a phone.
for (const width of [390, 1280]) {
  test.describe(`${width}px`, () => {
    test.use({ hasTouch: width === 390 });
    test("makes the first viewing copy of a video whose copy failed", async ({ page }, testInfo) => {
      const failed = { ...VIDEO_LIBRARY_RECORD, preview: "download_only", rightsStatus: "complete", fileVersion: "file-1",
        approvalVersions: { original: "original-1", viewingCopy: null }, viewingCopy: { state: "failed", errorCode: "processing_failed" } };
      let asset: object = failed;
      const sent: unknown[] = [];
      await page.route("**/cms*", (route) => {
        const request = route.request();
        const answers: Record<string, () => object> = {
          cmsListSourceMedia: () => ({ success: true, records: [asset], nextCursor: null, hasMore: false, total: 1, posters: [] }),
          cmsGetSourceVideoReplacement: () => ({ asset, scope: "file", state: "none", errorCode: null, lastAction: null, migrationPending: false,
            transcriptPending: false, previous: null, previousExpired: false, history: [], olderHistory: false }),
          cmsRequestVideoViewingCopy: () => {
            sent.push(request.postDataJSON());
            asset = { ...failed, viewingCopy: { state: "processing" } };
            return { asset };
          },
          cmsGetVideoTranscript: () => ({ success: true, cached: false, transcript: { state: "not_requested" } }),
          cmsListVideoTranscripts: () => ({ success: true, transcripts: [], nextCursor: null }),
          cmsListMediaFavorites: () => ({ success: true, states: [] }),
        };
        const answer = answers[new URL(request.url()).pathname.split("/").at(-1)!];
        return answer ? route.fulfill({ json: answer() }) : route.fallback();
      });
      await openSpecimen(page, { id: "video-library", title: "Video library", width, presentation: "icons" }, { normalizeGeneratedIds: false });
      const act = (button: Locator) => (width === 390 ? button.tap() : button.press("Enter"));
      await act(page.getByRole("button", { name: /County interview/ }).first());
      await expect(page.getByText("Under File versions, choose Make a new viewing copy.")).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath(`failed-${width}.png`) });
      if (width < 1024) await act(page.getByRole("button", { name: "Details", exact: true }));
      const versions = page.getByRole("region", { name: "Video file versions" });
      const make = versions.getByRole("button", { name: "Make a new viewing copy" });
      await expect(versions.getByText("This video has no viewing copy. You can make one from the original file.")).toBeVisible();
      await make.scrollIntoViewIfNeeded();
      const place = (await make.boundingBox())!.y - (await versions.boundingBox())!.y;
      await act(make);
      const dialog = page.getByRole("dialog", { name: "Confirm a new viewing copy of County interview" });
      await expect(dialog).toContainText("You can watch the video and make clips from it when the copy is ready.");
      await page.screenshot({ path: testInfo.outputPath(`confirm-${width}.png`) });
      await act(dialog.getByRole("button", { name: "Confirm new viewing copy" }));
      await expect(versions.getByText("The viewing copy is being made.")).toBeVisible();
      await expect(make).toBeDisabled();
      await expect(versions.getByRole("heading", { name: "File versions" })).toBeFocused();
      expect((await make.boundingBox())!.y - (await versions.boundingBox())!.y).toBeCloseTo(place, 1);
      expect(sent).toEqual([{ sourceId: "video-library", assetId: VIDEO_LIBRARY_RECORD.id, expectedVersion: 1, confirmed: true, firstCopy: true }]);
      await page.screenshot({ path: testInfo.outputPath(`making-${width}.png`) });
    });
  });
}
