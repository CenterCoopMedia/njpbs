// The scripts that must run before the first paint. Base.astro puts each one into the
// page as a single inline script, and both security policies allow it by hash
// (packages/content-core/src/inline-script-hashes.ts, tests/inline-script-policy.test.ts).
import { CONSOLE_CREDIT_SCRIPT } from "../../scripts/console-credit.mjs";
import { CSP_VIOLATION_SCRIPT } from "../../../packages/content-core/src/csp-violation-script";
import { EARLY_CONSOLE_CAPTURE_SNIPPET } from "./console-capture-early";

// Sets html[data-saver] on a constrained connection, from two independent signals: the
// Chromium-only Network Information API (Save-Data or a 2g bucket, the same rule as
// isConstrainedConnection() in network-preference.ts) and the prefers-reduced-data media
// query. It only downgrades: with no signal the attribute is never set. It must run
// before web fonts and decorative layers are requested.
const DATA_SAVER_SCRIPT = `(function () {
  try {
    var saver = false;
    var c = navigator.connection;
    if (c) {
      var et = c.effectiveType;
      if (c.saveData === true || et === "2g" || et === "slow-2g") saver = true;
    }
    if (
      window.matchMedia &&
      window.matchMedia("(prefers-reduced-data: reduce)").matches
    ) {
      saver = true;
    }
    if (saver) document.documentElement.setAttribute("data-saver", "");
  } catch (e) {
    /* no API → full experience */
  }
})();`;

// Applies the saved footer choice without a flash of animation. With no saved choice it
// follows the system setting. The @media block in Base.astro covers a page without JavaScript.
export const MOTION_SCRIPT = `(function () {
  try {
    var pref = localStorage.getItem("njpbs-motion");
    var reduce =
      pref === "off" ||
      (pref !== "on" &&
        window.matchMedia &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    if (reduce) document.documentElement.setAttribute("data-motion", "off");
  } catch (e) {
    /* no storage -> follow the @media floor only */
  }
})();`;

// Restores the reading size. The attribute also shows the footer text size picker, so it
// appears without moving the footer.
export const TEXT_SIZE_SCRIPT = `(function () {
  var size = "standard";
  try {
    var saved = localStorage.getItem("njpbs-reader-text-size");
    if (saved === "large" || saved === "largest") size = saved;
  } catch (e) {
    /* Storage denial keeps the standard size and usable controls. */
  }
  document.documentElement.setAttribute("data-reader-text-size", size);
})();`;

// Sets the color theme: a saved choice, else the system setting, else dark. The attribute
// also shows the footer toggle.
export const THEME_SCRIPT = `(function () {
  var theme = null;
  try {
    theme = localStorage.getItem("njpbs-theme");
  } catch {
    /* Storage denial still follows the system setting. */
  }
  if (theme !== "light" && theme !== "dark") {
    theme = window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  }
  document.documentElement.setAttribute("data-theme", theme);
})();`;

// PBS Sans has font-display: optional, so a page keeps the fallback font when the files are
// not there at the first paint. A preload on a first visit would take bandwidth from the
// styles and delay that paint. This preloads only the files that an earlier page of this
// browser loaded, which come from its cache. In data saver mode the page uses no web font.
export const FONT_CACHE_SCRIPT = `(function () {
  var key = "njpbs-fonts";
  var seen = [];
  try {
    seen = JSON.parse(localStorage.getItem(key)) || [];
  } catch (e) {
    /* no storage -> the fallback font can show */
  }
  var fonts = ["", "-Light", "-Medium", "-Bold", "-Black"].map(function (face) {
    return "/brand/fonts/PBSSans" + face + ".woff2";
  });
  var saver = document.documentElement.hasAttribute("data-saver");
  fonts.forEach(function (href) {
    if (saver || seen.indexOf(href) < 0) return;
    var link = document.createElement("link");
    link.rel = "preload";
    link.as = "font";
    link.type = "font/woff2";
    link.crossOrigin = "";
    link.href = href;
    document.head.appendChild(link);
  });
  addEventListener("load", function () {
    if (!document.fonts) return;
    document.fonts.ready.then(function () {
      var loaded = fonts.filter(function (href) {
        return seen.indexOf(href) >= 0 || performance.getEntriesByName(new URL(href, location.href).href).length > 0;
      });
      try {
        if (loaded.length) localStorage.setItem(key, JSON.stringify(loaded));
      } catch (e) {
        /* no storage -> the next page starts without a preload */
      }
    });
  });
})();`;

/** Runs on every page. The console capture comes first, so it sees every other script. */
export const PAGE_START_SCRIPT = [
  EARLY_CONSOLE_CAPTURE_SNIPPET,
  DATA_SAVER_SCRIPT,
  MOTION_SCRIPT,
  CONSOLE_CREDIT_SCRIPT,
].join("\n");

/** Runs on every page that is not child-directed, and first there, so that the violation
 * listener sees the scripts of the head. The font preload is here because a child-directed
 * page stores the motion choice and nothing else, and it needs the data saver result. */
export const READER_START_SCRIPT = [
  CSP_VIOLATION_SCRIPT,
  TEXT_SIZE_SCRIPT,
  THEME_SCRIPT,
  DATA_SAVER_SCRIPT,
  FONT_CACHE_SCRIPT,
].join("\n");
