import { defineConfig } from "astro/config";
import production from "./astro.config.mjs";

// Build the public route modules with deterministic CMS records for the browser audit.
export default defineConfig({
  ...production,
  srcDir: "./tests/fixtures/public-cls",
  cacheDir: "./.astro/public-cls-cache",
  outDir: "./.astro/public-cls-dist",
  integrations: [
    ...production.integrations,
    {
      name: "public-cls-routes",
      hooks: {
        "astro:config:setup": ({ injectRoute }) => {
          for (const [pattern, file] of [
            ["/", "index"],
            ["/[...slug]", "[...slug]"],
            ["/posts/[...slug]", "posts/[...slug]"],
            ["/njspotlight/[...slug]", "njspotlight/[...slug]"],
            ["/programs/[...slug]", "programs/[...slug]"],
            ["/data-hub/[...hub]", "data-hub/[...hub]"],
            ["/watch/programs/[...slug]", "watch/programs/[...slug]"],
          ]) {
            injectRoute({ pattern, entrypoint: `./src/pages/${file}.astro`, prerender: true });
          }
        },
      },
    },
  ],
});
