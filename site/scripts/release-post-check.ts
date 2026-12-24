import { fork } from "node:child_process";
import { createRequire } from "node:module";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Firestore } from "firebase-admin/firestore";
import { contentLink, type ContentLinkMetadata } from "../../packages/content-core/src/content-link";
import type { PublicationTarget } from "../../functions/lib/publication-target";

const requireModule = createRequire(import.meta.url);
const { listNoBuildPostOwners, readNoBuildPostOwner } = requireModule(
  "../../functions/lib/no-build-post-ownership.js",
) as {
  listNoBuildPostOwners(input: { firestore: Firestore }): Promise<{ state: PostOwner }[]>;
  readNoBuildPostOwner(input: {
    firestore: Firestore;
    transaction: undefined;
    postId: string;
  }): Promise<{ state: PostOwner | null }>;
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
const { verifyOwnedPostRoutes } = requireModule("../../functions/lib/no-build-post-recovery.js") as {
  verifyOwnedPostRoutes(input: Record<string, unknown>): Promise<void>;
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
interface PostReceipt {
  slug: string;
  ownedSlugs: string[];
  operationId: string;
  admissionRevision: number;
  spotlight?: boolean;
}
interface PostDecision {
  kind: string;
  published?: unknown;
  receipt?: PostReceipt;
}
export interface UnshownPost {
  postId: string;
  operationId: string;
  path: string;
  reason: string;
  selected: string[];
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

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const rendererProgram = path.join(repoRoot, "scripts", "lib", "release-post-renderer.mjs");
const RENDERS_TOGETHER = 8;
const ASK_AGAIN_MS = 1_000;
const REFUSED_ANSWERS = 3;
// The local Worker gets this long for an answer that stays wrong, and for one that never becomes final.
const LOCAL_SETTLE_MS = 3_000;
const LOCAL_LIMIT_MS = 60_000;

const message = (error: unknown) => {
  const { readerCode } = (error ?? {}) as { readerCode?: unknown };
  return (error instanceof Error ? error.message : String(error)) + (readerCode ? ` (${readerCode})` : "");
};

/** What the check before the lease leaves beside the prepared artifact for the reads after the switch. */
export interface ReleasePostRecord {
  schemaVersion: 1;
  commitSha: string;
  checkedAt: string;
  posts: string[];
  /** The publication of each Post that readers did not see: `[postId, operationId]`. */
  alreadyBroken: [string, string][];
}
const recordFile = (preparedArtifactPath: string) =>
  path.join(path.dirname(preparedArtifactPath), "release-posts.json");

export async function writeReleasePostRecord(preparedArtifactPath: string, record: ReleasePostRecord): Promise<void> {
  await writeFile(recordFile(preparedArtifactPath), `${JSON.stringify(record)}\n`, { mode: 0o600 });
}

/** Null when no check of this commit left a record. */
export async function readReleasePostRecord(
  preparedArtifactPath: string,
  commitSha: string,
): Promise<ReleasePostRecord | null> {
  let text: string;
  try {
    text = await readFile(recordFile(preparedArtifactPath), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const record = JSON.parse(text) as ReleasePostRecord;
  return record.schemaVersion === 1 && record.commitSha === commitSha ? record : null;
}

/** Starts scripts/lib/release-post-renderer.mjs. The process gets no credential, descriptor or variable of the command. */
export async function forkReleasePostRenderer({
  rendererDirectory,
  commitSha,
  environment,
}: {
  rendererDirectory: string;
  commitSha: string;
  environment: string;
}): Promise<ReleasePostRenderer> {
  const child = fork(rendererProgram, [rendererDirectory, commitSha, environment], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME },
    execArgv: [],
    serialization: "advanced",
    stdio: ["ignore", 2, 2, "ipc"],
  });
  const waiting = new Map<number, (answer: unknown) => void>();
  let next = 0;
  let ready = () => {};
  const started = new Promise<void>((resolve) => (ready = resolve));
  const ended = new Promise<never>((_resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => reject(new Error(`The release renderer ended with code ${code}`)));
  });
  ended.catch(() => {});
  child.on("message", (message: { ready?: true; id: number; answer: unknown }) => {
    if (message.ready) return ready();
    waiting.get(message.id)?.(message.answer);
    waiting.delete(message.id);
  });
  await Promise.race([started, ended]);
  const ask = <T>(call: string, ...args: unknown[]): Promise<T> => {
    const id = next++;
    const answered = new Promise<unknown>((resolve) => waiting.set(id, resolve)) as Promise<T>;
    child.send({ id, call, args });
    return Promise.race([answered, ended]);
  };
  return {
    serve: (url, replies) => ask("serve", url, replies),
    explain: (published, slug) => ask("explain", published, slug),
    async stop() {
      if (child.connected) child.disconnect();
      await ended.catch(() => {});
    },
  };
}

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

/**
 * Serves the chosen Posts with the new release before it gets traffic. `broken` are Posts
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
  startRenderer = forkReleasePostRenderer,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  settleMs,
}: {
  firestore: Firestore;
  target: PublicationTarget;
  headers?: Record<string, string>;
  commitSha: string;
  activeCommitSha: string;
  rendererDirectory: string;
  fetchPublic?: typeof fetch;
  startRenderer?: typeof forkReleasePostRenderer;
  wait?: (ms: number) => Promise<unknown>;
  settleMs?: number;
}): Promise<{
  posts: string[];
  broken: UnshownPost[];
  alreadyBroken: UnshownPost[];
  summary: Record<string, unknown>;
}> {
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
  const check = async ({ postId, slug, operationId }: PostOwner) => {
    const decision = await readDecision(slug);
    let address = postRoutePath(slug, false);
    let reason: string | null;
    // Staff can publish the Post again after the owners were read.
    let publication = operationId!;
    if (decision instanceof Error) {
      reason = `The content service refuses this Post: ${message(decision)}`;
      const current = (await readNoBuildPostOwner({ firestore, transaction: undefined, postId })).state;
      publication = current?.operationId ?? publication;
    }
    // Another kind is a Post that staff withdrew or moved after the owners were read.
    else if (decision.kind !== "post") return;
    else {
      address = postRoutePath(decision.receipt!.slug, decision.receipt!.spotlight === true);
      publication = decision.receipt!.operationId;
      reason = await unservedReason({ decision, renderer, target, commitSha, settleMs });
    }
    if (reason === null) return;
    const shown = await shownNow(`${target.origin}${address}`, headers, fetchPublic, wait);
    (shown ? broken : alreadyBroken).push({
      postId,
      operationId: publication,
      path: address,
      reason,
      selected: reasons.get(postId)!,
    });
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
  return {
    posts: [...reasons.keys()],
    broken,
    alreadyBroken,
    summary: { rendered: posts.length, ...summary, ms: Date.now() - started },
  };
}
