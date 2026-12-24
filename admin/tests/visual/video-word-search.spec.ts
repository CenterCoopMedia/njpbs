import { expect, test } from "./fixtures";
import { VIDEO_LIBRARY_RECORD, routeVideoLibraryFixture } from "./video-library-fixtures";

const passage = (index: number, text: string) => ({ id: `asset-1/transcript/0/${index}`, assetId: "asset-1", transcriptId: "transcript",
  editRevision: 0, segmentIndex: index, partIndex: 0, startSeconds: index * 8, endSeconds: index * 8 + 7, text });

for (const width of [390, 1280]) {
  test(`exact words show at ${width}px while the library still loads`, async ({ page }) => {
    await routeVideoLibraryFixture(page, 0);
    await page.route("**/cmsGetVideoSearchCorpus", async route => {
      // The library behind the search never answers here.
      if (route.request().postDataJSON().action !== "search") return;
      await new Promise(resolve => setTimeout(resolve, 900));
      await route.fulfill({ json: { success: true, schema: 1, more: false, videos: 486, transcripts: 99, items: [{
        asset: VIDEO_LIBRARY_RECORD, matches: 14, reviewed: true, languageCode: "en-US",
        passages: [passage(3, "Good evening from the county office."), passage(4, "The school budget grows by two percent this year."),
          passage(5, "Parents asked for more buses.")],
      }] } });
    });
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/gallery.html?embed=shell-video-library&presentation=text");
    await page.getByRole("grid", { name: "Videos" }).waitFor({ state: "visible" });
    await page.getByRole("searchbox").first().fill("school");
    const region = page.getByRole("region", { name: "Video text search" });
    await expect(region).toContainText("Searching the words in all videos.");
    await expect(region.getByRole("button", { name: "County interview at 00:00:32.000" })).toHaveCount(1);
    await expect(region).toContainText("1 of 14 matches");
    await expect(region).toContainText("Searched the words in 486 videos · 99 transcripts. Search by meaning is loading.");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}
