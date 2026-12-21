import { test, expect } from "./fixtures";
import { openMediaRefinement } from "./media-refinement.fixture";

type Body = Record<string, unknown> & { time?: { startMs?: number; startFrame?: number }; passage?: { quote: string; index: number; transcriptId: string } };

for (const width of [1280, 390]) test(`comment on a transcript passage at ${width}px`, async ({ page }) => {
  await openMediaRefinement(page, width);
  const created: Body[] = [];
  await page.route("**/cmsListMediaComments", route => route.fulfill({ json: { success: true, comments: [], nextCursor: null } }));
  await page.route("**/cmsMutateMediaComment", route => {
    const body = route.request().postDataJSON() as Body;
    created.push(body);
    const startMs = body.time?.startMs ?? 0;
    return route.fulfill({ json: { success: true, comment: {
      id: "c".repeat(64), authorUid: "synthetic-editor", authorName: "Editor Alex", text: body.text, version: 1,
      createdAt: "2026-08-20T12:00:00Z", updatedAt: "2026-08-20T12:00:00Z", canEdit: true, parentId: null,
      time: { startMs, endMs: null, startFrame: null, endFrame: null, rateNum: null, rateDen: null, currentVersion: true },
      passage: { transcriptId: body.passage!.transcriptId, index: body.passage!.index, quote: body.passage!.quote, current: true },
    } } });
  });
  await page.reload();
  const transcript = page.getByRole("region", { name: "Saved video transcript", exact: true });
  const passage = transcript.getByRole("listitem", { name: /^Passage 2:/ });
  const words = (await passage.locator(".transcript-passage-text").innerText()).trim();
  await passage.getByRole("button", { name: "Passage 2 actions" }).press("Enter");
  await page.getByRole("menuitem", { name: "Comment on passage 2", exact: true }).click();

  const composer = page.getByRole("textbox", { name: "New comment", exact: true });
  await expect(composer).toBeFocused();
  await expect(composer).toBeInViewport();
  const quote = page.getByLabel("Transcript passage for the new comment");
  await expect(quote).toHaveText(words);
  // The words stay in view beside the field that has focus.
  await expect(quote).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await composer.fill("Check this quote against the audio.");
  await page.getByRole("button", { name: "Add comment", exact: true }).click();

  const saved = page.locator(`#media-comment-${"c".repeat(64)}`);
  await expect(saved.getByLabel("Transcript passage")).toHaveText(words);
  await expect(composer).toHaveValue("");
  await expect(page.getByLabel("Transcript passage for the new comment")).toHaveCount(0);
  expect(created).toHaveLength(1);
  expect(created[0].passage).toMatchObject({ index: 1, quote: words });
  // The thread sits below its passage in the transcript.
  await expect(transcript.locator(".transcript-comment")).toContainText("Check this quote against the audio.");
  await expect(transcript.locator(".transcript-row:has(+ .transcript-comment)")).toHaveAccessibleName(/^Passage 2:/);
});
