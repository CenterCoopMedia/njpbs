import { hideAfterPlacementError, timedSectionIds } from "../../../packages/content-core/src/section-hide";

const TODAY = /\b(?:today|tonight)\b/i;
const DATE =
  /\b(?:Jan(?:uary|\.)?|Feb(?:ruary|\.)?|Mar(?:ch|\.)?|Apr(?:il|\.)?|May|June?|July?|Aug(?:ust|\.)?|Sept?(?:ember|\.)?|Oct(?:ober|\.)?|Nov(?:ember|\.)?|Dec(?:ember|\.)?)\s+(?:3[01]|[12]\d|[1-9])(?!\d)/i;

interface Section {
  id: string;
  type: string;
  visible?: boolean;
  section?: string;
  layout?: { rowId: string; column: number };
  hideAfter?: string;
  data?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function inlineText(node: unknown): string {
  if (!isRecord(node)) return "";
  if (typeof node.text === "string") return node.text;
  return Array.isArray(node.content) ? node.content.map(inlineText).join("") : " ";
}

/** Each heading, paragraph and plain field of a section. Custom HTML has no paragraphs to read here. */
function texts(value: unknown): string[] {
  if (typeof value === "string") return value.split("\n");
  if (Array.isArray(value)) return value.flatMap(texts);
  if (!isRecord(value)) return [];
  if (value.type === "paragraph" || value.type === "heading") return [inlineText(value)];
  return Object.entries(value).flatMap(([key, item]) => (key === "html" ? [] : texts(item)));
}

/**
 * The reminder after a Page is published (#2305): a visible section says "today" or "tonight" next to a
 * date and has no hide time. It names the first such text and never stops a publish.
 */
export function tonightReminder(collection: "cmsPages" | "cmsPosts", document: Record<string, unknown>): string | null {
  if (collection !== "cmsPages" || !Array.isArray(document.blocks)) return null;
  const blocks = document.blocks.filter(isRecord) as unknown as Section[];
  const timed = timedSectionIds(blocks);
  for (const block of blocks) {
    // Content inside a row takes the row's time and is hidden with the row.
    const owner = block.layout ? blocks.find((row) => row.id === block.layout!.rowId) : block;
    if (!owner || block.visible === false || owner.visible === false) continue;
    if (timed.has(owner.id) || hideAfterPlacementError(owner) !== null) continue;
    for (const text of texts(block.data)) {
      const word = TODAY.exec(text)?.[0];
      const date = DATE.exec(text)?.[0];
      if (word && date) return `This page says "${word}" with the date ${date}. Set a time to hide it?`;
    }
  }
  return null;
}
