/** The marks that rich text puts inside a word or a sentence. */
const MARK = /^(a|strong|em|code)$/i;

/** The words that a link carries for people who use a screen reader. They are not part of the text. */
const NEW_TAB_NOTICE = /<span[^<>]*>\s*\(opens in new tab\)\s*<\/span>|\s*\(opens in new tab\)/g;

/**
 * The page as the search reads it: without the new tab notice of a link, and with neighbors apart.
 * The build removes the space between two elements, and the design keeps them apart:
 * "<span>Arts</span><time>May 1</time>" would become the word "ArtsMay".
 * Two marks can share one word, "<strong>Re</strong><em>check</em>", so they get no space.
 * Two links in a row are a list of links.
 */
export const searchableHtml = (html: string): string =>
  html
    .replace(NEW_TAB_NOTICE, "")
    .replace(/<\/([a-z][a-z0-9-]*)[^<>]*>(?=<([a-z][a-z0-9-]*))/gi, (tag, closed: string, opened: string) =>
      MARK.test(closed) && MARK.test(opened) && !/^aa$/i.test(closed + opened) ? tag : `${tag} `,
    );
