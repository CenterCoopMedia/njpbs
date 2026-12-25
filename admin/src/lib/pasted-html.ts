// Clipboard HTML from word processors writes a blank line as a block of its own: Google Docs
// puts a bare <br> between paragraphs, Apple Pages and Gmail write <p><br></p> or <div><br></div>,
// and Word writes <p class=MsoNormal><o:p>&nbsp;</o:p></p>. The editor parses each of those into
// an empty paragraph or a paragraph that holds only a line break, which staff then delete by hand
// (#5146). This pass removes them before ProseMirror parses the paste, for every source:
//
// - a <br> with no text before it and none after it inside its line run (the run ends at a block
//   element or at the edge of a block) is spacing, not a line break, and goes;
// - a paragraph, heading, list or generic block whose text is only whitespace then goes too.
//
// A <br> with text on either side is a Shift+Enter line break and stays, so a selection copied from
// the start of a line keeps its leading break. Inline styles are left
// alone: the schema's parse rules read bold and italic from them (Docs writes font-weight:700 on
// a span) and drop everything else. Word writes each list item as a paragraph with a typed marker;
// those become real lists, with letters and Roman numbers too. A link that works only inside the source document (a comment or footnote
// anchor, a file on that computer) keeps its text and loses the link. HTML the editor itself copied (data-pm-slice) is already in
// the schema's shape, so it passes through untouched.

const BLOCK_TAGS = new Set([
  "ADDRESS",
  "ARTICLE",
  "ASIDE",
  "BLOCKQUOTE",
  "BODY",
  "DD",
  "DETAILS",
  "DIV",
  "DL",
  "DT",
  "FIGCAPTION",
  "FIGURE",
  "FOOTER",
  "FORM",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "HEADER",
  "HR",
  "LI",
  "MAIN",
  "NAV",
  "OL",
  "P",
  "PRE",
  "SECTION",
  "TABLE",
  "TBODY",
  "TD",
  "TFOOT",
  "TH",
  "THEAD",
  "TR",
  "UL",
]);
const BLOCK_SELECTOR = Array.from(BLOCK_TAGS, (tag) => tag.toLowerCase()).join(", ");
const REMOVABLE_WHEN_EMPTY = "p, h1, h2, h3, h4, h5, h6, div, li, ul, ol, blockquote";

// An inline element that wraps blocks, such as the Docs <b id="docs-internal-guid-…"> around the
// whole paste, bounds a line run the way a block does.
function isBlock(node: Node): boolean {
  if (node.nodeType !== Node.ELEMENT_NODE) return false;
  const element = node as Element;
  return BLOCK_TAGS.has(element.tagName) || element.querySelector(BLOCK_SELECTOR) !== null;
}

// Element textContent leaves comments out; a sibling comment (Word's <!--StartFragment-->) is
// not text either.
function hasText(node: Node): boolean {
  return node.nodeType !== Node.COMMENT_NODE && /\S/.test(node.textContent ?? "");
}

// Whether any text sits beside `node` in its line run, looking one way.
function textBeside(node: Node, direction: "previousSibling" | "nextSibling"): boolean {
  for (let current: Node | null = node; current && !isBlock(current); current = current.parentNode) {
    for (let sibling = current[direction]; sibling; sibling = sibling[direction]) {
      if (isBlock(sibling)) return false;
      if (hasText(sibling)) return true;
    }
  }
  return false;
}

// "mso-list:l0 level2 lfo1" names the list ("l0 lfo1") and the level of an item.
const WORD_LIST_ITEM = /mso-list:\s*(l\d+)\s+level(\d+)\s+(lfo\d+)/i;
// The numbers a web list can show: "1.", "(2)" or "1.1." and letters or Roman numbers such as "b)" or "iv.".
const DECIMAL_MARKER = /^\(?(?:\d+\.)*(\d+)[.)]?$/;
const LETTER_MARKER = /^\(?([a-z]+|[A-Z]+)[.)]?$/;
const ROMAN = /^m{0,3}(?:cm|cd|d?c{0,3})(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3})$/;
const ROMAN_VALUES: Record<string, number> = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 };
const SYMBOL_FONT = /font-family:[^;]*(?:symbol|wingdings|webdings|courier)/i;

type ListStyle = "1" | "a" | "i";
/** The number that a marker stands for in each style that can write it. */
type MarkerNumbers = Partial<Record<ListStyle, number>>;

function markerNumbers(text: string): MarkerNumbers {
  const decimal = DECIMAL_MARKER.exec(text);
  if (decimal) return { "1": Number(decimal[1]) };
  const letters = LETTER_MARKER.exec(text)?.[1].toLowerCase();
  if (!letters) return {};
  const numbers: MarkerNumbers = {};
  // After "z", Word counts "aa", "bb", "cc" and a web list counts "aa", "ab", "ac", so those markers stay in the text.
  if (letters.length === 1) numbers.a = letters.charCodeAt(0) - 96;
  if (ROMAN.test(letters)) {
    const values = Array.from(letters, (letter) => ROMAN_VALUES[letter]);
    numbers.i = values.reduce((sum, value, index) => sum + (value < (values[index + 1] ?? 0) ? -value : value), 0);
  }
  return numbers;
}

interface WordListItem {
  paragraph: Element;
  marker: Element;
  /** The marker as text. A bullet in a symbol font is "•", because its letter means nothing in another font. */
  text: string;
  bullet: boolean;
  numbers: MarkerNumbers;
  level: number;
  name: string;
}

