// The one repeat rule of the CMS deploy. A call that ends on a lost connection, a timeout,
// a rate limit, a provider's 5xx or another answer that providerCall retries (408, 425) is sent again until it is
// answered or until the faults have lasted NETWORK_FAULT_LIMIT_MS; each repeat is printed.
// A refused credential, a fault of the source and an expired inner wait end it at once.
import { setTimeout as pause } from "node:timers/promises";
import { WaitExpired, expiredWait, waitDeadline } from "./wait-deadline.mjs";

// Lost connections and provider 5xx answers that last longer than this are an outage, not a blip.
export const NETWORK_FAULT_LIMIT_MS = 15 * 60_000;
const REPEAT_MS = 10_000;

const refused = /unauthori[sz]ed|authentication (?:error|failed|required)|permission[ _]denied|access (?:to the resource is )?denied|forbidden|invalid (?:api )?token|\bHTTP(?: Error:)? ?40[0134]\b/i;
const lost = /\b(?:ECONNRESET|ECONNREFUSED|ECONNABORTED|ETIMEDOUT|ESOCKETTIMEDOUT|EAI_AGAIN|EPIPE|ENETUNREACH|EHOSTUNREACH|UND_ERR_\w+)\b|connection (?:reset|refused|timed out|closed)|broken pipe|(?:^|[:\s])(?:unexpected )?EOF\s*$|socket hang up|i\/o timeout|TLS handshake timeout|temporary failure in name resolution|fetch failed|\b(?:14 UNAVAILABLE|4 DEADLINE_EXCEEDED)\b|(?:request|operation|network) (?:was )?(?:aborted due to )?time(?:d )?-?out|TimeoutError|\bHTTP(?: Error:| status:?| code:?)? ?(?:408|425|429|5\d\d)\b|\b(?:500 Internal Server Error|502 Bad Gateway|503 Service Unavailable|504 Gateway Time-?out)\b/i;

/** The line that names the lost connection, from the end of a failure's output, or null. */
export function networkFault(text) {
  const lines = String(text).split("\n").map(line => line.trim()).filter(Boolean).slice(-12);
  return lines.some(line => refused.test(line)) ? null : lines.find(line => lost.test(line))?.slice(0, 300) ?? null;
}

/** What an error says: its message, its causes, and the end of a command's output. */
export function faultText(error) {
  const parts = [];
  // Firebase CLI errors keep the underlying error in `original`, not `cause`.
  for (let at = error; at; at = at.cause ?? at.original) parts.push(at.message, at.code, at.name === "TimeoutError" ? at.name : "");
  return [error?.output, error?.stderr, ...parts].filter(Boolean).join("\n");
}

export async function repeatNetworkFault(label, work, { text = faultText, wait = () => pause(REPEAT_MS), log = console.log,
  limitMs = NETWORK_FAULT_LIMIT_MS, now = Date.now } = {}) {
  let deadline;
  for (let repeat = 1; ; repeat++) {
    try { return await work(); }
    catch (error) {
      const said = text(error);
      if (error instanceof WaitExpired || expiredWait(said)) throw error;
      const fault = networkFault(said);
      if (!fault) throw error;
      // The limit starts at the first fault, so a long step that faults once near its end still repeats.
      deadline ??= waitDeadline(label, limitMs, now);
      deadline.check("network faults did not clear", REPEAT_MS);
      log(`${label}: ${fault}\nRepeat ${repeat} in 10 s`);
      await wait();
    }
  }
}
