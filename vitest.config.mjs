import { defineConfig } from "vitest/config";

export default defineConfig({
  // The publisher Worker's package is not installed where the Functions tests run (tests/functions/database-reads.test.ts).
  resolve: {
    alias: { "@cloudflare/containers": new URL("./tests/helpers/cloudflare-containers.ts", import.meta.url).pathname },
  },
  test: {
    testTimeout: 20_000,
    setupFiles: ["./tests/setup/stay-local.js", "./tests/setup/cms-edge-fetch.js", "./tests/setup/firestore-index-enforcement.js"],
  },
});
