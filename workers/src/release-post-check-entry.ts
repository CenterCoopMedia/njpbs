import { projectPublishedPostRead } from "../../site/src/lib/published-post-shadow";
import { renderPublishedPost, rendererSha } from "../../site/.public-post-renderer/server/entry.mjs";
import { contentLinkRedirect } from "../../packages/content-core/src/content-link";
import { renderPostHtml } from "./no-build-post-worker";

/** Renders one Post with the compiled renderer of a release that has no traffic yet. Runs only on the release runner. */
export default {
  async fetch(request: Request): Promise<Response> {
    const { published, slug } = (await request.json()) as { published: unknown; slug: string };
    try {
      const content = projectPublishedPostRead(published, slug, rendererSha, new Date());
      if (!content) throw new Error("The renderer does not accept this Post as public");
      if (!contentLinkRedirect(content.posts[0])) await renderPostHtml(content, renderPublishedPost);
      return Response.json({ error: null });
    } catch (error) {
      return Response.json({ error: error instanceof Error ? error.message : String(error) });
    }
  },
};
