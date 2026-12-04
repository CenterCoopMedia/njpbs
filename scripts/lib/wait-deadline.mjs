// The one time limit of the deploy tools' waits (#1211). A wait that repeats until a provider
// answers ends at its limit with a named state, so a stuck provider stops the release step
// with a reason instead of holding the job until GitHub cancels it after 6 hours.
// Each step is safe to run again: the next run of the step starts from the provider's state.

/** A wait that reached its limit. The message names what the wait still saw. */
export class WaitExpired extends Error {
  constructor(message) {
    super(message);
    this.name = "WaitExpired";
  }
}

const minutes = ms => `${Math.round(ms / 60_000)} min`;

/**
 * A limit of `limitMs` that starts now. `check(state, nextWaitMs)` throws WaitExpired
 * when the next wait would end after the limit; call it before each wait.
 * `state` is what the wait still sees, in words the deploy log already prints.
 */
export function waitDeadline(label, limitMs, now = Date.now) {
  const end = now() + limitMs;
  return {
    check(state, nextWaitMs = 0) {
      if (now() + nextWaitMs > end) throw new WaitExpired(`${label}: ${state} after ${minutes(limitMs)}; stopped waiting`);
    },
  };
}
