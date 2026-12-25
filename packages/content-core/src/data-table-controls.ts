interface SortableNumber {
  value: number;
  unit: string;
}

function sortableNumber(text: string): SortableNumber | null {
  const match = /^([+-]?)([$£€]?)(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(%)?$/.exec(text);
  if (!match) return null;
  const [, sign, currency, integer, fraction = "", percent] = match;
  if (currency && percent) return null;
  const value = Number(`${sign}${integer.replaceAll(",", "")}${fraction}`);
  return Number.isFinite(value) ? { value, unit: currency || percent || "" } : null;
}

/** The full table is present before enhancement. Search and sort never change saved data. */
export function installDataTableControls(root: ParentNode): () => void {
  const cleanup: (() => void)[] = [];
  for (const table of root.querySelectorAll<HTMLElement>(".cms-data-table")) {
    const body = table.querySelector("tbody");
    const input = table.querySelector<HTMLInputElement>('input[type="search"]');
    const status = table.querySelector<HTMLElement>('[role="status"]');
    if (!body || !input || !status) continue;
    const rows = Array.from(body.rows);
    const buttons = Array.from(table.querySelectorAll<HTMLButtonElement>("[data-table-sort]"));
    const filter = () => {
      const query = input.value.trim().toLocaleLowerCase();
      for (const row of rows)
        row.hidden = !Array.from(row.cells).some((cell) => cell.textContent?.toLocaleLowerCase().includes(query));
      status.textContent = `${rows.filter((row) => !row.hidden).length} of ${rows.length} rows`;
    };
    const sort = (event: Event) => {
      const button = (event.target as Element).closest<HTMLButtonElement>("[data-table-sort]");
      if (!button) return;
      const column = buttons.indexOf(button);
      if (column < 0) return;
      const heading = button.closest("th")!;
      const ascending = heading.getAttribute("aria-sort") !== "ascending";
      for (const other of buttons) other.closest("th")?.removeAttribute("aria-sort");
      heading.setAttribute("aria-sort", ascending ? "ascending" : "descending");
      const cells = rows.map((row) => {
        const text = row.cells[column].textContent?.trim() ?? "";
        return { row, text, number: sortableNumber(text) };
      });
      const numbers = cells.flatMap(({ number }) => number ?? []);
      const units = new Set(numbers.map(({ unit }) => unit));
      const notes = new Set(cells.filter(({ text, number }) => text && !number).map(({ text }) => text));
      // Notes such as N/A or <10 repeat, and the words of a text column differ. So a column is numeric
      // when it has one unit and more numbers than different notes, also when most of its cells are notes.
      // A cell such as 5+ or 10-19 has a place among the numbers, so its column stays text.
      const isNote = (text: string) => /^(?:\D+|<\s?[\d,]+)$/.test(text);
      const numeric = units.size === 1 && numbers.length > notes.size && [...notes].every(isNote);
      // In both directions, the notes of a numeric column follow its numbers, and empty cells come last.
      const group = ({ text, number }: (typeof cells)[number]) => (!text ? 2 : numeric && !number ? 1 : 0);
      cells.sort((a, b) => {
        const result =
          numeric && a.number && b.number
            ? a.number.value - b.number.value
            : a.text.localeCompare(b.text, undefined, { numeric: true, sensitivity: "base" });
        return group(a) - group(b) || (ascending ? result : -result);
      });
      body.append(...cells.map(({ row }) => row));
      filter();
    };
    input.parentElement!.hidden = false;
    status.hidden = false;
    for (const button of buttons) {
      button.hidden = false;
      const label = button.previousElementSibling as HTMLElement | null;
      if (label) label.hidden = true;
    }
    input.addEventListener("input", filter);
    table.addEventListener("click", sort);
    filter();
    cleanup.push(() => {
      input.removeEventListener("input", filter);
      table.removeEventListener("click", sort);
    });
  }
  return () => cleanup.forEach((dispose) => dispose());
}
