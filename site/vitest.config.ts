import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    env: {
      ASTRO_TELEMETRY_DISABLED: "1",
      CLOUDFLARE_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
      CLOUDFLARE_PUBLIC_WORKER_TAG: "d".repeat(32),
      CLOUDFLARE_PUBLIC_ZONE_ID: "b".repeat(32),
    },
    testTimeout: 20_000,
    css: { include: [/design-tokens\.css/] },
    environment: "happy-dom",
    // A clicked link would load its address.
    environmentOptions: {
      happyDOM: { settings: { navigation: { disableMainFrameNavigation: true, disableChildPageNavigation: true } } },
    },
    include: ["tests/**/*.test.ts", "../packages/browser-search/*.test.ts"],
    setupFiles: ["../tests/setup/stay-local.js", "tests/setup-byte-equality.ts"],
  },
});
