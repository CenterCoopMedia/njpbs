"use strict";

// One log line for each slow public read, and for a small sample of the others (#1771). The Cloud
// Run request log has the total time but no route, so it cannot say what a slow read waited for.
// A line holds the public path and times. It never holds a query, a header or an address.

const { AsyncLocalStorage } = require("node:async_hooks");
const { performance } = require("node:perf_hooks");

const SLOW_MS = 1_000;
const SAMPLE_EVERY = 50;
const instanceStartedAt = Date.now();
const reads = new AsyncLocalStorage();
let active = 0;
let count = 0;

/** Adds the time of `work` to a named stage of the current read. Stages can overlap. */
async function timeStage(name, work) {
  const read = reads.getStore();
  if (!read) return work();
  const started = performance.now();
  try {
    return await work();
  } finally {
    read.stages[name] = Math.round((read.stages[name] ?? 0) + performance.now() - started);
  }
}

/** How the reply was found: stored, joined (another read built it) or rebuilt. */
function noteReadSource(source) {
  const read = reads.getStore();
  if (read) read.source = source;
}

const text = (value, length) => (typeof value === "string" ? value.split("?")[0].slice(0, length) : null);

/** `busyMs` and `cpuMs` belong to the whole instance during this read. A read with little busy time
 * waited for the database, storage or another service. */
async function timePublicRead(body, log, work) {
  const read = { source: "direct", stages: {} };
  const othersAtStart = active++;
  const sampled = ++count % SAMPLE_EVERY === 0;
  const started = performance.now();
  const loop = performance.eventLoopUtilization();
  const cpu = process.cpuUsage();
  try {
    return await reads.run(read, work);
  } finally {
    active -= 1;
    const totalMs = Math.round(performance.now() - started);
    if (totalMs >= SLOW_MS || sampled) {
      const used = process.cpuUsage(cpu);
      log.info?.("cmsGetPublicPage timing", {
        slow: totalMs >= SLOW_MS,
        mode: text(body?.mode, 64),
        path: text(body?.path, 200),
        // The Worker held a stored answer and started this read to renew it. A reader of a Post
        // address that the stored catalog does not list can still join the read and wait.
        background: body?.background === true,
        ...read,
        totalMs,
        busyMs: Math.round(performance.eventLoopUtilization(loop).active),
        cpuMs: Math.round((used.user + used.system) / 1000),
        othersAtStart,
        othersAtEnd: active,
        instanceAgeSeconds: Math.round((Date.now() - instanceStartedAt) / 1000),
        memoryMb: Math.round(process.memoryUsage.rss() / 1024 / 1024),
      });
    }
  }
}

module.exports = { SLOW_MS, SAMPLE_EVERY, timePublicRead, timeStage, noteReadSource };
