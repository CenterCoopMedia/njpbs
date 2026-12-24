import { expect, test } from "./fixtures";
import { freezeGallery } from "./capture";

// Keys are in Account settings (#1490): closed on a visit, open and focused from a video's link.
for (const width of [390, 1440]) {
  test(`transcription keys open from a link and fit at ${width}px`, async ({ page }) => {
    let reads = 0;
    await freezeGallery(page, "transcription-keys");
    await page.route(/cmsListTranscriptionCredentials$/i, (route) => {
      reads += 1;
      const scope = (route.request().postDataJSON() as { scope: string }).scope;
      return route.fulfill({ json: { success: true, credentials: scope === "personal" ? [{
        id: "gallery-key", scope, provider: "elevenlabs", revision: 1, configured: true, verification: "unverified", updatedAt: "2026-10-05T14:00:00.000Z",
      }] : [] } });
    });
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/gallery.html?embed=transcription-keys&presentation=icons");
    const heading = page.getByRole("heading", { name: "Transcription keys", exact: true });
    await expect(heading).toBeVisible();
    await page.screenshot({ path: test.info().outputPath(`closed-${width}.png`) });
    expect(reads).toBe(0);
    await page.goto("/gallery.html?embed=transcription-keys&presentation=icons&from=video#transcription-keys");
    const personal = page.getByRole("form", { name: "Your private key", exact: true });
    await expect(personal.getByText("Configured · unverified")).toBeVisible();
    await expect(page.locator("#transcription-keys > summary")).toBeFocused();
    await expect(personal.getByLabel("ElevenLabs API key")).toHaveAttribute("type", "password");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await page.screenshot({ path: test.info().outputPath(`open-${width}.png`) });
  });
}
