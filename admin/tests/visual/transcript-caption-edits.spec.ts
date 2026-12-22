import { test, expect } from "./fixtures";
import { openMediaRefinement } from "./media-refinement.fixture";
import { mediaTranscriptFixture } from "../../src/dev/fixtures/media-transcript";

for (const width of [1280, 390, 320]) test(`caption time, place and sound are changed by keyboard at ${width}px`, async ({ page }) => {
  await openMediaRefinement(page, width);
  await page.route("**/cmsSaveVideoTranscript", async route => {
    expect(route.request().postDataJSON()).toMatchObject({ revision: 7,
      captions: [{ index: 4, cue: 0, startMs: 48500, endMs: 58000, position: "top-center", sound: true }] });
    const fixture = mediaTranscriptFixture();
    const captions = fixture.segments!.flatMap(segment => segment.captions ?? []).map(caption =>
      caption.index === 4 ? { ...caption, startSeconds: 48.5, position: "top-center", sound: true } : caption);
    return route.fulfill({ json: { success: true, cached: true, transcript: { ...fixture.transcript, editRevision: 8, captions,
      nextCursor: fixture.nextCursor, segments: fixture.segments!.map(({ captions: _captions, ...segment }) => segment) } } });
  });
  const transcript = page.getByRole("region", { name: "Saved video transcript", exact: true });
  await transcript.getByRole("button", { name: "Passage 5 actions", exact: true }).press("Enter");
  await page.getByRole("menuitem", { name: "Edit captions in passage 5", exact: true }).press("Enter");
  const caption = transcript.getByRole("group", { name: /^Caption \d+$/ });
  await expect(caption).toHaveCount(1);
  const start = caption.getByRole("textbox", { name: "Start" });
  await expect(start).toBeFocused();
  await expect(start).toBeInViewport();
  await start.fill("48.5");
  await caption.getByRole("combobox", { name: "Height" }).selectOption("top");
  await caption.getByRole("checkbox", { name: "This caption describes a sound" }).check();
  await caption.scrollIntoViewIfNeeded();
  const overflow = await caption.evaluate(field => [field, ...field.querySelectorAll("*")].filter(node => node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).display !== "inline" && !["INPUT", "SELECT", "OPTION"].includes(node.tagName)).map(node => node.className || node.tagName));
  expect(overflow).toEqual([]);
  if (process.env.CAPTION_PICTURES) await page.screenshot({ path: `${process.env.CAPTION_PICTURES}/cap-edit-${width}.png` });
  await transcript.getByRole("button", { name: "Save captions" }).press("Enter");
  const row = transcript.getByRole("listitem", { name: /^Passage 5:/ });
  await expect(row.getByText(/^Caption \d+: top, 00:00:48\.500 to 00:00:58\.000, sound$/)).toBeVisible();
  await expect(transcript.getByRole("button", { name: "Passage 5 actions", exact: true })).toBeFocused();
  if (process.env.CAPTION_PICTURES) await page.screenshot({ path: `${process.env.CAPTION_PICTURES}/cap-saved-${width}.png` });
});
