import { expect, shownText, test, expectSamePlace } from "./fixtures";
import type { Page } from "@playwright/test";
import { answerPlugins, COMMIT, measureShift, OLDER_COMMIT, RECORD_SHIFTS, release, RELEASES, REPOSITORY, takeShift, UPDATE_COMMIT, wait } from "./plugin-fixtures";

// The plugin library (docs/cms/plugins.md, build-order item 5) in the real shell: cards with an
// icon or a monogram tile, and a detail view with branding, version and data connections.

for (const [width, height] of [[1440, 1000], [390, 844]]) {
  test(`the plugin library and a plugin's detail view at ${width}x${height}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height });
    await answerPlugins(page);
    await page.goto("/gallery.html?embed=shell-plugins");
    const card = page.getByRole("link", { name: /NJ electricity/ });
    await expect(card.locator("img")).toBeVisible();
    await expect(page.getByRole("link", { name: /Data Hub/ }).getByText("DH")).toBeVisible();
    await expect(card.getByText("Held")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await expect(page.getByText("How plugins work", { exact: true })).toBeVisible();
    // The rail scrolls: its last destination can always be reached.
    if (width >= 992) {
      const last = page.getByRole("navigation", { name: "Primary" }).getByRole("link").last();
      await last.scrollIntoViewIfNeeded();
      await expect(last).toBeInViewport({ ratio: 1 });
      await page.getByRole("navigation", { name: "Primary" }).evaluate((nav) => { nav.scrollTop = 0; });
    }
    await page.screenshot({ path: testInfo.outputPath(`plugins-library-${width}.png`), fullPage: true });

    await card.click();
    const detail = page.getByRole("article", { name: "NJ electricity" });
    await expect(detail.getByRole("link", { name: "New Jersey electricity" }).first()).toBeVisible();
    await expect(detail.getByText(/staff draft open\. It clears when the Boardwalk dataset/)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`plugins-detail-${width}.png`), fullPage: true });

    await detail.getByRole("link", { name: "All plugins" }).click();
    await page.getByRole("button", { name: "Install a plugin" }).click();
    const install = page.getByRole("dialog", { name: "Install a plugin" });
    await install.getByLabel("GitHub link").fill(`https://github.com/${REPOSITORY}`);
    await install.getByRole("button", { name: "Review install" }).click();
    const review = page.getByRole("dialog", { name: "Install this plugin?" });
    await expect(review.getByRole("link", { name: new RegExp(COMMIT.slice(0, 8)) })).toBeVisible();
    await expect(review.getByText("Adds its own staff screens")).toBeVisible();
    await expect(review.getByLabel(/Who sees its screens/)).toHaveValue("admin");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    // The dialog scrolls inside the viewport, and its buttons stay in view at its foot.
    await expect(review.getByRole("button", { name: "Install" })).toBeInViewport({ ratio: 1 });
    await expect(review.getByRole("button", { name: "Back" })).toBeInViewport({ ratio: 1 });
    const box = await review.boundingBox();
    expect(box!.x).toBeGreaterThan(0);
    expect(box!.x + box!.width).toBeLessThan(width);
    await page.screenshot({ path: testInfo.outputPath(`plugins-install-${width}.png`) });
    await review.getByLabel(/Who sees its screens/).scrollIntoViewIfNeeded();
    await expect(review.getByRole("button", { name: "Install" })).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: testInfo.outputPath(`plugins-install-end-${width}.png`) });
  });

  test(`a publisher sees connections without install or the off switch at ${width}x${height}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height });
    await answerPlugins(page);
    await page.goto("/gallery.html?embed=shell-plugins-publisher");
    await expect(page.getByRole("button", { name: "Install a plugin" })).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Requests from staff" })).toHaveCount(0);
    await page.getByRole("button", { name: "Ask an admin for a plugin" }).click();
    const ask = page.getByRole("dialog", { name: "Ask an admin for a plugin" });
    await ask.getByLabel("What do you need?").fill("A plugin for the shore tide gauges.");
    await page.screenshot({ path: testInfo.outputPath(`plugins-ask-${width}.png`) });
    await ask.getByRole("button", { name: "Send request" }).click();
    await page.getByRole("dialog", { name: "Request sent" }).getByRole("button", { name: "Done" }).click();
    await page.getByRole("link", { name: /NJ electricity/ }).click();
    const detail = page.getByRole("article", { name: "NJ electricity" });
    await expect(detail.getByRole("button", { name: "Approve" })).toBeVisible();
    await expect(page.getByRole("switch")).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath(`plugins-publisher-${width}.png`), fullPage: true });
  });
}

async function openSlowPluginLibrary(page: Page, width: number, height: number) {
  await page.setViewportSize({ width, height });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
  await page.addInitScript(RECORD_SHIFTS);
  // Delay the app's data and icons while Vite serves the gallery modules at normal speed.
  const response = await answerPlugins(page, 1200);
  await page.goto("/gallery.html?embed=shell-plugins");
  const card = page.getByRole("link", { name: /NJ electricity/ });
  await expect(card.locator("img")).toBeVisible({ timeout: 20_000 });
  // Staff requests come last in the library, so nothing above them moves when they arrive.
  await expect(page.getByRole("region", { name: "Requests from staff" })).toBeVisible();
  await wait(600);
  return { response, card, load: await takeShift(page) };
}

for (const [width, height] of [[1440, 1000], [390, 844]]) {
  test(`no layout shift when opening and updating a plugin at ${width}x${height}`, async ({ page }, testInfo) => {
    const { response, card, load } = await openSlowPluginLibrary(page, width, height);
    const shifts: Record<string, number> = { load };

    const guide = page.getByText("How plugins work", { exact: true });
    await guide.click();
    await expect(page.getByRole("link", { name: /Boardwalk data plugin template on GitHub/ })).toBeVisible();
    shifts.guide = await measureShift(page);
    await guide.click();
    shifts.closeGuide = await measureShift(page);

    await card.click();
    const detail = page.getByRole("article", { name: "NJ electricity" });
    await expect(detail.getByRole("link", { name: "New Jersey electricity" }).first()).toBeVisible();
    // One column shows the update on the button that opens the panels.
    await expect(detail.getByText(width < 992 ? "1 update available" : "Update available", { exact: true })).toBeVisible();
    shifts.openPlugin = await measureShift(page);
    const about = detail.getByRole("button", { name: /^About this plugin/ });
    if (width < 992) {
      await expect(detail.getByRole("button", { name: "Check for updates" })).toBeHidden();
      await about.click();
      await expect(detail.getByText("Update available", { exact: true })).toBeVisible();
      shifts.openAbout = await measureShift(page);
    } else await expect(about).toBeHidden();
    const technical = detail.getByText("Technical details", { exact: true });
    await technical.click();
    await expect(detail.getByRole("link", { name: new RegExp(COMMIT.slice(0, 8)) })).toBeVisible();
    shifts.technicalDetails = await measureShift(page);
    await technical.click();
    shifts.closeTechnicalDetails = await measureShift(page);

    // The browser can scroll the dialog to hide a message that grew. Without that, any growth counts.
    await page.addStyleTag({ content: ".plugins-dialog { overflow-anchor: none; }" });
    const reviewUpdate = detail.getByRole("button", { name: "Review update" });
    const update = page.getByRole("dialog", { name: /^Update NJ electricity/ });
    response.sourceOnly = true;
    await reviewUpdate.click();
    await expect(update.getByText("Not ready to install", { exact: true })).toBeVisible();
    await expect(update.getByRole("button", { name: "Install update" })).toHaveCount(0);
    shifts.updateHold = await measureShift(page);
    const startBuild = update.getByRole("button", { name: "Start trusted build" });
    const checkBuild = update.getByRole("button", { name: "Check build status" });
    await startBuild.click();
    await expect(update.getByText("Boardwalk requested the build from GitHub.")).toBeVisible();
    await expect(startBuild).toBeDisabled();
    shifts.requestBuild = await measureShift(page);
    response.intake = "notFound";
    await checkBuild.click();
    await expect(update.getByText("Boardwalk found no recent run for this request. You can start the build again.")).toBeVisible();
    await expect(startBuild).toBeEnabled();
    shifts.retryBuild = await measureShift(page);
    await startBuild.click();
    await expect(update.getByText("Boardwalk requested the build from GitHub.")).toBeVisible();
    await expect(startBuild).toBeDisabled();
    response.intake = "running";
    await checkBuild.click();
    await expect(update.getByText("GitHub is building this release.")).toBeVisible();
    await expect(update.getByRole("link", { name: "View the GitHub build" })).toHaveAttribute("href", "https://github.com/example-org/boardwalk-host/actions/runs/123");
    shifts.checkBuild = await measureShift(page);
    await update.screenshot({ path: testInfo.outputPath(`plugins-build-running-${width}.png`) });
    await update.getByRole("button", { name: "Stop build" }).click();
    await expect(update.getByText("Stopped", { exact: true })).toBeVisible();
    await expect(startBuild).toBeEnabled();
    shifts.stopBuild = await measureShift(page);
    await update.screenshot({ path: testInfo.outputPath(`plugins-build-stopped-${width}.png`) });
    response.intake = "failed";
    await checkBuild.click();
    await expect(update.getByText("samples/rates.json", { exact: true })).toBeVisible();
    shifts.failedBuild = await measureShift(page);
    await update.getByText("samples/rates.json", { exact: true }).scrollIntoViewIfNeeded();
    await update.screenshot({ path: testInfo.outputPath(`plugins-build-failed-${width}.png`) });
    response.intake = "reviewing";
    await checkBuild.click();
    await expect(update.getByText(/^The build of this release passed Boardwalk's checks and waits for its code review/)).toBeVisible();
    shifts.codeReview = await measureShift(page);
    await update.screenshot({ path: testInfo.outputPath(`plugins-code-review-${width}.png`) });
    await update.getByRole("button", { name: "Close" }).click();
    await measureShift(page);

    response.sourceOnly = false;
    await reviewUpdate.click();
    await expect(update.getByRole("link", { name: new RegExp(UPDATE_COMMIT.slice(0, 8)) })).toBeVisible();
    shifts.updateReview = await measureShift(page);
    await page.screenshot({ path: testInfo.outputPath(`plugins-update-${width}.png`) });
    await update.getByRole("button", { name: "Install update" }).click();
    await expect(update).toBeHidden();
    await expect(detail.getByText("Version 1.5.0", { exact: true })).toBeVisible();
    await expect(detail.getByText("Up to date.", { exact: true })).toBeVisible();
    shifts.applyUpdate = await measureShift(page);

    const goBack = detail.getByRole("button", { name: "Return to the previous version" });
    await expect(goBack).toBeEnabled();
    await goBack.click();
    const confirmReturn = page.getByRole("dialog", { name: /^Return NJ electricity to version / });
    await expect(confirmReturn).toBeVisible();
    shifts.returnDialog = await measureShift(page);
    await page.screenshot({ path: testInfo.outputPath(`plugins-return-${width}.png`) });
    await confirmReturn.getByRole("button", { name: /^Return to version / }).click();
    await expect(confirmReturn).toBeHidden();
    await expect(detail.getByText("Version 1.5.0", { exact: true })).toHaveCount(0);
    await expect(detail.getByText("Update available", { exact: true })).toBeVisible();
    await expect(goBack).toBeFocused();
    shifts.returnVersion = await measureShift(page);

    response.updateUnavailable = true;
    await detail.getByRole("button", { name: "Check for updates" }).click();
    await expect(detail.getByText("This repository is not the one staff approved for the plugin.", { exact: true })).toBeVisible();
    shifts.updateError = await measureShift(page);
    response.updateUnavailable = false;

    await detail.getByRole("button", { name: "Approve" }).click();
    const approve = page.getByRole("dialog", { name: /Approve the waiting feed/ });
    await expect(approve).toBeVisible();
    await wait(400);
    shifts.approveDialog = await takeShift(page);
    await approve.getByRole("button", { name: "Cancel" }).click();
    await wait(400);
    await takeShift(page);

    await detail.getByRole("link", { name: "All plugins" }).click();
    await expect(card).toBeVisible();
    await wait(800);
    shifts.back = await takeShift(page);

    testInfo.annotations.push({ type: "layout-shift", description: JSON.stringify(shifts) });
    console.log(`LAYOUT_SHIFT ${width} ${JSON.stringify(shifts)}`);
    for (const [step, value] of Object.entries(shifts)) expect(value, step).toBe(0);
  });

  test(`no layout shift when staff decide about a feed at ${width}x${height}`, async ({ page }, testInfo) => {
    const { card, load } = await openSlowPluginLibrary(page, width, height);
    const shifts: Record<string, number> = { load };
    await card.click();
    const detail = page.getByRole("article", { name: "NJ electricity" });
    await expect(detail.getByRole("link", { name: "New Jersey electricity" }).first()).toBeVisible();
    await wait(800);
    await takeShift(page);
    const reviewed = detail.getByRole("checkbox", { name: "Approve each feed before it publishes" });
    await reviewed.last().click();
    await expect(reviewed.last()).toBeChecked();
    shifts.reviewFeeds = await measureShift(page);
    await detail.screenshot({ path: testInfo.outputPath(`plugins-feed-review-${width}.png`) });
    await detail.getByRole("button", { name: "Decline" }).first().click();
    const decline = page.getByRole("dialog", { name: /Decline the waiting feed/ });
    await decline.getByRole("textbox", { name: "Reason" }).fill("The source table shows a sum, not a rate.");
    await wait(400);
    shifts.declineDialog = await takeShift(page);
    await decline.screenshot({ path: testInfo.outputPath(`plugins-feed-decline-${width}.png`) });
    await takeShift(page);
    await decline.getByRole("button", { name: "Decline feed" }).click();
    const declined = detail.getByText(/by Sample Publisher: The source table shows a sum/);
    await expect(declined).toBeVisible();
    await wait(400);
    // The waiting feed and its buttons leave when the decision is saved. Staff caused that move, so the log
    // shows it without a limit. Everything after it stays still.
    const decision = await takeShift(page);
    await wait(800);
    shifts.afterDecline = await takeShift(page);
    await detail.screenshot({ path: testInfo.outputPath(`plugins-feed-declined-${width}.png`) });

    console.log(`LAYOUT_SHIFT feed decision ${width} ${JSON.stringify({ ...shifts, decision })}`);
    for (const [step, value] of Object.entries(shifts)) expect(value, step).toBe(0);
  });

  test(`no layout shift when clearing a request and installing a plugin at ${width}x${height}`, async ({ page }, testInfo) => {
    const { load } = await openSlowPluginLibrary(page, width, height);
    const shifts: Record<string, number> = { load };

    // A cleared request keeps its place: the badge takes the button's slot after the slow answer.
    const requests = page.getByRole("region", { name: "Requests from staff" });
    await requests.getByRole("button", { name: "Clear" }).first().click();
    await expect(requests.getByText("Cleared")).toBeVisible({ timeout: 10_000 });
    // The box is as high as its list: no scroll bar in it and no empty space under a short list.
    const spare = await requests.evaluate((box) => {
      const { bottom } = box.querySelector("li:last-child")!.getBoundingClientRect();
      return { hidden: box.scrollHeight - box.clientHeight, below: box.getBoundingClientRect().bottom - bottom };
    });
    expect(spare.hidden).toBe(0);
    expect(spare.below).toBeLessThanOrEqual(30);
    await wait(400);
    shifts.clearRequest = await takeShift(page);
    await page.evaluate(() => window.scrollTo(0, 0));

    await page.getByRole("button", { name: "Install a plugin" }).click();
    const install = page.getByRole("dialog", { name: "Install a plugin" });
    await expect(install).toBeVisible();
    await wait(400);
    shifts.installDialog = await takeShift(page);

    const input = install.getByLabel("GitHub link");
    await input.fill("https://example.org/coastal-figures");
    await install.getByRole("button", { name: "Review install" }).click();
    await expect(install.getByText(/Paste a GitHub repository link/)).toBeVisible();
    shifts.invalidLink = await measureShift(page);

    await input.fill("example-org/missing-files");
    await input.press("Enter");
    await expect(install.getByRole("status")).toContainText("The schema for dataset figures");
    shifts.installSourceError = await measureShift(page);

    await input.fill("example-org/repair-files");
    await input.press("Enter");
    const repairs = page.getByRole("dialog", { name: "Check the plugin files" });
    await expect(repairs.getByText("schemas/figures.json")).toBeVisible();
    await expect(repairs.getByText("package-lock.json")).toBeVisible();
    await expect(repairs.getByRole("button", { name: "Install", exact: true })).toHaveCount(0);
    shifts.repositoryRepairs = await measureShift(page);
    await repairs.screenshot({ path: testInfo.outputPath(`plugins-repository-repairs-${width}.png`) });
    await repairs.getByRole("button", { name: "Back" }).click();

    await input.fill(`https://github.com/${REPOSITORY}`);
    await measureShift(page);
    await input.press("Enter");
    const review = page.getByRole("dialog", { name: "Install this plugin?" });
    await expect(review.getByRole("heading", { name: "Install this plugin?" })).toBeFocused();
    await expect(review.getByText("Adds its own staff screens")).toBeVisible({ timeout: 10_000 });
    const releases = review.getByRole("combobox", { name: /release/i });
    await expect(releases).toHaveValue(RELEASES[0].tag);
    shifts.installPreview = await measureShift(page);

    await releases.selectOption(RELEASES[1].tag);
    await expect(review.getByRole("button", { name: "Install", exact: true })).toBeDisabled();
    await expect(review.getByRole("link", { name: new RegExp(OLDER_COMMIT.slice(0, 8)) })).toBeVisible();
    shifts.switchRelease = await measureShift(page);

    await review.getByRole("button", { name: "Back" }).click();
    await input.fill("example-org/no-releases");
    await install.getByRole("button", { name: "Review install" }).click();
    await expect(review.getByText(/default branch/)).toBeVisible();
    await expect(review.getByText("package-lock.json")).toBeVisible();
    await expect(review.getByRole("button", { name: "Install", exact: true })).toBeEnabled();
    shifts.defaultBranch = await measureShift(page);

    await review.getByRole("button", { name: "Back" }).click();
    await input.fill(`https://github.com/${REPOSITORY}/releases/tag/${RELEASES[1].tag}`);
    await install.getByRole("button", { name: "Review install" }).click();
    await expect(review.getByRole("link", { name: new RegExp(OLDER_COMMIT.slice(0, 8)) })).toHaveAttribute("href", `https://github.com/${REPOSITORY}/commit/${OLDER_COMMIT}`);
    await measureShift(page);
    await review.getByRole("button", { name: "Install", exact: true }).click();
    await expect(review).toBeHidden();
    const installed = page.getByRole("article", { name: "Coastal figures" });
    await expect(installed).toBeVisible();
    shifts.install = await measureShift(page);
    await expect(installed.getByText("Off", { exact: true })).toBeVisible();
    await installed.getByRole("switch", { name: "Plugin enabled" }).click();
    const turnOn = page.getByRole("dialog", { name: "Turn on Coastal figures?" });
    await turnOn.getByRole("button", { name: "Turn on" }).click();
    await expect(installed.getByText("On", { exact: true })).toBeVisible();
    shifts.turnOn = await measureShift(page);

    testInfo.annotations.push({ type: "layout-shift", description: JSON.stringify(shifts) });
    console.log(`LAYOUT_SHIFT ${width} ${JSON.stringify(shifts)}`);
    for (const [step, value] of Object.entries(shifts)) expect(value, step).toBe(0);
  });
}

