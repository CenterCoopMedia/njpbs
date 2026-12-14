import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, mergeConfig, type ConfigEnv, type UserConfig } from "vite";
import galleryConfig from "./vite.gallery.config";

// Production build of every fixture page the visual suite opens. Served by `vite preview`,
// each page loads as a few bundles instead of the dev server's per-module waterfall.
const pages = readdirSync(fileURLToPath(new URL(".", import.meta.url))).filter((name) => name.endsWith(".html") && name !== "index.html");

export default defineConfig(async (env: ConfigEnv) => {
  const base = (typeof galleryConfig === "function" ? await galleryConfig(env) : galleryConfig) as UserConfig;
  const config = mergeConfig(base, { build: { outDir: "dist-visual" } });
  config.build!.rolldownOptions = {
    ...config.build!.rolldownOptions,
    input: Object.fromEntries(pages.map((name) => [name.replace(/\.html$/, ""), fileURLToPath(new URL(`./${name}`, import.meta.url))])),
  };
  return config;
});
