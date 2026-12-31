"use strict";

const { slowBackgroundRetryDue } = require("./background-output-attempt");

function aggregateOutputDue(task, change, settleAt = null) {
  if (task.contextOnly !== true || task.runtime?.owner !== "cloudflare") return change;
  const next = { ...task, ...change };
  return {
    ...change,
    aggregateDueAt:
      ["pending", "failed", "building"].includes(next.status) && Number.isFinite(next.nextAttemptAt)
        ? next.nextAttemptAt
        : (settleAt ?? (slowBackgroundRetryDue(next, Infinity) ? next.slowRetryAt : null)),
  };
}

function aggregateOutputQueuePath(operationId) {
  if (!/^[A-Za-z0-9]{20}$/.test(operationId ?? "")) throw new Error("Invalid aggregate output operation");
  return `cmsPublishQueue/${operationId}`;
}

module.exports = { aggregateOutputDue, aggregateOutputQueuePath };
