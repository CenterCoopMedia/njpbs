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

for (const firstLoad of [false, true]) test(`a saved correction refreshes the comments on passages${firstLoad ? " that are still loading" : ""}`, async ({ page }) => {
  await openMediaRefinement(page, 1280);
  let revision = 2;
  let reads = 0;
  await page.route("**/cmsGetVideoTranscript", route => route.fulfill({ json: { success: true, cached: true, transcript: {
    id: "d".repeat(64), state: "ready", editRevision: revision, totalSegments: 1, nextCursor: null,
    segments: [{ index: 0, startSeconds: 0, endSeconds: 5, speaker: "spk_0", text: `Words of version ${revision}` }] } } }));
  await page.route("**/cmsSaveVideoTranscript", route => {
    revision = 3;
    return route.fulfill({ status: 409, json: { error: "Transcript changed. Reload the transcript before saving" } });
  });
  // The first list can answer late, with the transcript as it was when the request arrived.
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/cmsListMediaComments", async route => {
    reads += 1;
    const current = revision === 2;
    if (firstLoad && current) await held;
    // The page can cancel the first list when it starts another.
    return route.fulfill({ json: { success: true, nextCursor: null, comments: [{
      id: "c".repeat(64), authorUid: "synthetic-editor", authorName: "Editor Alex", text: "Check this quote.", version: 1,
      createdAt: "2026-08-20T12:00:00Z", updatedAt: "2026-08-20T12:00:00Z", canEdit: false, parentId: null,
      time: { startMs: 0, endMs: 5000, startFrame: null, endFrame: null, rateNum: null, rateDen: null, currentVersion: true },
      passage: { transcriptId: "d".repeat(64), index: 0, quote: "Words of version 2", current },
    }] } }).catch(() => undefined);
  });
  await page.reload();
  const transcript = page.getByRole("region", { name: "Saved video transcript", exact: true });
  const thread = transcript.locator(".transcript-comment");
  if (!firstLoad) {
    await expect(thread).toContainText("Check this quote.");
    await expect(thread).not.toContainText("Transcript changed");
  }
  const before = reads;
  await transcript.getByRole("button", { name: "Edit transcript", exact: true }).click();
  await transcript.getByRole("textbox", { name: "Passage 1", exact: true }).fill("My correction");
  await transcript.getByRole("button", { name: "Save transcript", exact: true }).click();
  // A colleague saved first, so this editor reloads the transcript to see the newer words.
  await transcript.getByRole("button", { name: "Discard edits and reload", exact: true }).click();
  await expect(transcript).toContainText("Words of version 3");
  release();
  await expect(thread).toContainText("Transcript changed");
  expect(reads).toBeGreaterThan(before);
});
