import { contentLinkReadFits } from "../../../packages/content-core/src/content-link.ts";
import { projectCmsPost } from "./cms-posts-projection";
import { digest } from "./published-record-render";
import {
  freeze,
  projectAuthors,
  projectChrome,
  referencedAuthorIds,
  type PublishedPostContent,
} from "./published-post-shadow";

/** The public Post list, with the metadata of every accepted Post and no body. */
export type PublishedPostIndexContent = Omit<PublishedPostContent, "kind" | "target"> & {
  readonly kind: "public-post-index";
  readonly target: Readonly<{
    documentId: null;
    sourceVersion: null;
    rendererSha: string;
    /** `/posts/`, or the page of one of the authors. */
    pagePath: string;
    contextRevision: number;
    contextDigest: string;
  }>;
  /** Authors with public Posts that are not in this list. Their pages wait for the full build. */
  readonly partialAuthorIds: readonly string[];
};

const LIMIT = 1000;
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Every accepted Post, read while the prepared list is older. The caller owns the query and its visibility checks. */
export async function projectPublishedPostIndexRead(
  input: unknown,
  rendererSha: string,
  now: Date,
): Promise<PublishedPostIndexContent> {
  if (
    !object(input) ||
    input.kind !== "published-post-index" ||
    input.complete !== true ||
    !Array.isArray(input.documents) ||
    input.documents.length > LIMIT ||
    !Array.isArray(input.assets) ||
    !Array.isArray(input.partialAuthorIds) ||
    !input.partialAuthorIds.every((id) => typeof id === "string") ||
    !object(input.sourceSeal) ||
    !/^[a-f0-9]{40}$/.test(rendererSha) ||
    input.sourceSeal.rendererSha !== rendererSha ||
    !Number.isSafeInteger(input.sourceSeal.contextRevision) ||
    Number(input.sourceSeal.contextRevision) < 1 ||
    input.sourceSeal.contextDigest !== (await digest(`njpbs-public-context-v1:${input.sourceSeal.contextRevision}`)) ||
    !contentLinkReadFits(input, 2 * 1024 * 1024)
  )
    throw new Error("Invalid published Post list read");
  const assets = new Map<string, Record<string, unknown>>();
  for (const asset of input.assets) {
    if (!object(asset) || typeof asset.id !== "string" || assets.has(asset.id))
      throw new Error("Invalid public media projection");
    assets.set(asset.id, asset);
  }
  const paths = new Set<string>();
  const authorIds = new Set<string>();
  const posts = input.documents.flatMap((doc) => {
    if (!object(doc) || typeof doc.id !== "string" || !object(doc.published))
      throw new Error("Invalid published Post list entry");
    const post = projectCmsPost(
      {
        id: doc.id,
        status: doc.status,
        publiclyVisible: doc.publiclyVisible,
        publishAt: doc.publishAt,
        deleted: doc.deleted,
        published: { ...structuredClone(doc.published), blocks: [] },
      },
      { now, assets },
    );
    if (!post) return [];
    if (paths.has(post.path)) throw new Error("Published Post routes collide");
    paths.add(post.path);
    for (const id of referencedAuthorIds(doc.published)) authorIds.add(id);
    return [post];
  });
  return freeze({
    kind: "public-post-index",
    target: {
      documentId: null,
      sourceVersion: null,
      rendererSha,
      pagePath: "/posts/",
      contextRevision: Number(input.sourceSeal.contextRevision),
      contextDigest: String(input.sourceSeal.contextDigest),
    },
    posts,
    pages: [],
    authors: projectAuthors(input, [...authorIds], Infinity),
    partialAuthorIds: input.partialAuthorIds,
    programs: [],
    recordCards: [],
    ...projectChrome(input),
  });
}
