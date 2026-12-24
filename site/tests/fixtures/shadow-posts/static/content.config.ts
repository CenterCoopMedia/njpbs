import { defineCollection } from "astro:content";
import { projectAuthorSnapshot } from "../../../../src/lib/cms-authors-projection";
import { projectCmsPost } from "../../../../src/lib/cms-posts-projection";
import { listedPosts, registeredAuthor } from "../fixtures";

export const collections = {
  cmsPosts: defineCollection({
    loader: async () => {
      return listedPosts.map((read) => {
        const post = projectCmsPost(read.document, {
          now: new Date("2026-10-07T13:00:00Z"),
          assets: new Map(read.assets.map((asset) => [asset.id, asset])),
        });
        if (!post) throw new Error("Post fixture was not admitted");
        return { id: post.postId, ...post };
      });
    },
  }),
  cmsAuthorsPublic: defineCollection({
    loader: async () =>
      registeredAuthor.authors.flatMap((snapshot) => {
        const author = projectAuthorSnapshot(snapshot.id, snapshot);
        return author ? [{ id: author.authorId, ...author }] : [];
      }),
  }),
};
