import { parseFragment, type DefaultTreeAdapterTypes } from "parse5";
import { visibleLayoutBlocks } from "../../../packages/content-core/src/content-layout";
import { richTextIsEmpty, type PageBlock, type RichTextNode } from "../../../packages/content-core/src/content-model";
import { isKidsPath } from "./analytics-page-policy";

/** The public layout supplies its full child-directed metadata decision. */
export function readerTextSizeEnabled(pathname: string, childDirected = false): boolean {
  return pathname.split("/").filter(Boolean).length > 0 && !childDirected && !isKidsPath(pathname);
}

const readingNodes = new Set(["paragraph", "bulletList", "orderedList", "blockquote"]);

function hasReadingText(node: RichTextNode): boolean {
  const content = node.content ?? [];
  return (readingNodes.has(node.type) && !richTextIsEmpty({ type: "doc", content })) || content.some(hasReadingText);
}

/** Reserve the picker before the browser receives the Post's prose markup. */
export function postHasReadingCopy(blocks: readonly PageBlock[]): boolean {
  return visibleLayoutBlocks(blocks).some((block) => block.type === "prose" && hasReadingText(block.data.content));
}

const readingTags = new Set(["p", "ul", "ol", "blockquote"]);
const linkOnlyClasses = new Set(["public-page__section-links", "public-page__summary"]);

function containsText(node: DefaultTreeAdapterTypes.ChildNode): boolean {
  if ("value" in node) return node.value.trim().length > 0;
  return "childNodes" in node && node.childNodes.some(containsText);
}

function containsReadingElement(node: DefaultTreeAdapterTypes.ChildNode): boolean {
  if (!("tagName" in node)) return false;
  const classes = node.attrs.find((attr) => attr.name === "class")?.value.split(/\s+/) ?? [];
  return (
    (readingTags.has(node.tagName) && !classes.some((name) => linkOnlyClasses.has(name)) && containsText(node)) ||
    node.childNodes.some(containsReadingElement)
  );
}

/** Match the public service-page text controls against HTML the renderer already has. */
export function renderedServiceHasReadingCopy(html: string | undefined): boolean {
  return Boolean(html && parseFragment(html).childNodes.some(containsReadingElement));
}
