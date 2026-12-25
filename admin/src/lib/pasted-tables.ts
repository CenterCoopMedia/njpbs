// Rich text has no table, so a table in a paste (Word, Google Docs, Excel or a web page) becomes a
// data table block between the text before it and the text after it. The paste runs once with a mark
// in the place of each table, so ProseMirror puts the text where it belongs, and the resulting
// document is cut at the marks.
import type { Node as DocumentNode, ResolvedPos } from "@tiptap/pm/model";
import { DATA_TABLE_FIELD_LIMITS, parseDataTableDraft } from "../../../packages/content-core/src/data-table";
import {
  richTextRendersEmpty,
  type RichTextDoc,
  type RichTextNode,
} from "../../../packages/content-core/src/content-model";
import { serializeDataTable } from "./data-table-grid";
import { typeWordMarkers } from "./pasted-html";

export interface PastedTable {
  title: string;
  csv: string;
}
export type PastedPart = PastedTable | RichTextDoc;

const mark = (index: number) => `${index}`;

function cellText(cell: Element): string {
  const copy = cell.cloneNode(true) as Element;
  const texts = copy.ownerDocument.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) texts.currentNode.nodeValue = texts.currentNode.nodeValue!.replace(/\s+/g, " ");
  for (const lineBreak of Array.from(copy.querySelectorAll("br"))) lineBreak.replaceWith("\n");
  for (const block of Array.from(copy.querySelectorAll("p, div, li, h1, h2, h3, h4, h5, h6"))) {
    block.prepend("\n");
    block.append("\n");
  }
  return (copy.textContent ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n");
}

/** The table as text, with the text of a merged cell in its first row and column. */
function readTable(table: HTMLTableElement): PastedTable | null {
  // A table inside a table, or marked so, only arranges a page or a mail.
  if (table.getAttribute("role") === "presentation" || table.querySelector("table")) return null;
  if (table.parentElement?.closest("table")) return null;
  typeWordMarkers(table);
  const grid: string[][] = Array.from(table.rows, () => []);
  for (const [rowIndex, row] of Array.from(table.rows).entries()) {
    let column = 0;
    for (const cell of Array.from(row.cells)) {
      while (grid[rowIndex][column] !== undefined) column += 1;
      const lastRow = Math.min(grid.length, rowIndex + (cell.rowSpan || grid.length));
      for (let below = rowIndex; below < lastRow; below += 1)
        for (let beside = column; beside < column + cell.colSpan; beside += 1) grid[below][beside] = "";
      grid[rowIndex][column] = cellText(cell);
    }
  }
  const filled = (row: string[]) => row.some(Boolean);
  // A first row that is one cell over all columns names a table that has no caption.
  const over = table.rows[0]?.cells;
  const caption = table.caption ? cellText(table.caption) : "";
  const named = over?.length === 1 && over[0].colSpan > 1 && grid.slice(1).filter(filled).length > 1;
  const title = caption || (named ? grid.shift()![0] : "");
  // Empty data rows go. An empty header row stays for staff to fill in, so the first data row does not become the header.
  const rows = grid.filter((row, index) => index === 0 || filled(row));
  const columns = Array.from({ length: Math.max(0, ...rows.map((row) => row.length)) }, (_, index) => index).filter(
    (column) => rows.some((row) => row[column]),
  );
  const [headers, ...body] = rows.map((row) => columns.map((column) => row[column] ?? ""));
  if (columns.length < 2 || !body.length) return null;
  const csv = serializeDataTable({ headers, rows: body });
  if (csv.length > DATA_TABLE_FIELD_LIMITS.csv || title.length > DATA_TABLE_FIELD_LIMITS.title) return null;
  try {
    parseDataTableDraft(csv);
  } catch {
    // The table has more rows or columns than the grid takes.
    return null;
  }
  return { title, csv };
}

/** The HTML with a mark in the place of each table, or null when it has no table for a data table block. */
export function markPastedTables(html: string): { html: string; tables: PastedTable[] } | null {
  if (!/<table/i.test(html)) return null;
  const document = new DOMParser().parseFromString(html, "text/html");
  const tables: PastedTable[] = [];
  for (const element of Array.from(document.querySelectorAll("table"))) {
    const table = readTable(element);
    if (!table) continue;
    const place = document.createElement("p");
    place.textContent = mark(tables.length);
    element.replaceWith(place);
    tables.push(table);
  }
  return tables.length ? { html: document.documentElement.outerHTML, tables } : null;
}

// The mark can stand inside a list or a quote. The cut leaves no empty item or paragraph behind.
function cutBefore($mark: ResolvedPos): number {
  if ($mark.parentOffset > 0) return $mark.pos;
  let depth = $mark.depth;
  while (depth > 1 && $mark.index(depth - 1) === 0) depth -= 1;
  return $mark.before(depth);
}
function cutAfter($mark: ResolvedPos): number {
  if ($mark.parentOffset < $mark.parent.content.size) return $mark.pos;
  let depth = $mark.depth;
  while (depth > 1 && $mark.indexAfter(depth - 1) === $mark.node(depth - 1).childCount) depth -= 1;
  return $mark.after(depth);
}

/** The document after the paste as text and tables in reading order. */
export function splitAtTables(document: DocumentNode, tables: readonly PastedTable[]): PastedPart[] | null {
  const parts: PastedPart[] = [];
  const pushText = (from: number, to?: number) => {
    const text = document.cut(from, to);
    if (!text.childCount) return;
    const json = text.toJSON() as RichTextDoc;
    if (richTextRendersEmpty(json)) return;
    parts.push(json);
    // A numbered list that goes on after a table keeps its numbers.
    const $from = document.resolve(from);
    let node: RichTextNode = json;
    for (let depth = 1; depth <= $from.depth; depth += 1) {
      node = node.content![0];
      if (node.type === "orderedList")
        node.attrs = { ...node.attrs, start: Number(node.attrs?.start ?? 1) + $from.index(depth) };
    }
  };
  let from = 0;
  for (const [index, table] of tables.entries()) {
    let start = -1;
    document.descendants((node, position) => {
      const offset = node.isText ? node.text!.indexOf(mark(index)) : -1;
      if (offset >= 0) start = position + offset;
      return start < 0;
    });
    if (start < 0) return null;
    pushText(from, cutBefore(document.resolve(start)));
    parts.push(table);
    from = cutAfter(document.resolve(start + mark(index).length));
  }
  pushText(from);
  return parts;
}
