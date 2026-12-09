export const READER_THEME_KEY = "njpbs-theme";
/** @type {readonly ["dark", "light"]} */
export const READER_THEMES = ["dark", "light"];
/** @typedef {(typeof READER_THEMES)[number]} ReaderTheme */

/** @param {unknown} value @returns {ReaderTheme | null} */
function theme(value) {
  return READER_THEMES.find((name) => name === value) ?? null;
}

/** A local color preference. The head bootstrap sets the first theme before
 * paint: a saved choice, else the system setting, else dark. This module wires
 * the header toggle and follows later changes. Storage denial keeps the toggle
 * working for the visit.
 * @param {Document} doc
 * @param {Window} win
 * @returns {() => void}
 */
export function installReaderTheme(doc, win) {
  const toggle = /** @type {HTMLButtonElement | null} */ (doc.querySelector("[data-reader-theme-toggle]"));
  if (!toggle) return () => {};
  const media = win.matchMedia?.("(prefers-color-scheme: light)");
  // A choice the browser could not save. It outranks the saved value, which
  // would otherwise undo it on the next pageshow or system change.
  /** @type {ReaderTheme | null} */
  let chosen = null;

  const saved = () => {
    try {
      return theme(win.localStorage.getItem(READER_THEME_KEY));
    } catch {
      return null;
    }
  };
  /** @param {ReaderTheme} next */
  const apply = (next) => {
    doc.documentElement.dataset.theme = next;
    toggle.setAttribute("aria-pressed", String(next === "dark"));
  };
  const restore = () => apply(chosen ?? saved() ?? (media?.matches ? "light" : "dark"));
  restore();

  const click = () => {
    const next = doc.documentElement.dataset.theme === "light" ? "dark" : "light";
    apply(next);
    try {
      win.localStorage.setItem(READER_THEME_KEY, next);
      chosen = null;
    } catch {
      // The choice still works for this visit.
      chosen = next;
    }
  };
  /** @param {StorageEvent} event */
  const storage = (event) => {
    if (event.key === READER_THEME_KEY || event.key === null) restore();
  };
  toggle.addEventListener("click", click);
  // Without a saved or in-visit choice, follow the system setting as it changes.
  media?.addEventListener?.("change", restore);
  win.addEventListener("storage", storage);
  win.addEventListener("pageshow", restore);
  // The toggle renders disabled, so a click is never lost before this runs.
  toggle.disabled = false;
  return () => {
    toggle.disabled = true;
    toggle.removeEventListener("click", click);
    media?.removeEventListener?.("change", restore);
    win.removeEventListener("storage", storage);
    win.removeEventListener("pageshow", restore);
  };
}

// Loaded directly as a module URL by the toggle; keep this file plain JavaScript.
if (typeof document !== "undefined") installReaderTheme(document, window);
