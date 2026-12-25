// The text that a person typed into a form and did not save, as plain lines to read or copy.
//
// The forms that use it hold very different drafts: one string, a set of fields, a list of rules or a Page
// with rich text. So it walks the values and keeps each text that the saved version does not have. A choice
// such as a type or a color is not text that a person typed, and a copy of it helps nobody.

const CHOICE =
  /^(id|key|type|kind|variant|layout|align|alignment|style|size|tone|color|position|target|rel|src|spots|sites|contentTypes|mimeType|rightsBasis)$|(Ids?|At|Size|Color|[sS]tatus)$/;

/** Only a word or a list of words can be a choice. Under the same name, an object can hold typed text. */
function isChoice(key: string, value: unknown): boolean {
  const words = Array.isArray(value) ? value : [value];
  return CHOICE.test(key) && words.every((word) => typeof word === "string");
}

type Fields = Record<string, unknown>;

/** A paragraph or heading of a rich text document keeps its words on one line, with the address of each link. */
function inlineText(node: Fields): string | null {
  const content = node.content;
  if (typeof node.type !== "string" || !Array.isArray(content) || content.length === 0) return null;
  const parts = content as Fields[];
  if (!parts.every((part) => part && (typeof part.text === "string" || part.type === "hardBreak"))) return null;
  return parts
    .map((part) => {
      if (part.type === "hardBreak") return "\n";
      const link = (Array.isArray(part.marks) ? (part.marks as Fields[]) : []).find((mark) => mark.type === "link");
      const href = (link?.attrs as Fields | undefined)?.href;
      return typeof href === "string" ? `${String(part.text)} (${href})` : String(part.text);
    })
    .join("");
}

function collect(value: unknown, into: string[]): string[] {
  if (typeof value === "string") {
    if (value.trim()) into.push(value.trim());
  } else if (Array.isArray(value)) {
    value.forEach((item) => collect(item, into));
  } else if (value && typeof value === "object") {
    const line = inlineText(value as Fields);
    if (line !== null) return collect(line, into);
    for (const [key, item] of Object.entries(value)) if (!isChoice(key, item)) collect(item, into);
  }
  return into;
}

function isFields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value) && inlineText(value as Fields) === null;
}

/** Fields are compared by name. The items of a list can move, so a list is compared as a whole. */
function changed(draft: unknown, saved: unknown): string[] {
  if (isFields(draft) && isFields(saved)) {
    return Object.entries(draft).flatMap(([key, value]) => (isChoice(key, value) ? [] : changed(value, saved[key])));
  }
  const known = new Set(collect(saved, []));
  return collect(draft, []).filter((text) => !known.has(text));
}

export function typedText(draft: unknown, saved: unknown): string {
  return [...new Set(changed(draft, saved))].join("\n");
}
