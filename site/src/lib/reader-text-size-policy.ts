import { visibleLayoutBlocks } from "../../../packages/content-core/src/content-layout";
import { richTextIsEmpty, type PageBlock, type RichTextNode } from "../../../packages/content-core/src/content-model";
import { isKidsPath } from "./analytics-page-policy";

/** The public layout supplies its full child-directed metadata decision. */
export function readerTextSizeEnabled(pathname: string, childDirected = false): boolean {
  return pathname.split("/").filter(Boolean).length > 0 &&
    !childDirected && !isKidsPath(pathname);
}

const readingNodes = new Set(["paragraph", "bulletList", "orderedList", "blockquote"]);

function hasReadingText(node: RichTextNode): boolean {
  const content = node.content ?? [];
  return (readingNodes.has(node.type) && !richTextIsEmpty({ type: "doc", content })) || content.some(hasReadingText);
}

/** Reserve the picker before the browser receives the Post's prose markup. */
export function postHasReadingCopy(blocks: readonly PageBlock[]): boolean {
  return visibleLayoutBlocks(blocks).some(block => block.type === "prose" && hasReadingText(block.data.content));
}
