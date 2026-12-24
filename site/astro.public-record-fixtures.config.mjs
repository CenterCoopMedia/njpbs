import { assetsInlineLimit } from "./scripts/script-files.mjs";
import { defineConfig } from "astro/config";
import productionConfig from "./astro.config.mjs";
export default defineConfig({
  site: "https://njpbs.org",
  srcDir: "./tests/fixtures/published-records/static",
  cacheDir: "./.public-page-static-fixtures/record-cache",
  outDir: "./.public-page-static-fixtures/records",
  output: "static",
  image: productionConfig.image,
  build: { format: "directory" },
  vite: { build: { assetsInlineLimit } },
  integrations: [
    {
      name: "public-record-parity-routes",
      hooks: {
        "astro:config:setup": ({ injectRoute }) => {
          injectRoute({
            pattern: "/programs/_key-art.json",
            entrypoint: "./src/pages/_program-key-art.json.ts",
            prerender: true,
          });
          for (const family of ["programs", "events", "shows"]) {
            injectRoute({
              pattern: `/${family}/`,
              entrypoint: `./src/pages/${family}/[...index].astro`,
              prerender: true,
            });
            injectRoute({
              pattern: `/${family}/[...slug]`,
              entrypoint: `./src/pages/${family}/[...slug].astro`,
              prerender: true,
            });
          }
        },
      },
    },
  ],
});
