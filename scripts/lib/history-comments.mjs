// ESLint rule: a new comment that records history fails the code health check. Who decided a change, when, and in
// which issue or review tells nothing about the code. Each later reader pays for it, and git and the pull request
// already hold it. A comment stays when it states a fact that the code cannot show.
//
// The rule counts each match, so more history in an old comment is new too. It matches words: it does not see an
// excuse in other words, or a date without its year.

const HISTORY = new RegExp(
  [
    // An issue or a pull request. Six digits are a color.
    /(?<![\w&/])#\d{2,5}\b|\bgithub\.com\/[\w.-]+\/[\w.-]+\/(?:issues|pull)\/\d+/,
    // A full date from 2025 on. A quoted date is an example, and an older one is a fact about the content.
    /(?<!["'`\w-])20(?:2[5-9]|[3-9]\d)-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])\b/,
    /(?<!["'`])\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2},\s+20(?:2[5-9]|[3-9]\d)\b/,
    /\b(?:[Oo]wner|[Cc]oordinator|[Rr]eviewer)(?:'s)?\s+(?:deci(?:sion|ded)|rul(?:e|ed|ing)|approv(?:al|ed)|asked)\b/,
    /\b(?:[Rr]uling|[Rr]eview\s+(?:finding|rejection|round)|[Aa]ccepted\s+limit(?:ation)?)\b/,
  ]
    .map(({ source }) => source)
    .join("|"),
  "g",
);

const message = (match) =>
  `"${match}" in a comment records history. Put the reason in the pull request. If the comment excuses a shortcut, fix the shortcut or open an issue. Keep only a fact that the code cannot show.`;

/** Comments that follow each other on their own lines are one text, because a date can wrap. */
function commentBlocks(sourceCode) {
  const blocks = [];
  for (const { range } of sourceCode.getAllComments()) {
    const last = blocks.at(-1);
    if (last && !sourceCode.text.slice(last[1], range[0]).trim()) last[1] = range[1];
    else blocks.push([...range]);
  }
  return blocks;
}

export const historyComment = {
  meta: { type: "suggestion", schema: [] },
  create({ sourceCode, report }) {
    const check = ([start, end]) => {
      // The marker at the start of a line becomes spaces, so each position stays the same.
      const text = sourceCode.text
        .slice(start, end)
        .replace(/\n\s*(?:\/\/|\*(?!\/))/g, (marker) => marker.replace(/\S/g, " "));
      for (const { 0: match, index } of text.matchAll(HISTORY))
        report({
          loc: {
            start: sourceCode.getLocFromIndex(start + index),
            end: sourceCode.getLocFromIndex(start + index + match.length),
          },
          message: message(match.replace(/\s+/g, " ")),
        });
    };
    return {
      Program: () => commentBlocks(sourceCode).forEach(check),
      // The Astro parser keeps the comments of a template in the tree.
      AstroHTMLComment: ({ range }) => check(range),
    };
  },
};
