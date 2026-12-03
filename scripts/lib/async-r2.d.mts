// tests/helpers/async-r2.ts gives these the Miniflare types of the package that runs the test.
export function asyncR2Worker(buckets: Record<string, string>, forward?: Record<string, unknown>): unknown;
export function asyncR2Bucket(runtime: unknown, binding: string): unknown;
