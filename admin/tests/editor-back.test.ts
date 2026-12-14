import { describe, expect, it } from "vitest";
import { editorBackDestination } from "../src/lib/editor-back";

// The Back action an editor offers: where it goes and what it says. Kept pure so the rule is
// checked here rather than through a rendered editor, and so the editor holds one call instead of
// its own origin parsing.
describe("editorBackDestination", () => {
  // A record editor falls back to its own list whenever its origin is missing or is not a list
  // that can show the record: another record type, an editor, media, an outside or protocol-relative
  // URL, publish activity (which opens records through plain links without a list origin), or the
  // page directory (which lists pages, not records).
  it.each([
    undefined,
    null,
    "",
    "/content/article",
    "/content/post/post-1/edit",
    "/content/pages/home/edit",
    "/media",
    "https://example.com/content/library",
    "//evil.example.com",
    "/publish-queue",
    "/content",
  ])("sends a record editor to its own list for origin %j", (origin) => {
    expect(
      editorBackDestination({
        surface: { kind: "record", record: "post" },
        listLabel: "Post",
        ...(origin === undefined ? {} : { origin }),
      }),
    ).toEqual({ to: "/content/post", label: "Back to post list", shortLabel: "Posts" });
  });

  it("sends a page editor to the page directory when nothing says where it came from", () => {
    expect(editorBackDestination({ surface: { kind: "page" } })).toEqual({
      to: "/content",
      label: "Back to pages", shortLabel: "Pages",
    });
  });

  it("returns a record editor to the filtered library it was opened from", () => {
    expect(
      editorBackDestination({
        surface: { kind: "record", record: "post" },
        listLabel: "Post",
        origin: "/content/library?status=draft&kind=post",
      }),
    ).toEqual({
      to: "/content/library?status=draft&kind=post",
      label: "Back to All content", shortLabel: "All content",
    });
  });

  it("returns a page editor to the filtered library it was opened from", () => {
    expect(
      editorBackDestination({
        surface: { kind: "page" },
        origin: "/content/library?status=published",
      }),
    ).toEqual({
      to: "/content/library?status=published",
      label: "Back to All content", shortLabel: "All content",
    });
  });

  it("keeps a record list origin of the same type, query and all", () => {
    expect(
      editorBackDestination({
        surface: { kind: "record", record: "post" },
        listLabel: "Post",
        origin: "/content/post?page=2",
      }),
    ).toEqual({ to: "/content/post?page=2", label: "Back to post list", shortLabel: "Posts" });
  });

  it("returns an editor to newsroom home when the work was opened from there", () => {
    expect(
      editorBackDestination({
        surface: { kind: "record", record: "post" },
        listLabel: "Post",
        origin: "/",
      }),
    ).toEqual({ to: "/", label: "Back to newsroom home", shortLabel: "Home" });
  });

  it("keeps a work list's own query when it carries one", () => {
    expect(
      editorBackDestination({
        surface: { kind: "record", record: "post" },
        listLabel: "Post",
        origin: "/?view=recent",
      }),
    ).toEqual({ to: "/?view=recent", label: "Back to newsroom home", shortLabel: "Home" });
  });

  it("returns a page opened from the plugin figure picker to the picker", () => {
    expect(
      editorBackDestination({ surface: { kind: "page" }, origin: "/content?figure=nj-electricity&area=station" }),
    ).toEqual({ to: "/content?figure=nj-electricity", label: "Back to pages", shortLabel: "Pages" });
  });

  it("accepts the page directory as a page editor origin", () => {
    expect(
      editorBackDestination({ surface: { kind: "page" }, origin: "/content" }),
    ).toEqual({ to: "/content", label: "Back to pages", shortLabel: "Pages" });
  });

});
