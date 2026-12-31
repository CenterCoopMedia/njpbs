export function aggregateOutputDue<T extends Record<string, unknown>>(
  task: Record<string, unknown>,
  change: T,
  settleAt?: number | null,
): T & { aggregateDueAt?: number | null };
export function aggregateOutputQueuePath(operationId: string): string;
