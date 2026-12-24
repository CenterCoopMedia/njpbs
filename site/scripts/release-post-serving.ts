import { createRequire } from "node:module";
import { contentLink, type ContentLinkMetadata } from "../../packages/content-core/src/content-link";
import type { PublicationTarget } from "../../functions/lib/publication-target";

const requireModule = createRequire(import.meta.url);
const { verifyOwnedPostRoutes } = requireModule("../../functions/lib/post-route-readback.js") as {
  verifyOwnedPostRoutes(input: Record<string, unknown>): Promise<void>;
};
const { postRoutePath } = requireModule("../../functions/lib/post-slug-contract.js") as {
  postRoutePath(slug: string, spotlight: boolean): string;
};

interface PostReceipt {
  slug: string;
  ownedSlugs: string[];
  operationId: string;
  admissionRevision: number;
  spotlight?: boolean;
}
export interface PostDecision {
  kind: string;
  published?: unknown;
  receipt?: PostReceipt;
}
export interface WorkerAnswer {
  status: number;
  headers: [string, string][];
  body: Uint8Array<ArrayBuffer>;
}
export interface ReleasePostRenderer {
  /** The answer of the release's public Worker, with these content service replies by path. */
  serve(url: string, replies: Record<string, unknown>): Promise<WorkerAnswer>;
  /** Why the Post has no page, or null when it renders. */
  explain(published: unknown, slug: string): Promise<string | null>;
  stop(): Promise<void>;
}

// The local Worker gets this long for an answer that stays wrong, and for one that never becomes final.
const LOCAL_SETTLE_MS = 3_000;
const LOCAL_LIMIT_MS = 60_000;

export const message = (error: unknown) => {
  const { readerCode } = (error ?? {}) as { readerCode?: unknown };
  return (error instanceof Error ? error.message : String(error)) + (readerCode ? ` (${readerCode})` : "");
};

/**
 * Reads every address of one Post from the public Worker of the new release, with the checks that
 * the readback after the switch makes: status, headers, and bytes that agree with their digest.
 * Null when all of them pass, or the reason.
 */
export async function unservedReason({
  decision,
  renderer,
  target,
  commitSha,
  settleMs = LOCAL_SETTLE_MS,
}: {
  decision: PostDecision;
  renderer: ReleasePostRenderer;
  target: PublicationTarget;
  commitSha: string;
  settleMs?: number;
}): Promise<string | null> {
  // The live release read this Post. The new release gets the same reply under its own name.
  const receipt = { ...decision.receipt!, rendererSha: commitSha };
  const spotlight = receipt.spotlight === true;
  const canonical = postRoutePath(receipt.slug, spotlight);
  const replies = Object.fromEntries(
    receipt.ownedSlugs.map((slug) => [
      postRoutePath(slug, spotlight),
      slug === receipt.slug ? { ...decision, receipt } : { kind: "alias", location: canonical, receipt },
    ]),
  );
  const { metadata } = (
    decision.published as {
      document: { published: { metadata: ContentLinkMetadata } };
    }
  ).document.published;
  const started = Date.now();
  // A fault of the check itself says nothing about the Post, so it stops the command.
  let fault: unknown;
  try {
    const link = contentLink(metadata, canonical);
    await verifyOwnedPostRoutes({
      state: { ...receipt, visible: true },
      contentRedirectUrl: link.external ? link.href : undefined,
      spotlight,
      candidate: { commitSha, workerVersionId: "release-check", noBuildPost: { enabled: true } },
      admission: { valid: true, admissionRevision: receipt.admissionRevision },
      target,
      fetchPublic: async (url: string) => {
        try {
          const { status, headers, body } = await renderer.serve(url, replies);
          return new Response(body.length ? body : null, { status, headers });
        } catch (error) {
          fault = error;
          throw error;
        }
      },
      rollout: {
        noticeMs: LOCAL_LIMIT_MS,
        settleMs,
        now: Date.now,
        report: () => {},
        wait: async () => {
          if (fault) throw fault;
          if (Date.now() - started > LOCAL_LIMIT_MS) throw new Error("The public Worker gives no final answer");
          await new Promise((resolve) => setTimeout(resolve, 500));
        },
      },
    });
    return null;
  } catch (error) {
    if (fault) throw fault;
    return (await renderer.explain(decision.published, receipt.slug)) ?? message(error);
  }
}
