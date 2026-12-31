// Google allows 60 function creates, updates and deletes a minute in each project and region: "Per project mutation
// requests" of cloudfunctions.googleapis.com, as the live quota of both projects states. This many writes start at
// once, and then one each GAP_MS: at most 57 in any minute. Even spacing holds when some requests reach Google late.
const AT_ONCE = 10;
const GAP_MS = 1_250;

/** Returns turn(), which resolves when the next write may start. */
export function writePace({
  now = () => performance.now(),
  wait = (ms) => new Promise((go) => setTimeout(go, ms)),
} = {}) {
  let last = -Infinity;
  return async () => {
    const time = now();
    last = Math.max(last, time - AT_ONCE * GAP_MS) + GAP_MS;
    if (last > time) await wait(last - time);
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
