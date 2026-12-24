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

export const normalizeLookup = (text: string): string => text.trim().toLocaleLowerCase("en-US");

/** The row whose whole label is the text. A label that two rows share selects neither. */
export function exactRow<Row extends { label: string }>(rows: Row[], query: string): Row | undefined {
  const matches = rows.filter(({ label }) => normalizeLookup(label) === query);
  return matches.length === 1 ? matches[0] : undefined;
}

/** The field, button and suggestions of one lookup, or null when its search is not in the page. */
export function lookupSearch(root: ParentNode) {
  const form = root.querySelector<HTMLFormElement>(".lookup-search");
  const input = form?.querySelector<HTMLInputElement>("input");
  const submit = form?.querySelector<HTMLButtonElement>('button[type="submit"]');
  const list = form?.querySelector<HTMLDataListElement>("datalist");
  if (!form || !input || !submit || !list) return null;
  return {
    form,
    input,
    connect<Row extends { label: string }>(rows: Row[], find: (row: Row | undefined, query: string) => void): void {
      list.replaceChildren(
        ...rows.map(({ label }) => {
          const option = document.createElement("option");
          option.value = label;
          return option;
        }),
      );
      const search = (event: Event) => {
        event.preventDefault();
        const query = normalizeLookup(input.value);
        find(exactRow(rows, query), query);
      };
      // The staff preview sandbox blocks native form submission. The button also
      // handles implicit keyboard activation while leaving the sandbox in place.
      submit.addEventListener("click", search);
      form.addEventListener("submit", search);
    },
  };
}
