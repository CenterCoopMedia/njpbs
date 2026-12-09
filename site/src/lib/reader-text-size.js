export const READER_TEXT_SIZE_KEY = "njpbs-reader-text-size";
/** @type {readonly ["standard", "large", "largest"]} */
export const READER_TEXT_SIZES = ["standard", "large", "largest"];
/** @typedef {(typeof READER_TEXT_SIZES)[number]} ReaderTextSize */

/** @param {unknown} value @returns {ReaderTextSize} */
function textSize(value) {
  return READER_TEXT_SIZES.find((size) => size === value) ?? "standard";
}

/** A local reading preference; storage denial must never disable the controls.
 * The header renders one picker as a disclosure on every eligible page, so a
 * reader can set the size before opening a story.
 * @param {Document} doc
 * @param {Window} win
 * @returns {() => void}
 */
export function installReaderTextSize(doc, win) {
  const control = /** @type {HTMLDetailsElement | null} */ (doc.querySelector("[data-reader-text-size-picker]"));
  if (!control) return () => {};

  /** @param {unknown} value */
  const apply = (value) => {
    const size = textSize(value);
    doc.documentElement.dataset.readerTextSize = size;
    control.querySelectorAll("input[type=radio]").forEach((node) => {
      const input = /** @type {HTMLInputElement} */ (node);
      input.checked = input.value === size;
    });
  };
  const restore = () => {
    try {
      apply(win.localStorage.getItem(READER_TEXT_SIZE_KEY));
    } catch {
      /* Keep the current in-memory preference when storage is blocked. */
    }
  };
  apply(doc.documentElement.dataset.readerTextSize);
  restore();

  /** @param {Event} event */
  const change = (event) => {
    const input = /** @type {HTMLInputElement} */ (event.target);
    if (input.tagName !== "INPUT" || input.type !== "radio" || !input.checked) return;
    const size = textSize(input.value);
    apply(size);
    try {
      win.localStorage.setItem(READER_TEXT_SIZE_KEY, size);
    } catch {
      /* The choice still works for this visit. */
    }
  };
  /** @param {KeyboardEvent} event */
  const escape = (event) => {
    if (event.key !== "Escape" || !control.open) return;
    // Close only this panel; a second Escape still closes the header menu.
    event.stopPropagation();
    control.open = false;
    control.querySelector("summary")?.focus();
  };
  /** @param {Event} event */
  const outside = (event) => {
    if (control.open && !control.contains(/** @type {Node} */ (event.target))) control.open = false;
  };
  /** @param {StorageEvent} event */
  const storage = (event) => {
    if (event.key === READER_TEXT_SIZE_KEY || event.key === null) restore();
  };
  control.addEventListener("change", change);
  control.addEventListener("keydown", escape);
  doc.addEventListener("click", outside);
  win.addEventListener("storage", storage);
  win.addEventListener("pageshow", restore);
  // The head bootstrap shows the picker before this module loads; its panel
  // opens only from here on, so no choice is made before it can be applied.
  doc.documentElement.dataset.readerTextSizeReady = "";
  return () => {
    delete doc.documentElement.dataset.readerTextSizeReady;
    control.removeEventListener("change", change);
    control.removeEventListener("keydown", escape);
    doc.removeEventListener("click", outside);
    win.removeEventListener("storage", storage);
    win.removeEventListener("pageshow", restore);
  };
}

// Loaded directly as a module URL by the picker; server imports only use the
// constants and route policy. Keep this file plain JavaScript for that URL.
if (typeof document !== "undefined") installReaderTextSize(document, window);
