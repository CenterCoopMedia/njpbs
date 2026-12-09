/** Run transfer for each item with at most `width` active at once. A slow item
 * holds only its own slot. After a failure no new item starts, and every active
 * transfer settles before the first failure is thrown, so a caller can then
 * remove its private staging directory safely. */
export async function transferEach<T>(
  items: readonly T[],
  width: number,
  transfer: (item: T) => Promise<void>,
): Promise<void> {
  if (!Number.isSafeInteger(width) || width < 1) throw new Error("Invalid transfer width");
  let next = 0;
  let failure: { reason: unknown } | undefined;
  async function worker() {
    while (!failure && next < items.length) {
      const item = items[next++];
      try {
        await transfer(item);
      } catch (reason) {
        failure ??= { reason };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, worker));
  if (failure) throw failure.reason;
}
