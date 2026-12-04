import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, mergeConfig, type ConfigEnv, type Plugin, type PluginOption, type UserConfig } from "vite";
import adminConfig from "./vite.config";

// A production build of the design gallery for the layout-shift check (tests/layout-shift).
// The dev server serves the gallery as hundreds of separate modules, so a throttled load
// there measures Vite's module waterfall rather than Boardwalk. This build bundles it the way
// the admin ships. It writes to dist-gallery/ and never into the deployed dist/. The asset
// size budget belongs to the deployed admin, not to this fixture page, so it is left out.
// Like the dev server, it uses the demo Firebase project on loopback emulators, and it needs
// none of the private resource corpora.
process.env.VITE_USE_EMULATORS = "true";
process.env.BOARDWALK_PRIVATE_RESOURCES ??= "optional";

// Seeded editor previews use absolute public image URLs. Serve the committed files from
// the gallery preview so the browser transfers them under the same network throttle.
const galleryPublicImages: Plugin = {
  name: "boardwalk-gallery-public-images",
  generateBundle() {
    for (const folder of ["spotlight", "starthere"]) {
      const directory = new URL(`../site/public/brand/${folder}/`, import.meta.url);
      for (const file of readdirSync(directory, { withFileTypes: true })) {
        if (!file.isFile()) continue;
        this.emitFile({
          type: "asset",
          fileName: `brand/${folder}/${file.name}`,
          source: readFileSync(new URL(file.name, directory)),
        });
      }
    }
  },
};

export default defineConfig(async (env: ConfigEnv) => {
  const base = (typeof adminConfig === "function" ? await adminConfig(env) : adminConfig) as UserConfig;
  const plugins = (base.plugins ?? []).flat(Infinity as 1).filter(
    (plugin) => !(plugin && typeof plugin === "object" && "name" in plugin && plugin.name === "admin-asset-limits"),
  ) as PluginOption[];
  return mergeConfig(
    { ...base, plugins },
    {
      plugins: [galleryPublicImages],
      build: {
        outDir: "dist-gallery",
        emptyOutDir: true,
        rolldownOptions: { input: fileURLToPath(new URL("./gallery.html", import.meta.url)) },
      },
    },
  );
});