for (const [width, height] of [[1440, 1000], [390, 844]]) {
  test(`no layout shift in the plugin dataset setup at ${width}x${height}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height });
    await page.addInitScript(RECORD_SHIFTS);
    const response = await answerPlugins(page, 650);
    response.emptyDatasets = true;
    await page.goto("/gallery.html?embed=shell-plugins-publisher");
    await page.getByRole("link", { name: /NJ electricity/ }).click();
    const connected = page.getByRole("article", { name: "NJ electricity" });
    const held = connected.locator(".plugins-status-strip").getByRole("link").first();
    await expect(connected.locator(".plugins-status-strip")).toContainText("Boardwalk is holding a feed for");
    const approval = await measureShift(page);
    const heldTitle = await held.innerText();
    await held.click();
    await expect(connected.getByRole("listitem").filter({ hasText: heldTitle }).filter({ hasText: "Pause" })).toBeFocused();
    await connected.getByRole("link", { name: "All plugins" }).click();
    await page.getByRole("link", { name: /Tide gauges/ }).click();

    const detail = page.getByRole("article", { name: "Tide gauges" });
    const setup = detail.getByRole("listitem").filter({ hasText: "Residential electricity rates" });
    await expect(setup.getByRole("link", { name: /^Open datasets for / }))
      .toHaveAttribute("href", "/plugins?plugin=tide-gauges&panel=datasets&connectionKey=rates");
    await expect(setup.getByRole("combobox", { name: "Boardwalk dataset" })).toHaveText("No approved datasets");
    const connection = await measureShift(page);
    await setup.screenshot({ path: testInfo.outputPath(`plugin-dataset-setup-${width}.png`) });
    console.log(`LAYOUT_SHIFT ${width} ${JSON.stringify({ approval, connection })}`);
    expect({ approval, connection }).toEqual({ approval: 0, connection: 0 });
  });

  test(`no layout shift when a publisher chooses a page for a plugin figure at ${width}x${height}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
    await page.addInitScript(RECORD_SHIFTS);
    await answerPlugins(page, 650);
    let releasePublicStatus!: () => void;
    const publicStatus = new Promise<void>(resolve => { releasePublicStatus = resolve; });
    await page.route(/^https:\/\/njpbs\.org\/_(publication|content-status)\.json\?cms-status=/, async route => {
      await publicStatus;
      await route.fulfill({ status: 503, json: {} });
    });
    await page.goto("/gallery.html?embed=shell-plugins-publisher");
    await page.getByRole("link", { name: /NJ electricity/ }).click();
    const detail = page.getByRole("article", { name: "NJ electricity" });
    const placement = detail.getByRole("link", { name: /^Place on a page for / });
    await expect(placement).toBeVisible();
    const offer = await measureShift(page);

    // The page picker uses the same header height as Plugins, even during navigation. The offset is
    // measured from the document top, so scrolling to the link does not change it.
    const main = page.getByRole("main");
    const mainTop = await main.evaluate(node => node.getBoundingClientRect().top + window.scrollY);
    await placement.click();
    const hint = page.getByRole("region", { name: "Place a data figure" });
    await expect(hint).toBeInViewport();
    await expect(hint).toBeFocused();
    await expect(page.getByRole("link", { name: "Edit page draft: New Jersey by the Numbers" }))
      .toHaveAttribute("href", "/content/pages/data-hub/edit?figure=nj-electricity");
    await expect(page.getByRole("link", { name: "Edit page draft: Home" })).toHaveCount(0);
    const navigation = await measureShift(page);
    const unavailable = shownText(page, "Public-site status is unavailable", { exact: true });
    await expect(unavailable).toHaveCount(0);
    releasePublicStatus();
    await expect(unavailable).toBeVisible();
    const pages = await measureShift(page);
    await page.screenshot({ path: testInfo.outputPath(`plugin-figure-page-choice-${width}.png`) });
    const pickerMainTop = await main.evaluate(node => node.getBoundingClientRect().top + window.scrollY);
    console.log(`LAYOUT_SHIFT ${width} ${JSON.stringify({ offer, navigation, pages, mainTop, pickerMainTop })}`);
    expectSamePlace(pickerMainTop, mainTop);
    expect({ offer, navigation, pages }).toEqual({ offer: 0, navigation: 0, pages: 0 });
  });

  test(`no layout shift when a publisher asks an admin at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
    await page.addInitScript(RECORD_SHIFTS);
    await answerPlugins(page, 1200);
    const shifts: Record<string, number> = {};
    await page.goto("/gallery.html?embed=shell-plugins-publisher");
    await expect(page.getByRole("link", { name: /NJ electricity/ }).locator("img")).toBeVisible({ timeout: 20_000 });
    await wait(600);
    shifts.load = await takeShift(page);

    await page.getByRole("button", { name: "Ask an admin for a plugin" }).click();
    const ask = page.getByRole("dialog", { name: "Ask an admin for a plugin" });
    await expect(ask).toBeVisible();
    await wait(400);
    shifts.askDialog = await takeShift(page);
    await ask.getByLabel("What do you need?").fill("A plugin for the shore tide gauges.");
    await takeShift(page);
    await ask.getByRole("button", { name: "Send request" }).click();
    await expect(page.getByRole("dialog", { name: "Request sent" })).toBeVisible({ timeout: 10_000 });
    await wait(400);
    shifts.askSent = await takeShift(page);
    await page.getByRole("button", { name: "Done" }).click();
    await wait(400);
    shifts.askClosed = await takeShift(page);

    await page.getByRole("link", { name: /Data Hub/ }).click();
    const detail = page.getByRole("article", { name: "Data Hub" });
    await expect(detail.getByRole("button", { name: "Ask an admin" })).toBeVisible();
    await wait(1500);
    shifts.openPlugin = await takeShift(page);

    console.log(`LAYOUT_SHIFT publisher ${width} ${JSON.stringify(shifts)}`);
    for (const [step, value] of Object.entries(shifts)) expect(value, step).toBe(0);
  });
}

for (const [width, height] of [[1280, 900], [390, 844]]) {
  test(`datasets open, close and are chosen over a plugin at ${width}x${height}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
    await page.addInitScript(RECORD_SHIFTS);
    await answerPlugins(page, 400);
    const datasets = [["nj-electricity", "New Jersey electricity"], ["nj-outages", "New Jersey outages"]].map(([id, title]) => ({ id, title,
      ownerUid: "x", ownerName: "Sample owner", version: 3, archived: false, state: "approved", workingRelease: release("Public domain"), workingReleaseId: "r1",
      approvedReleaseId: "r1", updatedAt: "2026-12-01T00:00:00Z", updatedBy: "x", canEdit: true, canApprove: true }));
    await page.route("**/cmsDatasets", async (route) => {
      const { action, id } = route.request().postDataJSON() as { action: string; id?: string };
      await wait(400);
      return route.fulfill({ json: { success: true, ...(action === "get"
        ? { dataset: datasets.find((item) => item.id === id), useCount: 0, uses: [] } : { datasets, nextCursor: null }) } });
    });
    await page.goto("/gallery.html?embed=shell-plugins-publisher");
    const shifts: Record<string, number> = {};
    const picture = (name: string) => page.screenshot({ path: testInfo.outputPath(`plugin-dataset-${name}-${width}.png`) });

    // The connected dataset opens over its plugin, and closing gives focus and place back.
    await page.getByRole("link", { name: /NJ electricity/ }).click();
    const plugin = page.getByRole("article", { name: "NJ electricity" });
    const connected = plugin.getByRole("link", { name: "New Jersey electricity" }).last();
    await connected.scrollIntoViewIfNeeded();
    const place = await connected.boundingBox();
    await measureShift(page);
    await connected.click();
    const editor = page.getByRole("dialog", { name: "Edit dataset" });
    await expect(editor.getByLabel("Dataset title")).toHaveValue("New Jersey electricity");
    await expect(editor.getByRole("button", { name: "Choose this dataset" })).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await picture("open");
    await editor.getByRole("button", { name: "Close", exact: true }).click();
    await expect(editor).toHaveCount(0);
    await expect(connected).toBeFocused();
    expectSamePlace(await connected.boundingBox(), place);
    await measureShift(page);
    await wait(1200);
    shifts.closed = await measureShift(page);

    // An unconnected dataset is chosen in the list and is ready to connect.
    await plugin.getByRole("link", { name: "All plugins" }).click();
    await page.getByRole("link", { name: /Tide gauges/ }).click();
    const setup = page.getByRole("article", { name: "Tide gauges" }).getByRole("listitem").filter({ hasText: "Residential electricity rates" });
    await setup.getByRole("link", { name: /^Open datasets for / }).click();
    const list = page.getByRole("dialog", { name: "Datasets" });
    const outages = list.getByRole("listitem").filter({ hasText: "New Jersey outages" });
    await expect(outages).toBeVisible();
    // New dataset keeps its own width, and a name on one line shares a center line with its status.
    const create = (await list.getByRole("button", { name: "New dataset" }).boundingBox())!;
    expect(create.width).toBeLessThan(200);
    expectSamePlace(create.x, (await outages.boundingBox())!.x);
    if (width > 600) {
      const center = async (part: string) => { const box = (await outages.locator(part).boundingBox())!; return box.y + box.height / 2; };
      expect(Math.abs((await center("strong")) - (await center(".status-badge")))).toBeLessThanOrEqual(1);
    }
    await picture("list");
    await measureShift(page);
    await outages.getByRole("button", { name: "Choose" }).click();
    await expect(list).toHaveCount(0);
    await expect(setup.getByRole("combobox", { name: "Boardwalk dataset" })).toHaveValue("nj-outages");
    await expect(setup.getByRole("button", { name: "Connect" })).toBeEnabled();
    await wait(1200);
    shifts.chosen = await measureShift(page);
    await picture("chosen");
    console.log(`LAYOUT_SHIFT plugin datasets ${width} ${JSON.stringify(shifts)}`);
    expect(shifts).toEqual({ closed: 0, chosen: 0 });
  });
}