function wordListItem(paragraph: Element): WordListItem | null {
  const style = WORD_LIST_ITEM.exec(paragraph.getAttribute("style") ?? "");
  const marker = Array.from(paragraph.querySelectorAll("span[style]")).find((span) =>
    /mso-list:\s*ignore/i.test(span.getAttribute("style") ?? ""),
  );
  if (!style || !marker) return null;
  const text = (marker.textContent ?? "").trim();
  const symbol = SYMBOL_FONT.test(marker.parentElement?.getAttribute("style") ?? "") && text.length <= 1;
  // A picture bullet has no text.
  const bullet = symbol || !/[\p{L}\p{N}]/u.test(text);
  return {
    paragraph,
    marker,
    text: bullet ? "•" : text,
    bullet,
    numbers: bullet ? {} : markerNumbers(text),
    level: Number(style[2]),
    name: `${style[1]} ${style[3]}`,
  };
}

/** "i." can be a letter or a Roman number: the next item of the list decides, or else the lower number. */
function listStyle(item: WordListItem, next: WordListItem | undefined): ListStyle | null {
  const styles = Object.keys(item.numbers) as ListStyle[];
  const follows = styles.find((style) => next?.numbers[style] === item.numbers[style]! + 1);
  return follows ?? styles.sort((a, b) => item.numbers[a]! - item.numbers[b]!)[0] ?? null;
}

/** Writes the marker of each Word list item inside `root` as plain text, "Step 1: Mix". */
export function typeWordMarkers(root: Element): void {
  for (const paragraph of Array.from(root.querySelectorAll("[style*='mso-list' i]"))) {
    const item = wordListItem(paragraph);
    if (item) item.marker.textContent = `${item.text} `;
  }
}

function convertWordLists(body: HTMLElement): void {
  // The lists open at the last item, outermost first. An item joins the list of its own level only when
  // it follows directly and both have the same Word list name. A sub-list can have a name of its own.
  let open: { level: number; name: string; list: Element }[] = [];
  const items = Array.from(body.querySelectorAll("p[style*='mso-list' i]")).flatMap(
    (paragraph) => wordListItem(paragraph) ?? [],
  );
  const styles = new Map<string, ListStyle | null>();
  for (const [index, item] of items.entries()) {
    const { paragraph, level, name } = item;
    const sameList = (other: WordListItem) => other.level === level && other.name === name;
    const key = `${name} ${level}`;
    if (!item.bullet && !styles.has(key)) styles.set(key, listStyle(item, items.slice(index + 1).find(sameList)));
    const style = item.bullet ? null : (styles.get(key) ?? null);
    if (paragraph.previousElementSibling !== open[0]?.list) open = [];
    // A web list cannot show "Step 1:" or "Section 2.", so such a marker stays in the text. "1.2." does
    // too, unless the list above it shows the first number.
    const partOnly = /\d\.\d/.test(item.text) && !open.some((entry) => entry.level < level);
    const number = style && !partOnly ? item.numbers[style] : undefined;
    if (!item.bullet && number === undefined) continue;
    item.marker.remove();
    const tag = number === undefined ? "UL" : "OL";
    open = open.filter(
      (entry) => entry.level < level || (entry.level === level && entry.name === name && entry.list.tagName === tag),
    );
    if (open.at(-1)?.level !== level) {
      const list = body.ownerDocument.createElement(tag);
      if (number !== undefined && number !== 1) list.setAttribute("start", String(number));
      if (style && style !== "1") list.setAttribute("type", /[A-Z]/.test(item.text) ? style.toUpperCase() : style);
      const parent = open.at(-1)?.list.lastElementChild;
      if (parent) parent.append(list);
      else paragraph.before(list);
      open.push({ level, name, list });
    }
    const listItem = body.ownerDocument.createElement("li");
    open[open.length - 1].list.append(listItem);
    listItem.append(paragraph);
  }
  typeWordMarkers(body);
}

/** With `hasLists` false the field has no lists, so Word numbers and bullets stay as typed text. */
export function cleanPastedHtml(html: string, hasLists = true): string {
  const document = new DOMParser().parseFromString(html, "text/html");
  const body = document.body;
  if (body.querySelector("[data-pm-slice]")) return html;
  for (const lineBreak of Array.from(body.querySelectorAll("br"))) {
    if (lineBreak.closest("pre")) continue;
    if (!textBeside(lineBreak, "previousSibling") && !textBeside(lineBreak, "nextSibling")) lineBreak.remove();
  }
  // Reverse document order empties a list item before its list is checked.
  for (const block of Array.from(body.querySelectorAll(REMOVABLE_WHEN_EMPTY)).reverse()) {
    if (!hasText(block) && !block.querySelector("hr, pre, table")) block.remove();
  }
  if (hasLists) convertWordLists(body);
  for (const link of Array.from(body.querySelectorAll("a[href^='#'], a[href^='file:' i]"))) {
    link.replaceWith(...Array.from(link.childNodes));
  }
  // Pages and Word write bold and italic as class rules in a head <style>. ProseMirror applies
  // pasted style sheets before it parses, so they travel with the body.
  const styles = Array.from(document.head.querySelectorAll("style"), (style) => style.outerHTML).join("");
  return styles + body.innerHTML;
}
