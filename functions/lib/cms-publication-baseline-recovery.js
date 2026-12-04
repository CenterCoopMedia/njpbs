"use strict";

const { CmsPublicationBaselineError } = require("./cms-publication-baseline");
const {
  isCommitSha,
  isPublicDeploymentIdentifier,
} = require("./public-deployment");

function refuse(message) {
  throw new CmsPublicationBaselineError(message);
}

function assertRecoveryInput({ queueId, commitSha, expected }) {
  if (
    !/^[A-Za-z0-9]{20}$/.test(queueId ?? "") ||
    !isCommitSha(commitSha) ||
    !expected ||
    Object.keys(expected).length !== 4 ||
    !Number.isSafeInteger(expected.activeGeneration) ||
    expected.activeGeneration < 1 ||
    !Number.isSafeInteger(expected.lastReservedGeneration) ||
    expected.lastReservedGeneration <= expected.activeGeneration ||
    !Number.isSafeInteger(expected.lastReservedGeneration + 1) ||
    !isPublicDeploymentIdentifier(expected.activeDeploymentId) ||
    !isCommitSha(expected.activeCommitSha)
  ) {
    refuse("The baseline recovery identity is invalid");
  }
}

module.exports = { assertRecoveryInput };
