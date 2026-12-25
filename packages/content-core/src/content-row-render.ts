import { escapeHtml, type PageBlock } from "./content-model";
import { hideAfterAttributesHtml, hideAfterScriptHtml } from "./section-hide";
import { groupContentRows, isRowData } from "./content-layout";

interface RenderedContent {
  html: string;
  id?: string;
  generatedHeadingLevel?: number;
}

export interface RenderedContentGroup extends RenderedContent {
  block: PageBlock;
  /** Present when Astro must render a record card component inside this row. */
  columns?: RenderedContentGroup[][];
}

export function contentBlockHtml({ block, html, id }: RenderedContentGroup): string {
  const anchor = id === undefined ? "" : ` id="${escapeHtml(id)}"`;
  return `<div class="cms-block cms-block--${block.type}"${anchor} data-block-id="${escapeHtml(block.id)}" data-block-type="${block.type}"${hideAfterAttributesHtml(block)}>${html}${hideAfterScriptHtml(block)}</div>`;
}

/** Splits two columns that hold one photo and one text at each level, so that each photo stays with its own text on a phone. */
function photoTextPairs(columns: PageBlock[][]): PageBlock[][][] {
  const [left, right] = columns;
  const paired =
    columns.length === 2 &&
    left.length > 0 &&
    left.length === right.length &&
    left.every((block, level) => {
      const types = [block.type, right[level].type];
      return types.includes("image") && types.includes("prose");
    });
  return paired ? left.map((item, level) => [[item], [right[level]]]) : [columns];
}

/** Render a validated composition, or its adapter-owned added-content subset. */
export function renderContentGroups(
  blocks: readonly PageBlock[],
  renderLeaf: (block: PageBlock, index: number) => RenderedContent,
): RenderedContentGroup[] {
  // A service adapter removes named regions before rendering the remainder.
  // Reindex that subset for grouping, without changing the source document.
  const ordered = blocks.some((block) => block.type === "row" || block.layout !== undefined)
    ? blocks.map((block, order) => ({ ...block, order }))
    : blocks;
  const indices = new Map(blocks.map((block, index) => [block.id, index]));
  return groupContentRows(ordered).map(({ row, columns }) => {
    if (!row) {
      const block = columns[0][0];
      return { block, ...renderLeaf(block, indices.get(block.id)!) };
    }
    if (!isRowData(row.data)) throw new Error("Invalid row widths");
    const widths = row.data.columns.map((width) => `minmax(0, ${width}fr)`).join(" ");
    // Section links collect headings as each leaf renders, so render in page order.
    const levels = photoTextPairs(columns).map((level) =>
      level.map((column) => column.map((block) => ({ block, ...renderLeaf(block, indices.get(block.id)!) }))),
    );
    const html = levels
      .map((level) => {
        const cells = level.map(
          (column) => `<div class="cms-row__column">${column.map(contentBlockHtml).join("")}</div>`,
        );
        return `<div class="cms-row" style="--cms-columns: ${widths}">${cells.join("")}</div>`;
      })
      .join("");
    return {
      block: row,
      html,
      ...(levels[0].some((column) => column.some((item) => item.block.type === "record_card"))
        ? { columns: levels[0] }
        : {}),
    };
  });
}
