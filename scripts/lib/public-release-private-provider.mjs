import { kindCause } from "./provider-call.mjs";
import { waitForWorkerReadback } from "./cloudflare-worker-readback.mjs";
export class PrivateProviderNotSent extends Error {
  constructor(error) {
    super("Private provider effect was not sent", error && kindCause(error));
    this.name = "PrivateProviderNotSent";
  }
}

// The ledger still calls observe without arguments. Capture only this
// invocation's confirmed response for its own readback.
export function workerReadbackAfterWrite(effect, collect, readbackClock) {
  let response;
  return {
    effect: async () => {
      response = await effect();
    },
    observe: () => waitForWorkerReadback(() => collect(response), readbackClock),
  };
}
