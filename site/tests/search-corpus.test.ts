import { describe, expect, it } from "vitest";
import { extractPassages } from "../src/search/build-corpus";

describe("search corpus text boundaries", () => {
  it("preserves inline words and punctuation while separating block content", () => {
    const html =
      '<html><body><main data-pagefind-body><h1>Guide</h1><p>Open <strong>Edit transcript</strong>. Re<em>check</em> it.</p><p>First<br>second <a href="/">link</a>, then save.</p></main></body></html>';
    expect(extractPassages(html, "/admin/docs/", "guide")[0].text).toBe(
      "Open Edit transcript. Recheck it. First second link, then save.",
    );
  });
  it("separates neighboring elements that the design keeps apart", () => {
    const html =
      "<html><body><main data-pagefind-body><h1>Guide</h1><p><span>The Founding of Maryland</span><span>Special</span><time>July 1</time></p></main></body></html>";
    expect(extractPassages(html, "/watch/programs/a/b/", "public")[0].text).toBe(
      "The Founding of Maryland Special July 1",
    );
  });
  it("leaves out the new tab notice of a link", () => {
    const html =
      '<html><body><main data-pagefind-body><h1>Guide</h1><p>The federal government <a href="https://example.org/" target="_blank" rel="noopener">has denied<span class="sr-only"> (opens in new tab)</span></a>, twice.</p></main></body></html>';
    expect(extractPassages(html, "/posts/a/", "public")[0].text).toBe("The federal government has denied, twice.");
  });
  it("keeps ignored controls and script text out of the corpus", () => {
    const html =
      "<html><body><main data-pagefind-body><h1>Guide</h1><p>Read <span data-pagefind-ignore>ignore me</span><strong>this</strong>.<button>Action</button><script>secret()</script></p></main></body></html>";
    expect(extractPassages(html, "/admin/docs/", "guide")[0].text).toBe("Read this.");
  });
});
