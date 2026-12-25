import { escapeHtml } from "./safe-href.ts";

/** The search of a lookup: a field with the browser's own list of suggestions, and a button. */
export function renderLookupSearch(
  prefix: string,
  text: { name: string; label: string; button: string; help: string; placeholder?: string },
  attributes = "",
): string {
  const id = escapeHtml(prefix);
  const placeholder = text.placeholder ? ` placeholder="${escapeHtml(text.placeholder)}"` : "";
  return (
    `<form class="lookup-search"${attributes} role="search" aria-label="${escapeHtml(text.name)}">` +
    `<label for="${id}-search">${escapeHtml(text.label)}</label>` +
    `<div class="lookup-search__row"><input id="${id}-search" type="search" list="${id}-list" autocomplete="off"${placeholder} aria-describedby="${id}-help" />` +
    `<button type="submit">${escapeHtml(text.button)}</button></div><datalist id="${id}-list"></datalist>` +
    `<p id="${id}-help">${escapeHtml(text.help)}</p></form>`
  );
}
