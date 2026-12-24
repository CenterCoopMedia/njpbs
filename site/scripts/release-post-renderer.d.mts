import type { Miniflare } from "miniflare";

export function startReleasePostRenderer(input: {
  rendererDirectory: string;
  commitSha: string;
  environment: string;
  /** The Workers runtime. The default is the one that the root Wrangler uses. */
  Miniflare?: typeof Miniflare;
}): Promise<{
  /** Null for a Post that can be served, or the reason why it cannot. */
  render(published: unknown, slug: string): Promise<string | null>;
  stop(): Promise<void>;
}>;
