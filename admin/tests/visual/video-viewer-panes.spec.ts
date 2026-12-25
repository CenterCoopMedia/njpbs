import { expect, test, type Page, expectSamePlace } from "./fixtures";
import { openMediaRefinement } from "./media-refinement.fixture";
import { FROZEN_NOW } from "./capture";

// Narrow widths (#1490): the details open in a sheet from the dock, and the player and the
// transcript share one scroll under it. At desktop widths both helpers do nothing.
async function watch(page: Page, part: "Details" | "Comments" = "Details") {
  const open = page.locator(".video-viewer-create").getByRole("button", { name: part, exact: true });
  if (await open.isVisible() && (await open.getAttribute("aria-expanded")) !== "true") await open.click();
}
async function read(page: Page) {
  const sheets = page.locator(".video-viewer-workspace .ui-sheet:not([hidden])");
  while (await sheets.count()) {
    const before = await sheets.count();
    await page.keyboard.press("Escape");
    await expect(sheets).toHaveCount(before - 1);
  }
}
// Side by side, one button opens the clip and export tools, and View holds the layout (#1490).
async function openTools(page: Page) {
  const open = page.getByRole("button", { name: "Clip, copies and exports", exact: true });
  if ((await open.getAttribute("aria-expanded")) !== "true") await open.click();
}
async function viewLayout(page: Page) {
  const layout = page.getByRole("dialog", { name: "Viewer layout", exact: true });
  if (!await layout.isVisible()) await page.getByRole("button", { name: "View", exact: true }).click();
  await expect(layout).toBeVisible();
  return layout;
}
async function settle(page: Page) {
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

for (const [width, height] of [[390, 844], [1280, 800], [1920, 1080]]) {
  test(`${width}px gives each workspace column one scroll and keeps paging reachable`, async ({ page }) => {
    const requests = await openMediaRefinement(page, width);
    await page.setViewportSize({ width, height });
    await settle(page);
    const list = page.locator(".transcript-passages");
    const geometry = await list.evaluate(element => {
      const box = element.getBoundingClientRect();
      const editor = element.closest<HTMLElement>(".transcript-workspace")!;
      const workspace = document.querySelector<HTMLElement>(".video-viewer-workspace")!;
      const context = workspace.querySelector<HTMLElement>(".video-viewer-context")!;
      const reading = workspace.querySelector<HTMLElement>(".video-viewer-reading")!;
      const visibleRows = [...element.children].filter(row => {
        const r = row.getBoundingClientRect();
        return r.top >= box.top && r.bottom <= box.bottom;
      }).length;
      // #1490 one scroll per column: the columns scroll, nothing inside them scrolls on its own.
      const innerScrollers = [context, reading].flatMap(column => [...column.querySelectorAll<HTMLElement>("*")]
        .filter(node => ["auto", "scroll"].includes(getComputedStyle(node).overflowY) && node.scrollHeight > node.clientHeight + 1)
        .map(node => node.className));
      return { height: box.height, visibleRows, font: getComputedStyle(element.querySelector(".transcript-passage")!).fontSize,
        overflow: element.scrollWidth > element.clientWidth + 1,
        parentOverflow: editor.scrollHeight > editor.clientHeight + 1,
        listScrolls: element.scrollHeight > element.clientHeight + 1,
        innerScrollers,
        columnsScroll: [workspace, context, reading].map(column => getComputedStyle(column).overflowY),
        siblings: context.parentElement === reading.parentElement,
        leftFraction: context.getBoundingClientRect().width / workspace.getBoundingClientRect().width,
        commandsOutsideList: !element.contains(editor.querySelector(".transcript-command-bar")),
        pagerBelowList: editor.querySelector(".transcript-results-bar")!.getBoundingClientRect().top >= box.bottom - 1 };
    });
    expect(geometry.siblings).toBe(true);
    expect(geometry.overflow).toBe(false);
    expect(geometry.parentOverflow).toBe(false);
    expect(geometry.listScrolls).toBe(false);
    expect(geometry.innerScrollers).toEqual([]);
    // At phone width the workspace is the one scroll for the player and the transcript (#1490).
    expect(geometry.columnsScroll).toEqual(width < 800 ? ["auto", "visible", "visible"] : ["hidden", "auto", "auto"]);
    expect(geometry.commandsOutsideList && geometry.pagerBelowList).toBe(true);
    expect(geometry.font).toBe("15px");
    if (width >= 1280) {
      expect(geometry.leftFraction).toBeCloseTo(0.6, 2);
      await expect(page.locator("video")).toBeInViewport();
      expect(geometry.visibleRows).toBeGreaterThanOrEqual(width === 1280 ? 8 : 10);
    } else {
      // #1490: at phone width the player and the transcript share the one scroll.
      await expect(page.locator(".video-viewer-workspace")).toHaveAttribute("data-sheets", "true");
      await expect(page.locator("video")).toBeVisible();
    }
    const oldPlayerBox = await page.locator("video").boundingBox();
    const loadMore = page.getByRole("button", { name: "Load more transcript", exact: true });
    await loadMore.scrollIntoViewIfNeeded();
    await expect(loadMore).toBeInViewport();
    const scroller = width < 800 ? ".video-viewer-workspace" : ".video-viewer-reading";
    expect(await page.locator(scroller).evaluate(element => element.scrollTop)).toBeGreaterThan(0);
    if (width >= 1280) {
      expectSamePlace(await page.locator("video").boundingBox(), oldPlayerBox);
      // The player stays pinned at the top of the left column while it scrolls under it; the
      // layout controls above the player scroll away.
      const context = page.locator(".video-viewer-context");
      await context.evaluate(element => { element.scrollTop = 400; });
      await settle(page);
      const pinned = await context.evaluate(element => ({ column: element.getBoundingClientRect().top,
        preview: element.querySelector(".video-viewer-preview")!.getBoundingClientRect().top, scrolled: element.scrollTop }));
      expect(pinned.scrolled).toBeGreaterThan(0);
      expect(pinned.preview).toBeCloseTo(pinned.column, 0);
    }
    await page.getByRole("button", { name: "Next page", exact: true }).click();
    await expect(page.getByRole("searchbox", { name: "Search loaded transcript" })).toBeFocused();
    await expect(page.getByRole("listitem", { name: /^Passage 51:/ })).toBeVisible();
    expect(requests.some(endpoint => endpoint.startsWith("cmsRequest"))).toBe(false);
  });
}

test("desktop comments open in the left column beside the transcript and the divider resizes both panes", async ({ page }) => {
  await page.addInitScript(() => localStorage.removeItem("cms.video-viewer.context-width"));
  await openMediaRefinement(page, 1280);
  const workspace = page.locator(".video-viewer-workspace");
  const context = workspace.locator(".video-viewer-context");
  const divider = page.getByRole("separator", { name: "Resize Watch & details", exact: true });
  await expect(divider).toHaveAttribute("aria-orientation", "vertical");
  await expect(divider).toHaveAttribute("aria-controls", await context.getAttribute("id") ?? "");
  const initialWidth = (await context.boundingBox())!.width;
  const initialPercent = Number(await divider.getAttribute("aria-valuenow"));

  await divider.press("ArrowRight");
  await expect.poll(async () => Number(await divider.getAttribute("aria-valuenow"))).toBeGreaterThan(initialPercent);
  await expect.poll(async () => (await context.boundingBox())!.width).toBeGreaterThan(initialWidth);
  await divider.press("ArrowLeft");
  await expect.poll(async () => Number(await divider.getAttribute("aria-valuenow"))).toBeCloseTo(initialPercent, 0);
  await divider.press("Home");
  await expect(divider).toHaveAttribute("aria-valuenow", await divider.getAttribute("aria-valuemin") ?? "");
  await divider.press("End");
  await expect(divider).toHaveAttribute("aria-valuenow", await divider.getAttribute("aria-valuemax") ?? "");

  // End must reach its layout width before hover scrolls the divider into view.
  await expect.poll(async () => {
    const pane = (await context.boundingBox())!.width;
    const total = (await workspace.boundingBox())!.width;
    return Math.abs(pane / total * 100 - Number(await divider.getAttribute("aria-valuemax")));
  }).toBeLessThan(0.25);
  await divider.hover();
  const beforeDrag = (await context.boundingBox())!.width;
  const dividerBox = (await divider.boundingBox())!;
  await page.mouse.down();
  try {
    await expect.poll(() => divider.evaluate(element => element.hasPointerCapture(1))).toBe(true);
    await page.mouse.move(dividerBox.x + dividerBox.width / 2 - 80, dividerBox.y + dividerBox.height / 2, { steps: 5 });
    await expect.poll(async () => (await context.boundingBox())!.width).toBeLessThan(beforeDrag - 60);
  } finally {
    await page.mouse.up();
  }
  await expect.poll(async () => (await context.boundingBox())!.width).toBeLessThan(beforeDrag - 60);
  await expect.poll(() => divider.evaluate(element => element.hasPointerCapture(1))).toBe(false);
  await divider.press("Home");
  for (let step = 0; step < 15; step++) await divider.press("ArrowRight");
  const savedWidth = await page.evaluate(() => localStorage.getItem("cms.video-viewer.context-width"));
  expect(savedWidth).toBe("60");

  await page.getByRole("tab", { name: "Comments", exact: true }).click();
  const comments = page.getByRole("tabpanel", { name: "Comments", exact: true });
  await expect(comments).toBeVisible();
  // #1490: a left tab changes only the left column; the transcript stays in view beside it.
  expect(await comments.evaluate(element => Boolean(element.closest(".video-viewer-context")))).toBe(true);
  await expect(page.locator("video")).toBeInViewport();
  await expect(page.getByRole("region", { name: "Transcript", exact: true })).toBeVisible();

  const commentsTab = page.getByRole("tab", { name: "Comments", exact: true });
  await commentsTab.focus();
  await page.keyboard.press("Tab");
  expect(await page.evaluate(() => Boolean(document.activeElement?.closest("[role=tabpanel][aria-label=Comments]")))).toBe(true);
  await page.keyboard.press("Shift+Tab");
  await expect(commentsTab).toBeFocused();

  const draft = page.getByRole("textbox", { name: "New comment", exact: true });
  await draft.fill("Unsent responsive draft");
  await draft.evaluate(input => {
    (window as unknown as { retainedComment: Element }).retainedComment = input;
    (input as HTMLTextAreaElement).setSelectionRange(6, 16);
  });
  await page.setViewportSize({ width: 780, height: 900 });
  await expect(draft).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("cms.video-viewer.context-width"))).toBe(savedWidth);
  expect(await draft.evaluate(input => input === (window as unknown as { retainedComment: Element }).retainedComment)).toBe(true);
  await expect(draft).toBeFocused();
  expect(await draft.evaluate(input => [(input as HTMLTextAreaElement).selectionStart, (input as HTMLTextAreaElement).selectionEnd])).toEqual([6, 16]);
  expect(await comments.evaluate(element => Boolean(element.closest(".video-viewer-context")))).toBe(true);

  await page.setViewportSize({ width: 390, height: 900 });
  expect(await page.evaluate(() => localStorage.getItem("cms.video-viewer.context-width"))).toBe(savedWidth);
  await page.setViewportSize({ width: 850, height: 900 });
  await expect(divider).toBeVisible();
  await expect(draft).toBeFocused();
  expect(await page.evaluate(() => localStorage.getItem("cms.video-viewer.context-width"))).toBe(savedWidth);
  expect(await comments.evaluate(element => Boolean(element.closest(".video-viewer-context")))).toBe(true);

  await page.addStyleTag({ content: "html { font-size: 200%; }" });
  await expect(workspace).toHaveAttribute("data-sheets", "true");
  await expect(divider).toBeHidden();
  // The focused draft opens the Details sheet around it, so it stays shown and focused.
  await expect(page.getByRole("dialog", { name: "Details and comments", exact: true })).toBeVisible();
  await expect(draft).toBeVisible();
  await expect(draft).toBeFocused();
  expect(await comments.evaluate(element => Boolean(element.closest(".video-viewer-context")))).toBe(true);
  expect(await workspace.evaluate(element => element.scrollWidth > element.clientWidth + 1)).toBe(false);

  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(divider).toBeVisible();
  await expect.poll(async () => Number(await divider.getAttribute("aria-valuemin"))).toBeGreaterThan(40);
  expect(await page.evaluate(() => localStorage.getItem("cms.video-viewer.context-width"))).toBe(savedWidth);
  await divider.press("End");
  const enlarged = await workspace.evaluate(element => {
    const minimum = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) * 18;
    const left = element.querySelector<HTMLElement>(".video-viewer-context")!.getBoundingClientRect().width;
    const right = element.querySelector<HTMLElement>(".video-viewer-reading")!.getBoundingClientRect().width;
    return { minimum, left, right, overflow: element.scrollWidth > element.clientWidth + 1 };
  });
  expect(enlarged.left).toBeGreaterThanOrEqual(enlarged.minimum - 1);
  expect(enlarged.right).toBeGreaterThanOrEqual(enlarged.minimum - 1);
  expect(enlarged.overflow).toBe(false);
});

