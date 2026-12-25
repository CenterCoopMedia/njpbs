/** Waits before a known refusal is written to Firestore again: 38 seconds in all. */
export const REFUSAL_WRITE_WAITS_MS = [1_000, 2_000, 5_000, 10_000, 20_000];

/**
 * Settles a deployment that Cloudflare explicitly refused. Only this run knows
 * of the refusal: the predecessor stays active, so no later read can tell it
 * from a lost write. A failed Firestore write is therefore tried again with the
 * same evidence. The store answers a repeated settlement with the first receipt.
 */
export async function settleRefusedDeployment<T>(
  settle: () => Promise<T>,
  { onFault, isFinal = () => false }: { onFault: (error: unknown) => void; isFinal?: (error: unknown) => boolean },
): Promise<T> {
  for (const wait of REFUSAL_WRITE_WAITS_MS) {
    try {
      return await settle();
    } catch (error) {
      if (isFinal(error)) throw error;
      onFault(error);
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  return settle();
}
