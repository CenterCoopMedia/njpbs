// Google allows 60 function creates, updates and deletes a minute in each project and region: "Per project mutation
// requests" of cloudfunctions.googleapis.com, as the live quota of both projects states.
export const WRITES_PER_MINUTE = 55;
const MINUTE = 60_000;

/**
 * Returns turn(), which resolves when the next write may start: at once, or a minute after the write that is
 * WRITES_PER_MINUTE places before it.
 */
export function writePace({
  now = () => performance.now(),
  wait = (ms) => new Promise((go) => setTimeout(go, ms)),
} = {}) {
  const starts = [];
  return async () => {
    const time = now();
    const start = Math.max(time, (starts.at(-WRITES_PER_MINUTE) ?? -Infinity) + MINUTE);
    starts.push(start);
    if (start > time) await wait(start - time);
  };
}

/** Makes each function write of the Firebase CLI in this process, repeats included, wait for its turn. */
export function paceFunctionWrites(require, turn = writePace(), say = console.log) {
  try {
    const api = require("firebase-tools/lib/gcp/cloudfunctionsv2.js");
    const writes = ["createFunction", "updateFunction", "deleteFunction"].map((name) => [name, api[name]]);
    const missing = writes.filter(([, write]) => typeof write !== "function").map(([name]) => name);
    if (missing.length) throw new Error(`no ${missing.join(", ")}`);
    for (const [name, write] of writes)
      api[name] = async (...args) => {
        await turn();
        return write(...args);
      };
  } catch (error) {
    say(`Function writes run without a pace, because firebase-tools changed: ${error.message.split("\n")[0]}`);
  }
}