test("enlarging text in an open viewer re-fits a saved wide divider", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("cms.video-viewer.context-width", "60"));
  await openMediaRefinement(page, 1280);
  const workspace = page.locator(".video-viewer-workspace");
  await expect(page.getByRole("separator", { name: "Resize Watch & details", exact: true })).toBeVisible();
  await page.addStyleTag({ content: "html { font-size: 200%; }" });
  await expect.poll(() => workspace.evaluate(element => {
    if (element.hasAttribute("data-sheets")) return true;
    const minimum = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) * 18;
    const left = element.querySelector<HTMLElement>(".video-viewer-context")!.getBoundingClientRect().width;
    const right = element.querySelector<HTMLElement>(".video-viewer-reading")!.getBoundingClientRect().width;
    return left >= minimum - 1 && right >= minimum - 1 && element.scrollWidth <= element.clientWidth + 1;
  })).toBe(true);
  expect(await page.evaluate(() => localStorage.getItem("cms.video-viewer.context-width"))).toBe("60");
});

test("phone sheets, contexts, corrections and breakpoints retain playback and drafts from 390 to 1280", async ({ page }) => {
  const requests = await openMediaRefinement(page, 390);
  await watch(page);
  await page.locator("video").evaluate(async (video: HTMLVideoElement) => {
    (window as unknown as { retainedPlayer: HTMLVideoElement }).retainedPlayer = video;
    video.muted = true;
    video.playbackRate = 1.5;
    await video.play();
    video.currentTime = 12;
  });
  const title = page.getByRole("textbox", { name: "Title", exact: true });
  await title.fill("Unsaved details retained across panes");
  await page.getByRole("tab", { name: "Comments", exact: true }).click();
  await page.getByRole("textbox", { name: "New comment", exact: true }).fill("Unsaved comment");
  await page.getByRole("tab", { name: "Your review", exact: true }).click();
  await page.getByRole("textbox", { name: "Notes", exact: true }).fill("Private unsaved review");
  await read(page);
  await page.getByRole("button", { name: "Edit transcript", exact: true }).click();
  const passage = page.getByRole("textbox", { name: "Passage 1", exact: true });
  await passage.fill("A correction retained across panes");
  await passage.evaluate(input => { (window as unknown as { retainedEditor: Element }).retainedEditor = input; });
  await watch(page);
  await read(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(passage).toHaveValue("A correction retained across panes");
  expect(await passage.evaluate(input => input === (window as unknown as { retainedEditor: Element }).retainedEditor)).toBe(true);
  expect(await page.locator("video").evaluate((video: HTMLVideoElement) => video === (window as unknown as { retainedPlayer: HTMLVideoElement }).retainedPlayer && !video.paused && video.currentTime >= 12 && video.playbackRate === 1.5)).toBe(true);
  const detailsTab = page.getByRole("tab", { name: "Details", exact: true });
  await detailsTab.click();
  await expect(title).toHaveValue("Unsaved details retained across panes");
  await expect(detailsTab).toBeFocused();
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(page.getByRole("dialog", { name: "Details and comments", exact: true })).toBeVisible();
  await expect(detailsTab).toBeFocused();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole("tab", { name: "Comments", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "New comment", exact: true })).toHaveValue("Unsaved comment");
  await page.getByRole("tab", { name: "Your review", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Notes", exact: true })).toHaveValue("Private unsaved review");
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page.getByRole("button", { name: "Keep editing", exact: true })).toBeFocused();
  expect(requests.some(endpoint => /cmsRequest|cmsSave|cmsUpdate|cmsCreateMediaComment/.test(endpoint))).toBe(false);
});

test("phone seek and continuous clip selection reveal the existing player and clip controls", async ({ page }) => {
  const requests = await openMediaRefinement(page, 390);
  await watch(page);
  await page.getByRole("tab", { name: "Comments", exact: true }).click();
  const commentDraft = page.getByRole("textbox", { name: "New comment", exact: true });
  await commentDraft.fill("Keep this comment context");
  await read(page);
  await page.getByRole("button", { name: "Seek to 00:00:08.300", exact: true }).click();
  await expect(page.locator("video")).toBeInViewport();
  await expect(page.locator("video")).toBeFocused();
  // The Details sheet reopens on the same context and draft.
  await watch(page, "Comments");
  await expect(page.getByRole("tab", { name: "Comments", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(commentDraft).toHaveValue("Keep this comment context");
  await read(page);
  await page.getByRole("button", { name: "Select passages", exact: true }).click();
  await page.getByRole("checkbox", { name: "Select passage 1", exact: true }).check();
  await page.getByRole("checkbox", { name: "Select passage 3", exact: true }).check();
  await expect(page.getByRole("region", { name: "Clip selection", exact: true })).toContainText("includes gaps and unselected passages");
  await page.getByRole("button", { name: "Use selected range as clip", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "In time", exact: true })).toBeFocused();
  await expect(page.getByRole("textbox", { name: "In time", exact: true })).toHaveValue("00:00:00.000");
  await expect(page.getByRole("textbox", { name: "Out time", exact: true })).toHaveValue("00:00:11.940");
  await expect(page.getByRole("dialog", { name: "Clip, copies and exports", exact: true })).toBeVisible();
  expect(requests.some(endpoint => endpoint.startsWith("cmsRequest"))).toBe(false);
});

test("native validation from the Save changes group reveals the mounted title on a phone", async ({ page }) => {
  const requests = await openMediaRefinement(page, 390);
  await watch(page);
  const title = page.getByRole("textbox", { name: "Title", exact: true });
  await title.fill("");
  await page.getByRole("button", { name: "Title and description", exact: true }).click();
  await expect(title).toBeHidden();
  await page.getByRole("region", { name: "Save changes", exact: true })
    .getByRole("button", { name: "Save details", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Details and comments", exact: true })).toBeVisible();
  await expect(title).toBeFocused();
  await expect(title).toBeInViewport();
  expect(requests.some(endpoint => /cmsUpdateSourceMedia/.test(endpoint))).toBe(false);
});

for (const width of [390, 1280]) {
  test(`${width}px renewing preview access shows progress and retains the latest native playback choices`, async ({ page }) => {
    await openMediaRefinement(page, width);
    await page.locator("video").evaluate(async (video: HTMLVideoElement) => {
      (window as unknown as { retainedPlayer: HTMLVideoElement }).retainedPlayer = video;
      video.muted = true;
      await video.play();
      video.currentTime = 12;
      video.playbackRate = 1.25;
      video.dispatchEvent(new Event("error"));
    });
    let finish!: () => void;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    let pending = false;
    await page.route("**/cmsCreateSourceMediaRead", async route => {
      pending = true;
      await gate;
      await route.fulfill({ json: { success: true, access: {
        url: `${new URL(route.request().url()).origin}/local-media-frame-preview.mp4?renewed=1`, expiresAt: "2026-08-20T20:00:00Z",
      } } });
    });
    await page.getByRole("button", { name: "Refresh preview", exact: true }).click();
    await expect.poll(() => pending).toBe(true);
    const progress = page.locator(".media-dialog-notices").getByRole("status", { name: "Renewing private preview", exact: true });
    try {
      await expect(progress).toBeInViewport();
      await expect(page.getByRole("status", { name: "Renewing private preview", exact: true })).toHaveCount(1);
      await page.locator("video").evaluate((video: HTMLVideoElement) => { video.pause(); video.playbackRate = 2; video.currentTime = 20; });
    } finally { finish(); }
    await expect(progress).toHaveCount(0);
    await expect.poll(() => page.locator("video").evaluate((video: HTMLVideoElement) => video.readyState >= 1 && video.currentTime === 20 && video.playbackRate === 2 && video.paused)).toBe(true);
    expect(await page.locator("video").evaluate(video => video === (window as unknown as { retainedPlayer: HTMLVideoElement }).retainedPlayer)).toBe(true);
  });
}

for (const width of [390, 1280]) {
  test(`${width}px automatic preview renewal stays silent without shifting the workspace`, async ({ page }) => {
    await page.clock.install({ time: new Date(FROZEN_NOW) });
    await openMediaRefinement(page, width);
    const workspace = page.locator(".video-viewer-workspace");
    const passages = page.locator(".transcript-passages");
    const before = { workspace: await workspace.boundingBox(), passages: await passages.boundingBox() };
    let finish!: () => void;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    let pending = false;
    await page.route("**/cmsCreateSourceMediaRead", async route => {
      pending = true;
      await gate;
      await route.fulfill({ json: { success: true, access: {
        url: `${new URL(route.request().url()).origin}/local-media-frame-preview.mp4?renewed=1`, expiresAt: "2026-08-20T20:00:00Z",
      } } });
    });
    await page.clock.fastForward(60 * 60 * 1000);
    await expect.poll(() => pending).toBe(true);
    try {
      await settle(page);
      await expect(page.getByRole("status", { name: "Renewing private preview", exact: true })).toHaveCount(0);
      expectSamePlace({ workspace: await workspace.boundingBox(), passages: await passages.boundingBox() }, before);
    } finally { finish(); }
  });
}

for (const height of [350, 800]) {
  test(`short/enlarged ${height}px workspace keeps task controls reachable`, async ({ page }) => {
    await openMediaRefinement(page, 390);
    await page.setViewportSize({ width: 390, height });
    if (height === 800) await page.addStyleTag({ content: "html { font-size: 200%; } .transcript-passage { font-size: 30px !important; }" });
    await page.getByRole("button", { name: "Select passages", exact: true }).click();
    await page.getByRole("checkbox", { name: "Select passage 1", exact: true }).check();
    const selection = page.getByRole("region", { name: "Clip selection", exact: true });
    await selection.getByRole("button", { name: "Clear selection", exact: true }).click();
    await expect(selection).toContainText("0 passages selected");
    const next = page.getByRole("button", { name: "Next page", exact: true });
    await next.click();
    await expect(page.getByRole("listitem", { name: /^Passage 51:/ })).toBeVisible();
    expect(await page.locator(".video-viewer-workspace").evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await watch(page);
    if (height <= 520) {
      await expect.poll(async () => (await page.locator(".source-video-player").boundingBox())!.height)
        .toBeLessThanOrEqual(height * 0.32 + 1);
    }
    await page.getByRole("tab", { name: "Your review", exact: true }).click();
    await page.getByRole("textbox", { name: "Notes", exact: true }).fill("Reachable at enlarged text");
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await expect(page.getByRole("button", { name: "Keep editing", exact: true })).toBeFocused();
  });
}

test("short desktop workspace keeps the player below its task controls", async ({ page }) => {
  await openMediaRefinement(page, 1280);
  await page.setViewportSize({ width: 1280, height: 520 });
  await expect.poll(async () => (await page.locator(".source-video-player").boundingBox())!.height)
    .toBeLessThanOrEqual(520 * 0.32 + 1);
});

for (const width of [390, 1280]) {
  test(`text controls at ${width}px fit both panes and keep actions reachable`, async ({ page }) => {
    await openMediaRefinement(page, width, "text");
    const actions = page.getByRole("group", { name: "Transcript actions", exact: true });
    // The pane toolbar shows short labels (#1490); the accessible names keep the full action.
    for (const [name, label] of [["Edit transcript", "Edit"], ["Rename speakers", "Speakers"], ["Select passages", "Select"], ["Captions", "Captions"]]) {
      const control = actions.getByRole("button", { name, exact: true });
      await expect(control).toBeInViewport();
      await expect(control).toHaveText(label);
    }
    expect(await page.locator(".transcript-command-bar").evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await actions.getByRole("button", { name: "Select passages", exact: true }).click();
    await expect(actions.getByRole("button", { name: "Cancel selection", exact: true })).toBeInViewport();
    await expect(actions.getByRole("button", { name: "Cancel selection", exact: true })).toHaveText("Cancel");
    await watch(page);
    await page.getByRole("tab", { name: "Your review", exact: true }).click();
    await page.getByRole("textbox", { name: "Notes", exact: true }).fill("Text controls retain the current private draft");
    await page.getByRole("tab", { name: "Details", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Title", exact: true })).toBeVisible();
  });
}

test("phone sheets close from Escape one at a time and keep the viewer open", async ({ page }) => {
  const requests = await openMediaRefinement(page, 390);
  const dock = page.locator(".video-viewer-create");
  const detailsButton = dock.getByRole("button", { name: "Details", exact: true });
  const clipButton = dock.getByRole("button", { name: "Clip", exact: true });
  const details = page.getByRole("dialog", { name: "Details and comments", exact: true });
  const clip = page.getByRole("dialog", { name: "Clip, copies and exports", exact: true });
  const viewer = page.getByRole("dialog", { name: "Waterfront oral history — interview master", exact: true });
  await expect(page.getByRole("tab", { name: "Watch & details", exact: true })).toHaveCount(0);
  await detailsButton.click();
  await expect(details).toBeVisible();
  await expect(detailsButton).toHaveAttribute("aria-expanded", "true");
  await expect(details.getByRole("heading", { name: "Details and comments", exact: true })).toBeFocused();
  // The context tabs inside the sheet keep their arrow keys.
  const detailsTab = details.getByRole("tab", { name: "Details", exact: true });
  await detailsTab.focus();
  await detailsTab.press("End");
  await expect(details.getByRole("tab", { name: "Your review", exact: true })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(detailsTab).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(details).toBeHidden();
  await expect(detailsButton).toBeFocused();
  await expect(viewer).toBeVisible();

  // A second sheet stacks over the first; Escape closes the top one only. Back is covered in
  // SourceMediaLibrary.test.tsx, under the app's history provider.
  await clipButton.click();
  await expect(clip).toBeVisible();
  await detailsButton.click();
  await expect(details).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(details).toBeHidden();
  await expect(clip).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(clip).toBeHidden();
  await expect(viewer).toBeVisible();
  expect(requests.some(endpoint => endpoint.startsWith("cmsRequest"))).toBe(false);
});


test("a dirty-close notice retains the phone transcript view and correction after Keep editing", async ({ page }) => {
  await openMediaRefinement(page, 390);
  await page.getByRole("button", { name: "Edit transcript", exact: true }).click();
  const correction = page.getByRole("textbox", { name: "Passage 1", exact: true });
  await correction.fill("A correction kept in the Transcript view");
  await page.getByRole("button", { name: "Close", exact: true }).click();
  const keep = page.getByRole("button", { name: "Keep editing", exact: true });
  await expect(keep).toBeFocused();
  await keep.click();
  await expect(correction).toBeVisible();
  await expect(correction).toHaveValue("A correction kept in the Transcript view");
});

for (const width of [1280, 390]) {
  test(`metadata conflicts stay visible outside both panes at ${width}px`, async ({ page }) => {
    await openMediaRefinement(page, width);
    await watch(page);
    await page.getByRole("textbox", { name: "Title", exact: true }).fill("A local draft that conflicts");
    const current = { id: "media-frame-interview", sourceId: "video-library", kind: "video", version: 2,
      name: "Newer server title", originalName: "interview-master.mp4", mimeType: "video/mp4", sizeBytes: 1024,
      preview: "browser", tags: ["interview"], rightsStatus: "complete", description: null, license: null, credit: null,
      createdAt: null, updatedAt: null, viewingCopy: { state: "ready", width: 640, height: 360, durationSeconds: 5400, sizeBytes: 1024 } };
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    let requested = false;
    await page.route("**/cmsUpdateSourceMediaMetadata", async route => {
      requested = true;
      await pending;
      await route.fulfill({ status: 409, json: { error: "The saved video changed", current } });
    });
    // Save sits in the Save changes group; the result shows in the frame notices, outside both panes.
    await page.getByRole("region", { name: "Save changes", exact: true }).getByRole("button", { name: "Save details", exact: true }).click();
    await expect.poll(() => requested).toBe(true);
    await page.getByRole("tab", { name: "Comments", exact: true }).click();
    await read(page);
    finish();
    const notices = page.locator(".media-dialog-notices");
    await expect(notices.getByText("This video changed. Reload its current details before saving.", { exact: true })).toBeInViewport();
    const reload = notices.getByRole("button", { name: "Reload details", exact: true });
    await expect(reload).toBeInViewport();
    await reload.click();
    // The question holds the typed title. Escape closes only the question, and the viewer stays open.
    const question = page.getByRole("dialog", { name: "Load the saved version?", exact: true });
    await expect(question.getByRole("button", { name: "Keep editing", exact: true })).toBeFocused();
    await expect(question.getByRole("textbox", { name: "Your unsaved text", exact: true })).toHaveValue("A local draft that conflicts");
    await expect(question.getByRole("button", { name: "Load the saved version", exact: true })).toBeInViewport();
    await page.keyboard.press("Escape");
    await expect(question).toHaveCount(0);
    await expect(reload).toBeFocused();
    await reload.click();
    await question.getByRole("button", { name: "Load the saved version", exact: true }).click();
    await watch(page);
    await page.getByRole("tab", { name: "Details", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Title", exact: true })).toHaveValue("Newer server title");
    await expect(notices.getByRole("button", { name: "Reload details", exact: true })).toHaveCount(0);
  });
}

for (const [item, message] of [["Original video", "The original file could not be downloaded. Try again."],
  ["Web copy", "The web copy could not be downloaded. Try again."]]) {
  test(`phone transcript keeps the ${item} download failure visible`, async ({ page }) => {
    await openMediaRefinement(page, 390);
    await page.route("**/cmsCreateSourceMediaRead", route => route.fulfill({ status: 503, json: { error: "Unavailable" } }));
    await page.getByRole("button", { name: "Download", exact: true }).click();
    await page.getByRole("menuitem", { name: new RegExp(`^${item}`) }).click();
    await expect(page.locator(".media-dialog-notices").getByText(message, { exact: true })).toBeInViewport();
    await page.getByRole("button", { name: "Bookmarks", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Bookmark name", exact: true })).toBeEnabled();
  });
}

for (const width of [390, 1280]) {
  test(`${width}px keeps preview failure, renewal progress and recovery visible`, async ({ page }) => {
    await openMediaRefinement(page, width);
    let finish!: () => void;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    let pending = false;
    await page.route("**/cmsCreateSourceMediaRead", async route => {
      pending = true;
      await gate;
      await route.fulfill({ status: 503, json: { error: "Unavailable" } });
    });
    await page.locator("video").evaluate(video => {
      (window as unknown as { retainedPlayer: HTMLVideoElement }).retainedPlayer = video as HTMLVideoElement;
      video.dispatchEvent(new Event("error"));
    });
    const notices = page.locator(".media-dialog-notices");
    await expect(notices.getByText(/Playback stopped/)).toBeInViewport();
    const refresh = notices.getByRole("button", { name: "Refresh preview", exact: true });
    await refresh.click();
    await expect.poll(() => pending).toBe(true);
    const progress = notices.getByRole("status", { name: "Renewing private preview", exact: true });
    try {
      await expect(progress).toBeInViewport();
    } finally { finish(); }
    await expect(notices.getByRole("alert").filter({ hasText: "The preview could not be opened. Try again or download the original file." })).toBeInViewport();
    await expect(progress).toHaveCount(0);
    expect(await page.locator("video").evaluate(video => video === (window as unknown as { retainedPlayer: HTMLVideoElement }).retainedPlayer)).toBe(true);
    await expect(refresh).toBeInViewport();
    await page.unroute("**/cmsCreateSourceMediaRead");
    const recovered = page.waitForResponse("**/cmsCreateSourceMediaRead");
    await refresh.click();
    expect((await recovered).status()).toBe(200);
    await expect(progress).toHaveCount(0);
    await expect(notices.getByText("Video access needs attention", { exact: true })).toHaveCount(0);
  });
}

test("a valid phone metadata save confirms outside the panes and keeps the active pane and context", async ({ page }) => {
  await openMediaRefinement(page, 390);
  await watch(page);
  await page.getByRole("textbox", { name: "Title", exact: true }).fill("Saved from the transcript view");
  await page.route("**/cmsUpdateSourceMediaMetadata", route => route.fulfill({ json: { success: true, asset: {
    id: "media-frame-interview", sourceId: "video-library", kind: "video", version: 2,
    name: "Saved from the transcript view", originalName: "interview-master.mp4", mimeType: "video/mp4", sizeBytes: 1024,
    preview: "browser", tags: ["interview"], rightsStatus: "complete", description: null, license: null, credit: null,
    createdAt: null, updatedAt: null, viewingCopy: { state: "ready", width: 640, height: 360, durationSeconds: 5400, sizeBytes: 1024 },
  } } }));
  await page.getByRole("region", { name: "Save changes", exact: true }).getByRole("button", { name: "Save details", exact: true }).click();
  await page.getByRole("tab", { name: "Comments", exact: true }).click();
  await read(page);
  await expect(page.locator(".media-dialog-notices").getByText("Video details saved.", { exact: true })).toBeInViewport();
  await watch(page, "Comments");
  await expect(page.getByRole("tab", { name: "Comments", exact: true })).toHaveAttribute("aria-selected", "true");
});

test("a phone link to a video time opens the visible player at that moment", async ({ page }) => {
  const requests = await openMediaRefinement(page, 390);
  await page.goto("/gallery.html?embed=media-refinement-frame&presentation=icons&asset=media-frame-interview&t=12");
  await expect(page.locator("video")).toBeInViewport();
  await expect.poll(() => page.locator("video").evaluate((video: HTMLVideoElement) => video.currentTime)).toBe(12);
  expect(requests.some(endpoint => endpoint.startsWith("cmsRequest"))).toBe(false);
});

for (const [width, height] of [[1280, 800], [1024, 768]]) {
  test(`${width}px Create a clip opens below the pinned player, not under it`, async ({ page }) => {
    await openMediaRefinement(page, width);
    await page.setViewportSize({ width, height });
    await settle(page);
    // Side by side, the panel under the player is the one place that offers a clip.
    await expect(page.getByRole("region", { name: "Clip, transcribe and details", exact: true })).toHaveCount(0);
    await expect(page.getByText("Create a clip", { exact: true })).toBeHidden();
    await openTools(page);
    await page.getByText("Create a clip", { exact: true }).click();
    await expect(page.getByRole("textbox", { name: "In time", exact: true })).toBeVisible();
    await settle(page);
    const geometry = await page.evaluate(() => {
      const preview = document.querySelector<HTMLElement>(".video-viewer-preview")!;
      const focused = document.activeElement as HTMLElement;
      return { pinned: !preview.hasAttribute("data-unpinned"), previewBottom: preview.getBoundingClientRect().bottom,
        focusTop: focused.getBoundingClientRect().top, inContext: Boolean(focused.closest(".video-viewer-context")) };
    });
    expect(geometry.pinned).toBe(true);
    expect(geometry.inContext).toBe(true);
    expect(geometry.focusTop).toBeGreaterThanOrEqual(geometry.previewBottom - 1);
    // Scrolled down, the sticky context tabs sit below the pinned player, not under it.
    await page.locator(".video-viewer-context").evaluate(element => { element.scrollTop = element.scrollHeight; });
    await settle(page);
    const tabs = await page.evaluate(() => ({
      previewBottom: document.querySelector<HTMLElement>(".video-viewer-preview")!.getBoundingClientRect().bottom,
      tabsTop: document.querySelector<HTMLElement>(".video-context-tabs")!.getBoundingClientRect().top,
    }));
    expect(tabs.tabsTop).toBeGreaterThanOrEqual(tabs.previewBottom - 1);
    // A field reached by Tab from below scrolls out from under the sticky tabs (WCAG 2.4.11).
    const parkedTop = await page.locator(".video-viewer-context").evaluate(column => {
      const tabs = column.querySelector<HTMLElement>(".video-context-tabs")!;
      column.scrollTop = 0;
      const panel = document.getElementById(tabs.querySelector("[aria-selected='true']")!.getAttribute("aria-controls")!)!;
      const target = [...panel.querySelectorAll<HTMLElement>(":is(input, select, textarea):not(:disabled)")]
        .find(element => element.checkVisibility() && element.getBoundingClientRect().top > tabs.getBoundingClientRect().bottom + 40)!;
      target.dataset.parked = "";
      // Park the field right under the stuck tabs.
      const stuckTop = column.getBoundingClientRect().top + parseFloat(getComputedStyle(tabs).top);
      column.scrollTop += target.getBoundingClientRect().top - stuckTop;
      return target.getBoundingClientRect().top;
    });
    const tabsBox = (await page.locator(".video-context-tabs").boundingBox())!;
    expect(parkedTop).toBeLessThan(tabsBox.y + tabsBox.height);
    await page.locator("[data-parked]").focus();
    await expect(page.locator("[data-parked]")).toBeFocused();
    const fieldBox = (await page.locator("[data-parked]").boundingBox())!;
    expect(fieldBox.y).toBeGreaterThanOrEqual(tabsBox.y + tabsBox.height - 1);
  });
}

for (const [width, height] of [[390, 844], [1280, 800], [1920, 1080]]) {
  test(`${width}px gives the player the shape of its video, one row per toolbar and one help control`, async ({ page }) => {
    await openMediaRefinement(page, width, "icons");
    await page.setViewportSize({ width, height });
    await settle(page);
    const video = page.locator(".video-viewer-preview video");
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.videoWidth)).toBeGreaterThan(0);
    // A box with another shape than the video shows dark bars beside it.
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) =>
      Math.abs(element.clientWidth / element.clientHeight - element.videoWidth / element.videoHeight))).toBeLessThan(0.02);
    const rows = await page.evaluate(() => Object.fromEntries([".transcript-command-bar", ".video-viewer-tools-row"].map(bar => [bar,
      new Set([...document.querySelectorAll(`${bar} :is(button, .ui-segmented-face)`)].map(control => {
        const box = control.getBoundingClientRect();
        return Math.round(box.top + box.height / 2);
      })).size])));
    expect(rows).toEqual({ ".transcript-command-bar": 1, ".video-viewer-tools-row": width < 800 ? 0 : 1 });
    if (width >= 1280) {
      const divider = await page.locator(".video-viewer-resize").evaluate(element => {
        const reading = document.querySelector(".video-viewer-reading")!.getBoundingClientRect();
        const context = document.querySelector(".video-viewer-context")!.getBoundingClientRect();
        return { gap: reading.left - context.right, width: element.getBoundingClientRect().width };
      });
      expect(divider).toEqual({ gap: 12, width: 12 });
    }
    // The keys and the preview state are behind the one help control beside the seek bar.
    await expect(page.getByText(/With the player or comment markers focused/).locator("visible=true")).toHaveClass("sr-only");
    await page.getByRole("button", { name: "About the player and its keys", exact: true }).click();
    await expect(page.locator(".tooltip-surface")).toContainText("I and O set a range");
    // Phone: the speaker is on the same line as the time.
    if (width === 390) {
      const row = page.locator(".transcript-row").first();
      const middle = async (selector: string) => { const box = (await row.locator(selector).boundingBox())!; return box.y + box.height / 2; };
      expect(Math.abs(await middle(".transcript-timestamp") - await middle(".transcript-speaker"))).toBeLessThan(1);
    }
  });
}

test("a tall window gives its extra height to the player and keeps the clip tools and Comments in view", async ({ page }) => {
  await openMediaRefinement(page, 1920);
  const player = page.locator(".video-viewer-preview video");
  const size = async (height: number) => {
    await page.setViewportSize({ width: 1920, height });
    await settle(page);
    return (await player.boundingBox())!;
  };
  const low = await size(900);
  const tall = await size(1080);
  expect(tall.height).toBeGreaterThan(low.height * 1.3);
  expect(await page.locator(".video-viewer-preview").getAttribute("data-unpinned")).toBeNull();
  await expect(page.getByRole("button", { name: "Clip, copies and exports", exact: true })).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("tab", { name: "Comments", exact: true })).toBeInViewport({ ratio: 1 });
  // The sample's web copy is 640 pixels wide.
  expect((await size(2160)).width).toBeLessThanOrEqual(960);
});

test("player size and wide column change the layout without restarting the video, and are remembered", async ({ page }) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem("layout-test-cleared")) return;
    sessionStorage.setItem("layout-test-cleared", "1");
    localStorage.removeItem("cms.video-viewer.context-width");
    localStorage.removeItem("cms.video-viewer.player");
  });
  await openMediaRefinement(page, 1280);
  await settle(page);
  let controls = await viewLayout(page);
  const video = page.locator(".video-viewer-preview video");
  await video.evaluate(element => { (element as HTMLVideoElement & { layoutProbe?: boolean }).layoutProbe = true; });
  const sameVideo = () => video.evaluate(element => (element as HTMLVideoElement & { layoutProbe?: boolean }).layoutProbe === true);
  const playerHeight = () => video.evaluate(element => element.getBoundingClientRect().height);
  await expect(controls.getByRole("radio", { name: "Large" })).toBeChecked();
  await expect(controls.getByRole("radio", { name: "Video & details" })).toBeChecked();
  const large = await playerHeight();

  await controls.getByRole("radio", { name: "Compact" }).click();
  await expect.poll(playerHeight).toBeLessThan(large);
  expect(await sameVideo()).toBe(true);

  await controls.getByRole("radio", { name: "Mini" }).click();
  const preview = page.locator(".video-viewer-preview");
  await expect(preview).toHaveCSS("position", "fixed");
  expect(await sameVideo()).toBe(true);
  // The mini player sits in the bottom-right corner and leaves no pinned room in the column.
  const corner = await preview.evaluate(element => {
    const box = element.getBoundingClientRect();
    return { right: innerWidth - box.right, bottom: innerHeight - box.bottom,
      pinned: getComputedStyle(element.parentElement!).getPropertyValue("--video-viewer-pinned-height").trim() };
  });
  expect(corner).toEqual({ right: 24, bottom: 24, pinned: "0px" });
  const handle = page.getByRole("button", { name: /^Move mini player/ });
  await handle.focus();
  await handle.press("ArrowLeft");
  await handle.press("ArrowUp");
  await expect.poll(() => preview.evaluate(element => innerWidth - element.getBoundingClientRect().right)).toBe(48);
  await expect.poll(() => preview.evaluate(element => innerHeight - element.getBoundingClientRect().bottom)).toBe(48);
  await handle.press("Home");
  await expect.poll(() => preview.evaluate(element => innerWidth - element.getBoundingClientRect().right)).toBe(24);

  controls = await viewLayout(page);
  await controls.getByRole("radio", { name: "Transcript" }).click();
  const fraction = () => page.locator(".video-viewer-context").evaluate(element =>
    element.getBoundingClientRect().width / element.parentElement!.getBoundingClientRect().width);
  await expect.poll(fraction).toBeCloseTo(0.34, 2);
  expect(await page.evaluate(() => localStorage.getItem("cms.video-viewer.context-width"))).toBe("34");

  await openMediaRefinement(page, 1280);
  await settle(page);
  await expect(page.locator(".video-viewer-preview")).toHaveCSS("position", "fixed");
  controls = await viewLayout(page);
  await expect(controls.getByRole("radio", { name: "Transcript" })).toBeChecked();
  await expect.poll(fraction).toBeCloseTo(0.34, 2);
  await page.getByRole("button", { name: "Restore player", exact: true }).click();
  controls = await viewLayout(page);
  await expect(controls.getByRole("radio", { name: "Large" })).toBeChecked();
  await expect(page.locator(".video-viewer-preview")).toHaveCSS("position", "sticky");
});

test("390px shows no layout controls and keeps the Large player even when Mini is stored", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("cms.video-viewer.player", JSON.stringify({ size: "mini", miniOffset: { x: 24, y: 24 } })));
  await openMediaRefinement(page, 390);
  await watch(page);
  await expect(page.getByRole("button", { name: "View", exact: true })).toHaveCount(0);
  await expect(page.locator(".video-viewer-workspace")).toHaveAttribute("data-player", "large");
  await expect(page.locator(".video-viewer-preview")).not.toHaveAttribute("data-mini");
});

test("the mini player stays on screen, keeps the correction return and leaves focus reveal under the sticky tabs", async ({ page }) => {
  await page.addInitScript(() => {
    if (!localStorage.getItem("cms.video-viewer.player")) localStorage.setItem("cms.video-viewer.player", JSON.stringify({ size: "mini", miniOffset: { x: 24, y: 24 } }));
  });
  await openMediaRefinement(page, 1280);
  await page.setViewportSize({ width: 1280, height: 500 });
  await settle(page);
  const preview = page.locator(".video-viewer-preview");
  await expect(preview).toHaveCSS("position", "fixed");
  // Portrait or short windows: the player is capped, so the whole mini window fits.
  const box = async () => preview.evaluate(element => { const r = element.getBoundingClientRect(); return { top: r.top, left: r.left, right: r.right, bottom: r.bottom }; });
  expect((await box()).top).toBeGreaterThanOrEqual(0);
  expect(await page.locator(".video-viewer-correction-return").evaluate(element => getComputedStyle(element).display)).not.toBe("none");
  // Moving far up and left stops with the whole window, Restore player included, on screen.
  const handle = page.getByRole("button", { name: /^Move mini player/ });
  for (let step = 0; step < 60; step += 1) { await handle.press("ArrowLeft"); await handle.press("ArrowUp"); }
  await expect.poll(async () => (await box()).left).toBeGreaterThanOrEqual(0);
  expect((await box()).top).toBeGreaterThanOrEqual(0);
  await expect(page.getByRole("button", { name: "Restore player", exact: true })).toBeInViewport();
  await handle.press("Home");
  // With the player floating, a field parked under the stuck tabs is still revealed when focused.
  await page.setViewportSize({ width: 1280, height: 800 });
  await settle(page);
  const parkedTop = await page.locator(".video-viewer-context").evaluate(column => {
    const tabs = column.querySelector<HTMLElement>(".video-context-tabs")!;
    column.scrollTop = 0;
    const panel = document.getElementById(tabs.querySelector("[aria-selected='true']")!.getAttribute("aria-controls")!)!;
    const target = [...panel.querySelectorAll<HTMLElement>(":is(input, select, textarea):not(:disabled)")]
      .find(element => element.checkVisibility() && element.getBoundingClientRect().top > tabs.getBoundingClientRect().bottom + 40)!;
    target.dataset.parked = "";
    column.scrollTop += target.getBoundingClientRect().top - (column.getBoundingClientRect().top + parseFloat(getComputedStyle(tabs).top));
    return target.getBoundingClientRect().top;
  });
  const tabsBox = (await page.locator(".video-context-tabs").boundingBox())!;
  expect(parkedTop).toBeLessThan(tabsBox.y + tabsBox.height);
  await page.locator("[data-parked]").focus();
  expect((await page.locator("[data-parked]").boundingBox())!.y).toBeGreaterThanOrEqual(tabsBox.y + tabsBox.height - 1);
  // Focus on the floating player's own controls never scrolls the column, even level with the tabs.
  const restore = page.getByRole("button", { name: "Restore player", exact: true });
  const levelWithTabs = async () => {
    const [button, tabs] = await Promise.all([restore.boundingBox(), page.locator(".video-context-tabs").boundingBox()]);
    return button!.y > tabs!.y && button!.y < tabs!.y + tabs!.height;
  };
  for (let step = 0; step < 60 && !(await levelWithTabs()); step += 1) await handle.press("ArrowUp");
  expect(await levelWithTabs()).toBe(true);
  const column = page.locator(".video-viewer-context");
  const scrolled = await column.evaluate(element => element.scrollTop);
  await page.getByRole("button", { name: "Restore player", exact: true }).focus();
  expect(await column.evaluate(element => element.scrollTop)).toBe(scrolled);
  // A drag starts where the window shows, even when a stored offset lies past the window edge.
  await page.evaluate(() => localStorage.setItem("cms.video-viewer.player", JSON.stringify({ size: "mini", miniOffset: { x: 5000, y: 24 } })));
  await openMediaRefinement(page, 1280);
  const shownRight = await preview.evaluate(element => innerWidth - element.getBoundingClientRect().right);
  const grip = (await handle.boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2 + 10, grip.y + grip.height / 2);
  await page.mouse.up();
  await expect.poll(() => preview.evaluate(element => innerWidth - element.getBoundingClientRect().right)).toBeCloseTo(shownRight - 10, 0);
});

test("the default split fits a narrow desktop window, and the wide column follows the wider pane", async ({ page }) => {
  await page.addInitScript(() => localStorage.removeItem("cms.video-viewer.context-width"));
  await openMediaRefinement(page, 800);
  await page.setViewportSize({ width: 800, height: 800 });
  await settle(page);
  const fit = await page.locator(".video-viewer-workspace").evaluate(workspace => ({
    workspace: workspace.getBoundingClientRect().right,
    reading: workspace.querySelector(".video-viewer-reading")!.getBoundingClientRect().right }));
  expect(fit.reading).toBeLessThanOrEqual(fit.workspace + 1);
  // 49.75% at 1280 leaves Watch & details wider than the transcript once the separator is counted.
  await page.addInitScript(() => localStorage.setItem("cms.video-viewer.context-width", "49.75"));
  await openMediaRefinement(page, 1280);
  await settle(page);
  const panes = await page.locator(".video-viewer-workspace").evaluate(workspace => ({
    context: workspace.querySelector(".video-viewer-context")!.getBoundingClientRect().width,
    reading: workspace.querySelector(".video-viewer-reading")!.getBoundingClientRect().width }));
  expect(panes.context).toBeGreaterThan(panes.reading);
  await expect((await viewLayout(page)).getByRole("radio", { name: "Video & details" })).toBeChecked();
});

test("in the phone Details sheet a double Save or Restore sends one request", async ({ page }) => {
  const requests = await openMediaRefinement(page, 390, "icons", { originalState: "archived" });
  await watch(page);
  const sheet = page.getByRole("dialog", { name: "Details and comments", exact: true });
  const count = (endpoint: string) => requests.filter(item => item === endpoint).length;

  const restore = page.getByRole("button", { name: "Restore original", exact: true });
  await restore.dblclick();
  await expect(page.locator(".media-dialog-notices")).toContainText("Original restoring");
  expect(count("cmsSourceMediaOriginal") - 1).toBe(1);

  let finishSave!: () => void;
  const saveHeld = new Promise<void>(resolve => { finishSave = resolve; });
  let saves = 0;
  await page.route("**/cmsUpdateSourceMediaMetadata", async route => {
    saves++;
    await saveHeld;
    await route.fulfill({ json: { success: true, asset: { id: "media-frame-interview", sourceId: "video-library", kind: "video", version: 2,
      name: "Saved once", originalName: "interview-master.mp4", mimeType: "video/mp4", sizeBytes: 1024, preview: "browser",
      tags: ["interview"], rightsStatus: "complete", description: null, license: null, credit: null, createdAt: null, updatedAt: null,
      viewingCopy: { state: "ready", width: 640, height: 360, durationSeconds: 5400, sizeBytes: 1024 } } } });
  });
  await sheet.getByRole("textbox", { name: "Title", exact: true }).fill("Saved once");
  const save = sheet.getByRole("region", { name: "Save changes", exact: true }).getByRole("button", { name: "Save details", exact: true });
  await save.dblclick();
  await expect.poll(() => saves).toBe(1);
  const saved = page.waitForResponse("**/cmsUpdateSourceMediaMetadata");
  finishSave();
  await saved;
  await expect(page.locator(".media-dialog-notices").getByText("Video details saved.", { exact: true })).toBeVisible();
  expect(saves).toBe(1);

  // Delete is not offered by this specimen; SourceMediaLibrary.test.tsx covers it in the sheet at 390px.
});

for (const width of [320, 390]) {
  test(`${width}px keeps the dock on one row, and Comments opens the comments`, async ({ page }) => {
    await openMediaRefinement(page, width);
    const buttons = page.locator(".video-viewer-create button");
    await expect(buttons).toHaveText(["Clip", "Transcribe", "Details", "Comments"]);
    const boxes = await buttons.evaluateAll(all => all.map(button => button.getBoundingClientRect().toJSON() as DOMRect));
    expect(new Set(boxes.map(box => box.top)).size).toBe(1);
    expect(boxes[0].left).toBeGreaterThanOrEqual(0);
    expect(boxes[3].right).toBeLessThanOrEqual(width);
    await buttons.nth(3).click();
    const details = page.getByRole("dialog", { name: "Details and comments", exact: true });
    await expect(details.getByRole("tab", { name: "Comments", exact: true })).toHaveAttribute("aria-selected", "true");
    await expect(buttons.nth(3)).toHaveAttribute("aria-expanded", "true");
    await buttons.nth(2).click();
    await expect(details.getByRole("tab", { name: "Details", exact: true })).toHaveAttribute("aria-selected", "true");
  });
}

test("phone sheets follow the player, the dock, nested Escape and a narrowing window", async ({ page }) => {
  const requests = await openMediaRefinement(page, 1280);
  const dock = page.locator(".video-viewer-create");
  const details = page.getByRole("dialog", { name: "Details and comments", exact: true });
  const clip = page.getByRole("dialog", { name: "Clip, copies and exports", exact: true });

  // Focus in the clip tools at desktop width stays shown in the Clip sheet when the window narrows.
  await openTools(page);
  await page.getByText("Create a clip", { exact: true }).click();
  const inTime = page.getByRole("textbox", { name: "In time", exact: true });
  await inTime.focus();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(clip).toBeVisible();
  await expect(details).toBeHidden();
  await expect(inTime).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(clip).toBeHidden();

  // C on the player shows the comment composer, which takes focus, in the Details sheet.
  const video = page.locator("video");
  await video.focus();
  await page.keyboard.press("c");
  await expect(details).toBeVisible();
  await expect(details.getByRole("tab", { name: "Comments", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(details.getByRole("textbox", { name: "New comment", exact: true })).toBeFocused();

  // A mention list in the composer takes Escape first; the sheet stays open.
  const composer = details.getByRole("textbox", { name: "New comment", exact: true });
  await composer.fill("Ask @al");
  await composer.press("Escape");
  await expect(details).toBeVisible();
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue("Ask @al");

  // Transcribe in the dock closes a full-height sheet to show the transcript it focuses.
  await details.getByRole("button", { name: /^Resize Details and comments sheet/ }).press("End");
  await dock.getByRole("button", { name: "Transcribe", exact: true }).click();
  await expect(details).toBeHidden();
  const search = page.getByRole("searchbox", { name: "Search loaded transcript" });
  await expect(search).toBeFocused();
  await expect(search).toBeInViewport();
  expect(requests.some(endpoint => endpoint.startsWith("cmsRequest"))).toBe(false);
});

test("phone Escape closes a popover over a sheet first, then the visual top sheet, then nothing under it", async ({ page }) => {
  await openMediaRefinement(page, 390);
  const dock = page.locator(".video-viewer-create");
  const details = page.getByRole("dialog", { name: "Details and comments", exact: true });
  const clip = page.getByRole("dialog", { name: "Clip, copies and exports", exact: true });
  const viewer = page.getByRole("dialog", { name: "Waterfront oral history — interview master", exact: true });

  // A header popover over the Details sheet takes Escape first; the next Escape, from the header,
  // closes the sheet; the viewer stays open.
  await dock.getByRole("button", { name: "Details", exact: true }).click();
  await expect(details).toBeVisible();
  const bookmarks = page.getByRole("button", { name: "Bookmarks", exact: true });
  await bookmarks.click();
  const panel = page.getByRole("dialog", { name: "Video bookmarks", exact: true });
  await expect(panel).toBeVisible();
  // The browser tells the button that the panel covers the mouse one frame later. A click dismisses the
  // button's hint until then, so an Escape in that frame, which no person can press, returns without a hint.
  await expect.poll(() => bookmarks.evaluate(element => element.matches(":hover"))).toBe(false);
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(details).toBeVisible();
  await expect(bookmarks).toBeFocused();
  // Focus came back from the keyboard, so the button's hint shows; Escape dismisses the hint first.
  const hint = page.locator(".tooltip-surface");
  await expect(hint).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(hint).toBeHidden();
  await expect(details).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(details).toBeHidden();
  await expect(viewer).toBeVisible();

  // Escape from a control in a lower sheet closes the sheet on top of it.
  await dock.getByRole("button", { name: "Clip", exact: true }).click();
  await expect(clip).toBeVisible();
  await clip.getByRole("button", { name: /^Resize Clip, copies and exports sheet/ }).press("End");
  await dock.getByRole("button", { name: "Details", exact: true }).click();
  await expect(details).toBeVisible();
  await details.getByRole("button", { name: /^Resize Details and comments sheet/ }).press("Home");
  const inTime = clip.getByRole("textbox", { name: "In time", exact: true });
  await inTime.focus();
  await page.keyboard.press("Escape");
  await expect(details).toBeHidden();
  await expect(clip).toBeVisible();
  await expect(viewer).toBeVisible();
});

test("phone Details sheet reveals a focused field from under its sticky tabs", async ({ page }) => {
  await openMediaRefinement(page, 390);
  await page.locator(".video-viewer-create").getByRole("button", { name: "Details", exact: true }).click();
  const details = page.getByRole("dialog", { name: "Details and comments", exact: true });
  await expect(details).toBeVisible();
  await details.getByRole("button", { name: /^Resize Details and comments sheet/ }).press("End");
  const tabs = details.locator(".video-context-tabs");
  const field = details.getByRole("textbox", { name: "Title", exact: true });
  await expect(tabs).toBeVisible();
  // Scroll the sheet body so the field sits under the sticky tabs, then focus it as Shift+Tab would.
  const body = details.locator(".ui-sheet-body");
  const [fieldBox, bodyBox] = await Promise.all([field.boundingBox(), body.boundingBox()]);
  await body.evaluate((element, delta) => { element.scrollTop += delta; }, fieldBox!.y - bodyBox!.y - 4);
  const covered = async () => {
    const [f, t] = await Promise.all([field.boundingBox(), tabs.boundingBox()]);
    return f!.y < t!.y + t!.height - 0.5;
  };
  expect(await covered()).toBe(true);
  await field.focus();
  await expect.poll(covered).toBe(false);
  await expect(field).toBeInViewport();
});

test("phone Save in the video details keeps its word beside the check", async ({ page }) => {
  await openMediaRefinement(page, 390);
  await watch(page);
  const save = page.locator(".video-inspector-footer").getByRole("button", { name: "Save details", exact: true });
  await expect(save.locator(".icon")).toBeVisible();
  const word = await save.getByText("Save details", { exact: true }).evaluate(element => element.getBoundingClientRect().width);
  expect(word).toBeGreaterThan(40);
});
