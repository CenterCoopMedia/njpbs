import { fileURLToPath } from "node:url";
import { cloudflareTest } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

export default defineConfig({
  root: fileURLToPath(new URL("../", import.meta.url)),
  plugins: [
    cloudflareTest({
      miniflare: { compatibilityDate: "2026-07-09" },
    }),
  ],
  test: {
    include: [
      "tests/public-worker.test.ts",
      "tests/ended-sections.test.ts",
      "tests/public-archive-author.test.ts",
      "tests/public-archive-lists.test.ts",
      "tests/public-archive-podcast.test.ts",
      "tests/public-archive-search.test.ts",
      "tests/public-archive-topic.test.ts",
      "tests/public-copy-addresses.test.ts",
    ],
  },
});
