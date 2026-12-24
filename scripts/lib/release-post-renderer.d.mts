import type { ReleasePostRenderer } from "../../site/scripts/release-post-serving";

export function startReleasePostRenderer(input: {
  rendererDirectory: string;
  commitSha: string;
  environment: string;
  /** The Workers runtime and the bundler. The default is the pair of the root Wrangler. */
  runtime?: { Miniflare: unknown; Response: unknown; build: unknown };
  /** Extra esbuild plugins, for a test that changes the public Worker. */
  plugins?: unknown[];
}): Promise<ReleasePostRenderer>;
