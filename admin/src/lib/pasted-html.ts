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
// those become real lists. A link that works only inside the source document (a comment or footnote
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
// "1.", "(2)", "1.1.", "b)" or "iv." number a list. Every other marker is a bullet, such as "·", "§" or "o".
const ORDERED_MARKER = /^\(?(?:(?:\d+\.)*(\d+)[.)]?|[a-z]{1,8}[.)])$/i;

function wordListMarker(paragraph: Element): Element | undefined {
  return Array.from(paragraph.querySelectorAll("span[style]")).find((span) =>
    /mso-list:\s*ignore/i.test(span.getAttribute("style") ?? ""),
  );
}

function convertWordLists(body: HTMLElement): void {
  // The lists open at the last item, outermost first. An item joins the list of its own level only when
  // it follows directly and both have the same Word list name. A sub-list can have a name of its own.
  let open: { level: number; name: string; list: Element }[] = [];
  for (const paragraph of Array.from(body.querySelectorAll("p[style*='mso-list' i]"))) {
    const listItem = WORD_LIST_ITEM.exec(paragraph.getAttribute("style") ?? "");
    const marker = wordListMarker(paragraph);
    if (!listItem || !marker) continue;
    const level = Number(listItem[2]);
    const name = `${listItem[1]} ${listItem[3]}`;
    const markerText = (marker.textContent ?? "").trim();
    marker.remove();
    if (paragraph.previousElementSibling !== open[0]?.list) open = [];
    const ordered = ORDERED_MARKER.exec(markerText);
    const tag = ordered ? "OL" : "UL";
    open = open.filter(
      (entry) => entry.level < level || (entry.level === level && entry.name === name && entry.list.tagName === tag),
    );
    if (open.at(-1)?.level !== level) {
      const list = body.ownerDocument.createElement(tag);
      if (ordered?.[1] && Number(ordered[1]) !== 1) list.setAttribute("start", ordered[1]);
      const parent = open.at(-1)?.list.lastElementChild;
      if (parent) parent.append(list);
      else paragraph.before(list);
      open.push({ level, name, list });
    }
    const item = body.ownerDocument.createElement("li");
    open[open.length - 1].list.append(item);
    item.append(paragraph);
  }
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
