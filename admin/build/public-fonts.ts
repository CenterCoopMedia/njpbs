import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { HtmlTagDescriptor, Plugin } from "vite";
import fonts from "../../site/scripts/public-fonts.json";

const directory = new URL("../../site/public/brand/fonts/", import.meta.url);
const prepare = fileURLToPath(new URL("../../site/scripts/prepare-public-fonts.mjs", import.meta.url));
const fontPath = "brand/fonts/";
// Guide and Home preview request the Light face when they use it.
const firstPaintFontNames = [
  "PBSSans.woff2",
  "PBSSans-Medium.woff2",
  "PBSSans-Bold.woff2",
  "PBSSans-Black.woff2",
] satisfies (keyof typeof fonts)[];

/** Boardwalk serves the public site's pinned PBS Sans files from its own origin, at /brand/fonts/. */
export function publicFontsPlugin(): Plugin {
  return {
    name: "njpbs-public-fonts",
    // The dev server does not serve the fonts: visual tests keep the fallback face they were recorded with.
    apply: "build",
    // Downloads missing files once and verifies every checksum, so a missing font fails the build.
    buildStart: () => { execFileSync(process.execPath, [prepare], { stdio: "inherit" }); },
    transformIndexHtml(): HtmlTagDescriptor[] {
      // Start the first-paint font requests before the generated module preloads in both
      // Admin and its built gallery so they can finish before the initial React render.
      return firstPaintFontNames.map((name) => ({
        tag: "link",
        attrs: { rel: "preload", href: `/${fontPath}${name}`, as: "font", type: "font/woff2", crossorigin: true },
        injectTo: "head-prepend",
      }));
    },
    generateBundle() {
      for (const name of Object.keys(fonts)) {
        this.emitFile({ type: "asset", fileName: `${fontPath}${name}`, source: readFileSync(new URL(name, directory)) });
      }
    },
  };
}
