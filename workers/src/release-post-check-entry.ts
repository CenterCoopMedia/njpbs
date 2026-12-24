import { projectPublishedPostRead } from "../../site/src/lib/published-post-shadow";
import { renderPublishedPost, rendererSha } from "../../site/.public-post-renderer/server/entry.mjs";
import { contentLinkRedirect } from "../../packages/content-core/src/content-link";
import { renderPostHtml } from "./no-build-post-worker";
import publicWorker from "./public-no-build-entry";

/** A reserved host name: no public address of either site uses it. */
export const EXPLAIN_ORIGIN = "https://explain.invalid";

// A public answer names no cause, so the check asks here why a Post has no page.
async function explain(request: Request): Promise<Response> {
  const { published, slug } = (await request.json()) as { published: unknown; slug: string };
  try {
    const content = projectPublishedPostRead(published, slug, rendererSha, new Date());
    if (!content) throw new Error("The renderer does not accept this Post as public");
    if (!contentLinkRedirect(content.posts[0])) await renderPostHtml(content, renderPublishedPost);
    return Response.json({ error: null });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : String(error) });
  }
}

/** The public Worker of a release that has no traffic yet, with its compiled renderer. Runs only on the release runner. */
export default {
  fetch(request: Request, env: never, ctx: ExecutionContext): Promise<Response> {
    return new URL(request.url).origin === EXPLAIN_ORIGIN ? explain(request) : publicWorker.fetch(request, env, ctx);
  },
};
