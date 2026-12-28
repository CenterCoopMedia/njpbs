"use strict";

const { visibleLayoutBlocks } = require("./content-layout");

const richText = (node) => {
  if (node.type === "text") return node.text;
  const children = node.content ?? [];
  // Words in two paragraphs or on two lines stay two words. A mark inside a word does not divide it.
  return children.map(richText).join(children.some(({ type }) => type === "text") ? "" : "\n") || "\n";
};

const INLINE_ELEMENT =
  /^(a|abbr|b|bdi|bdo|big|cite|code|data|del|dfn|em|font|i|ins|kbd|mark|q|rp|rt|ruby|s|samp|small|span|strike|strong|sub|sup|time|tt|u|var|wbr)$/;
/** Entities become letters, and an inline tag inside a word does not divide it. */
const htmlText = (node) => {
  if (node.nodeName === "#text") return node.value;
  if (["script", "style"].includes(node.nodeName)) return "";
  const text = (node.childNodes ?? []).map(htmlText).join("");
  return INLINE_ELEMENT.test(node.nodeName) ? text : `\n${text}\n`;
};

/** The words that a reader finds in a story. Author boxes and lists of other stories are not part of it. */
const BLOCK_TEXT = {
  prose: ({ content }) => richText(content),
  image: ({ caption }) => caption,
  embed: ({ caption }) => caption,
  image_gallery: ({ images }) => images.map(({ caption }) => caption).join("\n"),
  data_table: ({ title, csv }) => `${title}\n${csv}`,
  html: ({ html }) => htmlText(require("parse5").parseFragment(html)),
};
const storyText = (blocks) =>
  visibleLayoutBlocks(blocks)
    .map(({ type, data }) => BLOCK_TEXT[type]?.(data) ?? "")
    .join("\n");

module.exports = { storyText };
