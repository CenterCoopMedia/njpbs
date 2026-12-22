"use strict";

// WordPress stores the characters an editor typed and changes quotes, dashes and ellipses
// when it shows a page. This is that step (`wptexturize`, English settings), so an imported
// story reads as its WordPress page does. It works on HTML source: tags, comments and code
// stay as they are, and `&quot;` stays a straight quote.

const RAW_ELEMENTS = new Set(["pre", "code", "kbd", "style", "script", "tt"]);
const SPACE = "[\\r\\n\\t \\u00a0]|&nbsp;";
const AFTER = `(?=$|[.,:;!?)}\\-\\]]|&gt;|${SPACE})`;
const COCKNEY = ["tain't", "twere", "twas", "tis", "twill", "til", "bout", "nuff", "round", "cause", "em"];
// Placeholders, so a finished quote is not matched again. Archive text has no private-use characters.
const APOSTROPHE = "\ue000";
const OPEN_SINGLE = "\ue001";
const OPEN_DOUBLE = "\ue002";
const CANDIDATE = "\ue003";

const APOSTROPHES = [
  // '99' and '99" are a year at the end of a quotation.
  [new RegExp(`'(\\d\\d)'${AFTER}`, "g"), `${APOSTROPHE}$1’`],
  [new RegExp(`'(\\d\\d)"${AFTER}`, "g"), `${APOSTROPHE}$1”`],
  // '99, '99s and '99's, but not '9, '99% or '999.
  [/'(?=\d\d(?:$|(?![%\d]|[.,]\d)))/g, APOSTROPHE],
  [new RegExp(`(?<=^|${SPACE})'(\\d[.,\\d]*)'`, "g"), `${OPEN_SINGLE}$1’`],
  [new RegExp(`(?<=^|[([{"\\-]|&lt;|${SPACE})'`, "g"), OPEN_SINGLE],
  [new RegExp(`(?<!${SPACE})'(?!$|[.,:;!?"'(){}[\\]\\-]|&[lg]t;|${SPACE})`, "g"), APOSTROPHE],
];
const QUOTES = [
  [new RegExp(`(?<=^|${SPACE})"(\\d[.,\\d]*)"`, "g"), `${OPEN_DOUBLE}$1”`],
  [new RegExp(`(?<=^|[([{\\-]|&lt;|${SPACE})"(?!${SPACE})`, "g"), OPEN_DOUBLE],
];
const DASHES = [
  [/---/g, "—"],
  [new RegExp(`(?<=^|${SPACE})--(?=$|${SPACE})`, "g"), "—"],
  [/(?<!xn)--/g, "–"],
  [new RegExp(`(?<=^|${SPACE})-(?=$|${SPACE})`, "g"), "–"],
];
const replaceAll = (text, rules) => rules.reduce((value, [pattern, to]) => value.replace(pattern, to), text);

/** Choose a closing quote or a foot, minute or inch mark for each quote that is left. */
function closeQuotes(text, quote, prime, open, close) {
  const closing = new RegExp(`${quote}${AFTER}`, "g");
  const measured = new RegExp(`(?<=\\d)${quote}`, "g");
  return text
    .split(open)
    .map((part, index) => {
      if (!part.includes(quote)) return part;
      if (index && !part.includes(close)) {
        const count = part.match(closing)?.length ?? 0;
        part = part.replace(closing, CANDIDATE);
        if (count > 1) {
          const certain = part.replace(new RegExp(`(?<!\\d)${CANDIDATE}`, "g"), close);
          if (certain === part) {
            const sentenceEnd = part.lastIndexOf(`${CANDIDATE}.`);
            const at = sentenceEnd < 0 ? part.lastIndexOf(CANDIDATE) : sentenceEnd;
            part = part.slice(0, at) + close + part.slice(at + 1);
          } else part = certain;
          part = part.replace(new RegExp(`(?<=\\d)${CANDIDATE}`, "g"), prime);
        }
        part = part.replaceAll(CANDIDATE, close).replace(measured, prime);
      } else part = part.replace(measured, prime).replace(closing, close);
      return quote === '"' ? part.replaceAll('"', close) : part;
    })
    .join(open);
}

function plain(text) {
  let value = text.replaceAll("...", "…").replaceAll("``", "“").replaceAll("''", "”").replaceAll(" (tm)", " ™");
  for (const word of COCKNEY) value = value.replaceAll(`'${word}`, `’${word.replaceAll("'", "’")}`);
  if (value.includes("'")) {
    value = closeQuotes(replaceAll(value, APOSTROPHES), "'", "′", OPEN_SINGLE, "’")
      .replaceAll(APOSTROPHE, "’")
      .replaceAll(OPEN_SINGLE, "‘");
  }
  if (value.includes('"')) {
    value = closeQuotes(replaceAll(value, QUOTES), '"', "″", OPEN_DOUBLE, "”").replaceAll(OPEN_DOUBLE, "“");
  }
  if (value.includes("-")) value = replaceAll(value, DASHES);
  return value.replace(/\b(0[\d.,]+|[1-9][\d.,]*)x(\d[\d.,]*)\b/g, "$1×$2");
}

/** HTML source with the quotes, dashes and ellipses that WordPress shows for it. */
function wordpressTypography(html) {
  const raw = [];
  return html
    .split(/(<!--[\s\S]*?-->|<\/?[a-z](?:"[^"]*"|'[^']*'|[^"'>])*>|<[^>]*>)/i)
    .map((part, index) => {
      if (index % 2) {
        const [, closing, name] = /^<(\/?)([a-z][a-z\d]*)/i.exec(part) ?? [];
        const tag = name?.toLowerCase();
        if (RAW_ELEMENTS.has(tag)) {
          if (!closing) raw.push(tag);
          else if (raw.at(-1) === tag) raw.pop();
        }
        return part;
      }
      if (raw.length || !part.trim()) return part;
      // WordPress turns an address alone on its line into a player before this step.
      return part
        .split(/(^[\t ]*https?:\/\/\S+[\t ]*$)/m)
        .map((piece, position) => (position % 2 ? piece : plain(piece)))
        .join("");
    })
    .join("");
}

module.exports = { wordpressTypography };
