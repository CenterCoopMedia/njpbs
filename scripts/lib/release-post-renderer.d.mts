export function startReleasePostRenderer(input: {
  rendererDirectory: string;
  commitSha: string;
  environment: string;
  /** The Workers runtime and the bundler. The default is the pair of the root Wrangler. */
  runtime?: { Miniflare: unknown; build: unknown };
}): Promise<{
  /** Null for a Post that can be served, or the reason why it cannot. */
  render(published: unknown, slug: string): Promise<string | null>;
  stop(): Promise<void>;
}>;
