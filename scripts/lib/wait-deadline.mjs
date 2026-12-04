// The one time limit of the deploy tools' waits (#1211). A wait that repeats until a provider
// answers ends at its limit with a named state, so a stuck provider stops the release step
// with a reason instead of holding the job until GitHub cancels it after 6 hours.
// Each step is safe to run again: the next run of the step starts from the provider's state.

/** A wait that reached its limit. The message names what the wait still saw. */
export class WaitExpired extends Error {}
// On the prototype, so the stack a child process prints on exit starts with "WaitExpired:" (expiredWait).
WaitExpired.prototype.name = "WaitExpired";

const minutes = ms => `${Math.round(ms / 60_000)} min`;

/**
 * A limit of `limitMs` that starts now. `check(state, nextWaitMs)` throws WaitExpired
 * when the next wait would end after the limit; call it before each wait.
 * `state` names what the wait still sees with fixed words and resource names only: the component
 * runner prints WaitExpired messages, and it hides provider output, which can hold private values.
 */
export function waitDeadline(label, limitMs, now = Date.now) {
  const end = now() + limitMs;
  return {
    check(state, nextWaitMs = 0) {
      if (now() + nextWaitMs > end) throw new WaitExpired(`${label}: ${state} after ${minutes(limitMs)}; stopped waiting`);
    },
  };
}

const expiredLine = /\bWaitExpired: .* after \d+ min; stopped waiting\b/;

/**
 * The WaitExpired line in a child process's output, or null. A deploy tool that runs another
 * as a subprocess gets only its output, so this keeps an expired wait from being repeated there.
 */
export function expiredWait(text) {
  return String(text).match(expiredLine)?.[0] ?? null;
}
