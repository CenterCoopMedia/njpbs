import { defineConfig } from "@playwright/test";

// The Boardwalk layout-shift check (tests/layout-shift). It loads every gallery specimen from
// a production build of the gallery (vite.gallery.config.ts) over a throttled, uncached
// connection and compares each specimen's layout shift with tests/layout-shift/baseline.json.
// System Chrome with its sandbox on, as in the boot check.
// The web server builds the gallery before it serves it, so a run never measures an older build.
const port = 5277;
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "./tests/layout-shift",
  // Each test owns a throttled browser context.
  workers: process.env.CI ? 2 : 1,
  fullyParallel: true,
  retries: 0,
  forbidOnly: !!process.env.CI,
  timeout: 60_000,
  outputDir: "./test-results/layout-shift",
  // A hosted runner shutdown skips every later step, so only streamed lines survive (#1454).
  // The progress reporter names each test as it starts.
  reporter: process.env.CI ? [["list"], ["github"], ["./tests/visual-progress-reporter.ts"]] : "list",
  use: {
    baseURL,
    browserName: "chromium",
    channel: "chrome",
    headless: true,
    launchOptions: { chromiumSandbox: true },
    locale: "en-US",
    timezoneId: "America/New_York",
    deviceScaleFactor: 1,
    serviceWorkers: "block",
    navigationTimeout: 25_000,
    actionTimeout: 5_000,
    trace: "off",
    video: "off",
    screenshot: "off",
  },
  webServer: {
    command: `npx vite build --config vite.gallery.config.ts && npx vite preview --config vite.gallery.config.ts --host 127.0.0.1 --port ${port} --strictPort`,
    url: `${baseURL}/gallery.html`,
    reuseExistingServer: false,
    timeout: 30_000,
    gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
  },
});
