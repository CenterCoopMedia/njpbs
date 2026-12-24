import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { choosePostLayout, pageEyebrow, pagePost } from "../src/lib/post-layout";

const readSource = (relative: string) => readFileSync(new URL(relative, import.meta.url), "utf8");

describe("the public Post presentation", () => {
  it("keeps sharing off retired-slug redirect stubs", () => {
    const route = readSource("../src/components/PublicPost.astro");

    expect(route).toMatch(/redirectFrom \? \([\s\S]*?<PermanentRedirect[\s\S]*?\) : \([\s\S]*?<PostPresentation/);
  });

  it("treats blank Post metadata titles as Header inheritance", () => {
    const route = readSource("../src/components/PublicPost.astro");

    expect(route).toContain("seoTitle={post.seo?.title?.trim() || undefined}");
    expect(route).toContain("socialTitle={post.social?.title?.trim() || inheritedShareTitle(post).title}");
  });

  it("leaves out the opening photo only when it is a small NJ Spotlight archive photo", () => {
    const page = (assetId: string, width: number) =>
      choosePostLayout(
        pagePost({
          heroImage: { assetId, width },
          leadMedia: { kind: "image", data: { assetId, alt: "A train" } },
          blocks: [],
        }),
      );

    expect(page("archive-one", 300)).toBe("text");
    expect(page("archive-one", 640)).toBe("visual");
    expect(page("asset-one", 300)).toBe("visual");
  });

  it("shows only the Area above the headline of an archive story", () => {
    const story = { postId: "wp-njspotlight-news-1", categories: ["Politics"], tags: ["Al Example", "Transit"] };
    expect(pageEyebrow(story)).toEqual({ category: "Politics", tag: null });
    expect(pageEyebrow({ ...story, categories: [] })).toBeNull();
    expect(pageEyebrow({ ...story, postId: "one" })).toEqual({ category: "Politics", tag: "Al Example" });
  });
});
