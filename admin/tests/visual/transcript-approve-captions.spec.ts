import { test, expect } from "./fixtures";
import { openMediaRefinement } from "./media-refinement.fixture";
import { mediaTranscriptFixture } from "../../src/dev/fixtures/media-transcript";

for (const [width, keyboard] of [[1280, true], [1280, false], [390, false]] as const) test(`captions are checked on the video and approved by ${keyboard ? "keyboard" : "mouse"} at ${width}px`, async ({ page }) => {
  await openMediaRefinement(page, width);
  const saved = (loaded: number, from = 0, approval: object | null = null) => {
    const fixture = mediaTranscriptFixture(loaded);
    const segments = fixture.segments!.slice(from);
    return { success: true, cached: true, transcript: { ...fixture.transcript, languageCode: "en-US", maxSpeakers: 10, captionApproval: approval,
      nextCursor: fixture.nextCursor, captions: segments.flatMap(segment => segment.captions ?? []),
      segments: segments.map(segment => ({ ...segment, captions: undefined })) } };
  };
  const first = mediaTranscriptFixture().segments!.length;
  await page.route("**/cmsGetVideoTranscript", route => route.request().postDataJSON().cursor
    ? route.fulfill({ json: saved(180, first) }) : route.fallback());
  let approved = "";
  await page.route("**/cmsSaveVideoTranscript", async route => {
    approved = route.request().postDataJSON().approveCaptions;
    return route.fulfill({ json: saved(180, 0, { contentHash: approved, approvedBy: "synthetic-editor", approvedByName: "Alex Rivera", approvedAt: "2026-12-24T15:00:00Z" }) });
  });
  const picture = async (name: string) => {
    if (process.env.CAPTION_PICTURES) await page.screenshot({ path: `${process.env.CAPTION_PICTURES}/approve-${name}-${width}${keyboard ? "-keys" : ""}.png` });
  };
  const transcript = page.getByRole("region", { name: "Saved video transcript", exact: true });
  const check = transcript.getByRole("button", { name: "Check and approve captions" });
  await expect(check).toBeInViewport();
  await picture("before");
  if (keyboard) await check.press("Enter"); else await check.dblclick();
  const approve = transcript.getByRole("button", { name: "Approve captions", exact: true });
  await expect(approve).toBeFocused();
  // The other passages load without another click, and one double click or held key does not approve.
  await expect(transcript.getByText(/^To move a caption/)).toBeVisible();
  expect(approved).toBe("");
  const track = () => page.locator("video").evaluate((video: HTMLVideoElement) =>
    [...video.textTracks].map(item => [item.kind, item.mode, item.cues?.length ?? 0] as const));
  await expect.poll(async () => (await track())[0]?.slice(0, 2)).toEqual(["captions", "showing"]);
  expect((await track())[0][2]).toBeGreaterThan(100);
  await page.locator("video").evaluate((video: HTMLVideoElement) => { video.currentTime = 2; });
  await expect(page.locator("video")).toBeInViewport();
  await picture("check");
  if (keyboard) await approve.press("Enter"); else await approve.click();
  const line = transcript.getByText("Captions approved by Alex Rivera.");
  await expect(line).toBeFocused();
  // A person who works with the keyboard sees where the focus is. A mouse click shows no ring.
  expect(await line.evaluate(element => element.matches(":focus-visible"))).toBe(keyboard);
  await expect(check).toHaveCount(0);
  expect(approved).toMatch(/^[a-f0-9]{64}$/);
  await picture("after");
  await transcript.getByRole("button", { name: "Edit transcript" }).click();
  await expect(transcript.getByText("Captions approved by Alex Rivera. A saved correction ends the approval.")).toBeVisible();
});

test("the caption check loads each page once while the video plays past the loaded passages", async ({ page }) => {
  await openMediaRefinement(page, 1280);
  const passages = [[0, 5], [6, 10], [11, 13]].map(([startSeconds, endSeconds], index) =>
    ({ index, startSeconds, endSeconds, speaker: "spk_0", text: `Passage ${index + 1}` }));
  let finish!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  const reads: number[] = [];
  await page.route("**/cmsGetVideoTranscript", async route => {
    const index = Number(route.request().postDataJSON()?.cursor ?? 0);
    if (index) reads.push(index);
    if (index === 1) await gate;
    return route.fulfill({ json: { success: true, cached: true, transcript: { id: "caption-pages", state: "ready", totalSegments: 3,
      captionVersion: "6".repeat(64), captionApproval: null, segments: [passages[index]], nextCursor: index < 2 ? String(index + 1) : null } } });
  });
  await page.reload();
  const transcript = page.getByRole("region", { name: "Saved video transcript", exact: true });
  await transcript.getByRole("button", { name: "Check and approve captions" }).click();
  await expect.poll(() => reads).toEqual([1]);
  await page.locator("video").focus();
  await page.locator("video").evaluate((video: HTMLVideoElement) => { video.currentTime = 14; });
  await expect(page.getByRole("slider", { name: "Comments bar, video position", exact: true })).toHaveValue("14");
  finish();
  await expect(transcript.getByText(/^To move a caption/)).toBeVisible();
  expect(reads).toEqual([1, 2]);
  await expect(transcript.getByRole("button", { name: "Approve captions", exact: true })).not.toHaveAttribute("aria-disabled");
});
