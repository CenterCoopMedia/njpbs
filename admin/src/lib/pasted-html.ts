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
// a span) and drop everything else. HTML the editor itself copied (data-pm-slice) is already in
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

export function cleanPastedHtml(html: string): string {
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
  // Pages and Word write bold and italic as class rules in a head <style>. ProseMirror applies
  // pasted style sheets before it parses, so they travel with the body.
  const styles = Array.from(document.head.querySelectorAll("style"), (style) => style.outerHTML).join("");
  return styles + body.innerHTML;
}
