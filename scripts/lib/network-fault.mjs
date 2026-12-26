// The one repeat rule of the CMS deploy. A call that ends on a lost connection, a timeout,
// a rate limit, a provider's 5xx or another answer that providerCall retries (408, 425) is retried.
// Uninterrupted 503 answers held the deploy open (#1211). Use the existing provider attempt count.
// CMS deploy ran 801 s and 985 s (47274646860 and 47404460432). Their renderer steps ran 175 s
// and 233 s. Successful work or a provider state wait must never consume a transport attempt.
// A refused credential or a fault of the source ends the call at once.
import { setTimeout as pause } from "node:timers/promises";
import { faultLine, PROVIDER_ATTEMPTS } from "./provider-call.mjs";

const refused =
  /unauthori[sz]ed|authentication (?:error|failed|required)|permission[ _]denied|access (?:to the resource is )?denied|forbidden|invalid (?:api )?token|\bHTTP(?: Error:)? ?40[0134]\b/i;
const lost =
  /\b(?:ECONNRESET|ECONNREFUSED|ECONNABORTED|ETIMEDOUT|ESOCKETTIMEDOUT|EAI_AGAIN|EPIPE|ENETUNREACH|EHOSTUNREACH|UND_ERR_\w+)\b|connection (?:reset|refused|timed out|closed)|broken pipe|(?:^|[:\s])(?:unexpected )?EOF\s*$|socket hang up|i\/o timeout|TLS handshake timeout|timeout awaiting response headers|Client\.Timeout\b|context deadline exceeded|temporary failure in name resolution|fetch failed|\b(?:14 UNAVAILABLE|4 DEADLINE_EXCEEDED)\b|(?:request|operation|network) (?:was )?(?:aborted due to )?time(?:d )?-?out|TimeoutError|\bHTTP(?: Error:| status:?| code:?)? ?(?:408|425|429|5\d\d)\b|\b(?:500 Internal Server Error|502 Bad Gateway|503 Service Unavailable|504 Gateway Time-?out)\b/i;

/** The line that names the lost connection, from the end of a failure's output, or null. */
export function networkFault(text) {
  const lines = String(text)
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-12);
  return lines.some((line) => refused.test(line))
    ? null
    : (lines.find((line) => lost.test(line))?.slice(0, 300) ?? null);
}

/** What an error says: its message, its causes, and the end of a command's output. */
export function faultText(error) {
  const parts = [];
  // Firebase CLI errors keep the underlying error in `original`, not `cause`.
  for (let at = error; at; at = at.cause ?? at.original)
    parts.push(at.message, at.code, at.name === "TimeoutError" ? at.name : "");
  return [error?.output, error?.stderr, ...parts].filter(Boolean).join("\n");
}

class NetworkRetriesExhausted extends Error {
  name = "NetworkRetriesExhausted";
}

// The renderer runs in a child process. Its terminal retry result must stop the
// parent from redeploying the whole step and starting the same retries again.
export function networkRetriesExhausted(error, output) {
  return (
    error instanceof NetworkRetriesExhausted ||
    /^NetworkRetriesExhausted: .+ after \d+ failed attempts \(.+\)$/m.test(output)
  );
}

export async function repeatNetworkFault(
  label,
  work,
  { text = faultText, wait = () => pause(10_000), log = console.log, untilAnswered = false } = {},
) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await work();
    } catch (error) {
      const output = text(error);
      if (networkRetriesExhausted(error, output)) throw error;
      const fault = networkFault(output);
      if (!fault) throw error;
      const diagnostic = faultLine(new Error(fault));
      if (!untilAnswered && attempt === PROVIDER_ATTEMPTS) {
        const reason = fault.match(lost)?.[0] ?? "network fault";
        throw new NetworkRetriesExhausted(
          `${label} after ${attempt} failed attempts (${reason})\nLast provider line: ${diagnostic}`,
        );
      }
      log(`${label}: ${diagnostic}\nRepeat ${attempt} in 10 s`);
      await wait();
    }
  }
}
