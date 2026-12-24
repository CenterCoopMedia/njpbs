"use strict";

const { visibleLayoutBlocks } = require("./content-layout");
const { figureSelections } = require("./scroll-story");

/** Version 1 shows measures. Version 2 also shows a table with a search. */
function supportsDataFigures(capability, snapshot) {
  const needed = snapshot?.datasetFigures?.releases?.some?.((release) => release?.kind === "table") ? 2 : 1;
  return [1, 2].includes(capability?.dataFigureVersion) && capability.dataFigureVersion >= needed;
}

function containsVisibleDataFigure(snapshot) {
  if (!Array.isArray(snapshot?.blocks)) return false;
  try {
    return visibleLayoutBlocks(snapshot.blocks).some((block) => figureSelections(block).length > 0);
  } catch {
    return false;
  }
}

function candidateSupportsOwnedDataFigures(state, snapshot, contract) {
  return state?.visible !== true || !state.datasetFiguresDigest || supportsDataFigures(contract, snapshot);
}

module.exports = { supportsDataFigures, containsVisibleDataFigure, candidateSupportsOwnedDataFigures };
