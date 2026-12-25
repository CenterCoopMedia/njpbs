"use strict";

const { visibleLayoutBlocks } = require("./content-layout");

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// When readers stop seeing each block: its own hide time or its row's (#2305).
// The stored form is always `toISOString` output, so text order is time order.
function hideTimes(blocks) {
  const own = new Map(blocks.map((block) => [block.id, block.hideAfter]));
  return new Map(blocks.map((block) => [block.id, block.hideAfter ?? own.get(block.layout?.rowId)]));
}

function shownLonger(before, after) {
  return before !== undefined && (after === undefined || after > before);
}

// Only a principal who can publish may add or change custom HTML. Removing a
// block, hiding it, or moving it without exposing hidden HTML needs no extra grant.
// A later or removed hide time shows the HTML again, so it needs the grant.
function changesCustomHtml(storedBlocks, nextBlocks) {
  const beforeBlocks = (Array.isArray(storedBlocks) ? storedBlocks : []).filter(isPlainObject);
  const visibleBefore = new Set(visibleLayoutBlocks(beforeBlocks).map((block) => block.id));
  const visibleAfter = new Set(visibleLayoutBlocks(nextBlocks).map((block) => block.id));
  const timesBefore = hideTimes(beforeBlocks);
  const timesAfter = hideTimes(nextBlocks);
  const stored = new Map(
    beforeBlocks
      .filter((block) => block.type === "html" && isPlainObject(block.data))
      .map((block) => [block.id, block]),
  );
  return nextBlocks.some((block) => {
    if (block.type !== "html") return false;
    const before = stored.get(block.id);
    return (
      !before ||
      before.data.html !== block.data.html ||
      before.data.title !== block.data.title ||
      (before.visible === false && block.visible === true) ||
      (visibleAfter.has(block.id) &&
        (!visibleBefore.has(block.id) || shownLonger(timesBefore.get(block.id), timesAfter.get(block.id))))
    );
  });
}

module.exports = { changesCustomHtml };
