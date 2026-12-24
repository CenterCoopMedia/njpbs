import { createRequire } from "node:module";
import type { Firestore } from "firebase-admin/firestore";
import type { PublicationTarget } from "../../functions/lib/publication-target";
import { startReleasePostRenderer } from "./release-post-renderer.mjs";

const requireModule = createRequire(import.meta.url);
const { listNoBuildPostOwners } = requireModule("../../functions/lib/no-build-post-ownership.js") as {
  listNoBuildPostOwners(input: { firestore: Firestore }): Promise<{ state: PostOwner }[]>;
};
const { selectReleasePosts } = requireModule("../../functions/lib/release-post-selection.js") as {
  selectReleasePosts(input: { firestore: Firestore; owners: { state: PostOwner }[] }): Promise<{
    reasons: Map<string, string[]>;
    summary: Record<string, unknown>;
  }>;
};
const { readNoBuildPostDecision } = requireModule("../../functions/lib/no-build-post-publication.js") as {
  readNoBuildPostDecision(input: { firestore: Firestore; path: string; rendererSha: string }): Promise<PostDecision>;
};
const { postRoutePath } = requireModule("../../functions/lib/post-slug-contract.js") as {
  postRoutePath(slug: string, spotlight: boolean): string;
};

interface PostOwner {
  postId: string;
  slug: string;
  visible: boolean;
  operationId: string | null;
  mode?: "dynamic" | "static";
}
interface PostDecision {
  kind: string;
  published?: unknown;
  receipt?: { slug: string; spotlight?: boolean };
}
export interface UnshownPost {
  postId: string;
  path: string;
  reason: string;
  selected: string[];
}
type Renderer = Awaited<ReturnType<typeof startReleasePostRenderer>>;

const RENDERS_TOGETHER = 8;
const ASK_AGAIN_MS = 1_000;
const REFUSED_ANSWERS = 3;

const message = (error: unknown) => {
  const { readerCode } = (error ?? {}) as { readerCode?: unknown };
  return (error instanceof Error ? error.message : String(error)) + (readerCode ? ` (${readerCode})` : "");
};

/**
 * Whether the release that has the traffic shows this Post. A page or a custom link of the
 * public Worker is a yes. Another answer counts only when it stays; no answer is asked again.
 */
async function shownNow(
  url: string,
  headers: Record<string, string>,
  fetchPublic: typeof fetch,
  wait: (ms: number) => Promise<unknown>,
): Promise<boolean> {
  for (let refused = 0; refused < REFUSED_ANSWERS;) {
    let response: Response;
    try {
      response = await fetchPublic(url, { redirect: "manual", headers: { ...headers, "cache-control": "no-cache" } });
      await response.body?.cancel();
    } catch (error) {
      console.error(JSON.stringify({ event: "release_post_live_read", url, message: message(error) }));
      await wait(ASK_AGAIN_MS);
      continue;
    }
    if (response.headers.get("x-njpbs-publication-refresh") !== "pending") {
      const served = response.headers.has("x-njpbs-content-source");
      if (served && [200, 302].includes(response.status)) return true;
      if (!served && response.status < 400)
        throw new Error(`${url} was not answered by the public Worker (status ${response.status})`);
      refused++;
    }
    await wait(ASK_AGAIN_MS);
  }
  return false;
}

/**
 * Renders the chosen Posts with the new release before it gets traffic. `broken` are Posts
 * that readers see now and would lose. `alreadyBroken` are Posts that readers do not see now.
 */
export async function checkReleasePosts({
  firestore,
  target,
  headers = {},
  commitSha,
  activeCommitSha,
  rendererDirectory,
  fetchPublic = fetch,
  startRenderer = startReleasePostRenderer,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}: {
  firestore: Firestore;
  target: PublicationTarget;
  headers?: Record<string, string>;
  commitSha: string;
  activeCommitSha: string;
  rendererDirectory: string;
  fetchPublic?: typeof fetch;
  startRenderer?: (input: {
    rendererDirectory: string;
    commitSha: string;
    environment: string;
  }) => Promise<Pick<Renderer, "render" | "stop">>;
  wait?: (ms: number) => Promise<unknown>;
}): Promise<{ broken: UnshownPost[]; alreadyBroken: UnshownPost[]; summary: Record<string, unknown> }> {
  const started = Date.now();
  const owners = (await listNoBuildPostOwners({ firestore })).filter(({ state }) => state.operationId);
  const { reasons, summary } = await selectReleasePosts({ firestore, owners });
  // A static Post is served from its sealed bytes, and a withdrawn one has no page: neither is rendered.
  const posts = owners.filter(({ state }) => state.visible && state.mode !== "static" && reasons.has(state.postId));
  const broken: UnshownPost[] = [];
  const alreadyBroken: UnshownPost[] = [];
  const renderer = await startRenderer({ rendererDirectory, commitSha, environment: target.environment });

  // A Post that staff publish during the read is refused for a moment, so a refusal is asked again.
  const readDecision = async (slug: string): Promise<PostDecision | Error> => {
    for (let refused = 1; ; refused++) {
      try {
        return await readNoBuildPostDecision({
          firestore,
          path: postRoutePath(slug, false),
          rendererSha: activeCommitSha,
        });
      } catch (error) {
        // Firestore names its own faults with a number. Such a fault says nothing about the Post.
        if (typeof (error as { code?: unknown }).code === "number") throw error;
        if (refused === REFUSED_ANSWERS) return error as Error;
        await wait(ASK_AGAIN_MS);
      }
    }
  };
  const check = async ({ postId, slug }: PostOwner) => {
    const decision = await readDecision(slug);
    let path = postRoutePath(slug, false);
    let reason: string | null;
    if (decision instanceof Error) reason = `The content service refuses this Post: ${message(decision)}`;
    // Another kind is a Post that staff withdrew or moved after the owners were read.
    else if (decision.kind !== "post") return;
    else {
      path = postRoutePath(decision.receipt!.slug, decision.receipt!.spotlight === true);
      reason = await renderer.render(decision.published, decision.receipt!.slug);
    }
    if (reason === null) return;
    const shown = await shownNow(`${target.origin}${path}`, headers, fetchPublic, wait);
    (shown ? broken : alreadyBroken).push({ postId, path, reason, selected: reasons.get(postId)! });
  };
  try {
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(RENDERS_TOGETHER, posts.length) }, async () => {
        while (next < posts.length) await check(posts[next++].state);
      }),
    );
  } finally {
    await renderer.stop();
  }
  return { broken, alreadyBroken, summary: { rendered: posts.length, ...summary, ms: Date.now() - started } };
}
