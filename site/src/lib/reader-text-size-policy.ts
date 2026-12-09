import { isKidsPath } from "./analytics-page-policy";

/** The header picker runs on every public page except children's pages. The
 * public layout supplies its full child-directed metadata decision. */
export function readerTextSizeEnabled(pathname: string, childDirected = false): boolean {
  return !childDirected && !isKidsPath(pathname);
}
