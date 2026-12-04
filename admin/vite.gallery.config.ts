import { fileURLToPath } from "node:url";
import { defineConfig, mergeConfig, type ConfigEnv, type PluginOption, type UserConfig } from "vite";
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

export default defineConfig(async (env: ConfigEnv) => {
  const base = (typeof adminConfig === "function" ? await adminConfig(env) : adminConfig) as UserConfig;
  const plugins = (base.plugins ?? []).flat(Infinity as 1).filter(
    (plugin) => !(plugin && typeof plugin === "object" && "name" in plugin && plugin.name === "admin-asset-limits"),
  ) as PluginOption[];
  return mergeConfig(
    { ...base, plugins },
    {
      build: {
        outDir: "dist-gallery",
        emptyOutDir: true,
        rolldownOptions: { input: fileURLToPath(new URL("./gallery.html", import.meta.url)) },
      },
    },
  );
});
