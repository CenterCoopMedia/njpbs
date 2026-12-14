export function runReadOnlyTransaction<T>(
  firestore: { runTransaction: (...args: any[]) => Promise<any> },
  read: (transaction: any) => Promise<T> | T,
  options?: { readTime?: unknown; maxAttempts?: number },
): Promise<T>;
