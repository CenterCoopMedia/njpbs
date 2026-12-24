/**
 * The page as the search reads it. The build removes the space between two elements, and the design
 * keeps them apart: "<span>Arts</span><time>May 1</time>" would become the word "ArtsMay".
 */
export const separateElements = (html: string): string => html.replace(/(<\/[a-z][^<>]*>)(?=<[a-z])/gi, "$1 ");
