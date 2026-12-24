import { lookupSearch, normalizeLookup } from "./lookup-search.ts";
import { shortTableValue } from "./table-lookup-value.ts";

/** The address of a page with one row chosen: /data-hub/property-tax/?town=absecon-city-atlantic */
export const LOOKUP_PARAMETER = "town";

/**
 * Fill the card of each table lookup from its own list. No request, no cookie. `address` keeps the choice in the address
 * of the page, so a reader can share it; the staff preview has no address of its own.
 */
export function installTableLookupControls(root: ParentNode, { address = true } = {}): void {
  const wanted = address ? new URLSearchParams(location.search).get(LOOKUP_PARAMETER) : null;
  const lookups = root.querySelectorAll<HTMLElement>(".table-lookup");
  for (const lookup of lookups) {
    if (lookup.dataset.tableLookupReady) continue;
    const search = lookupSearch(lookup);
    const card = lookup.querySelector<HTMLTableElement>(".table-lookup__card");
    const status = search?.form.querySelector("p");
    if (!search || !card?.caption || !status) continue;
    lookup.dataset.tableLookupReady = "true";
    status.setAttribute("role", "status");
    const rows = Array.from(lookup.querySelectorAll<HTMLTableRowElement>("tr[data-row]"), (row) => {
      const group = row.parentElement?.querySelector<HTMLTableRowElement>(".table-lookup__group");
      const name = row.cells[0].textContent ?? "";
      return { row, group, label: group ? `${name}, ${group.cells[0].textContent}` : name };
    });
    // The first number column of the card is the row, the next is its group when the source has figures for groups.
    const grouped = rows.some(({ group }) => group && group.cells.length > 1);
    const show = ({ row, group, label }: (typeof rows)[number]) => {
      card.caption!.textContent = label;
      card.querySelectorAll<HTMLTableRowElement>("tbody tr").forEach((line, index) => {
        const value = (from: HTMLTableRowElement | null | undefined) =>
          shortTableValue(from?.cells[index + 1]?.textContent ?? "");
        line.cells[1].textContent = value(row);
        if (grouped) line.cells[2].textContent = value(group);
      });
      status.textContent = `Showing ${label}.`;
    };
    const choose = (chosen: (typeof rows)[number]) => {
      show(chosen);
      if (!address) return;
      const url = new URL(location.href);
      url.searchParams.set(LOOKUP_PARAMETER, chosen.row.dataset.row ?? "");
      history.replaceState(history.state, "", url);
    };
    search.connect(rows, (match, query) => {
      if (!query) return;
      // A part of a name is enough when only one row has it.
      const found = match ? [match] : rows.filter(({ label }) => normalizeLookup(label).includes(query));
      if (found.length === 1) {
        search.input.value = found[0].label;
        choose(found[0]);
      } else
        status.textContent = found.length
          ? `${found.length} names have “${query.slice(0, 40)}”. Choose one from the list.`
          : `No name has “${query.slice(0, 40)}”. Check the spelling.`;
    });
    // A choice from the list of suggestions needs no button.
    search.input.addEventListener("input", () => {
      const query = normalizeLookup(search.input.value);
      const match = rows.find(({ label }) => normalizeLookup(label) === query);
      if (match) choose(match);
    });
    if (!wanted) continue;
    const linked = rows.find(({ row }) => row.dataset.row === wanted);
    if (linked) {
      search.input.value = linked.label;
      show(linked);
    } else if (lookups.length === 1) status.textContent = "The address of this page has no match here. Type a name.";
  }
}
