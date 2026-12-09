import { describe, expect, it } from "vitest";
import { clientErrorReport } from "./client-error-reports";

describe("clientErrorReport", () => {
  it("sends the path, never query values, tokens or email addresses", () => {
    const error = new TypeError("Request for staff@example.org failed with Bearer abc.def.ghi");
    const report = clientErrorReport(
      {
        kind: "request_failed",
        error,
        status: 404,
        path: "/guide-content/resources/nj-politics.json?token=secret-value",
      },
      "/content/posts?draft=1#top",
      "1d81ab1",
    );
    expect(report).toMatchObject({
      kind: "request_failed",
      status: 404,
      route: "/content/posts",
      path: "/guide-content/resources/nj-politics.json",
      build: "1d81ab1",
    });
    expect(report?.message).toContain("TypeError: Request for [redacted email]");
    expect(report?.message).not.toContain("abc.def.ghi");
  });

  it("skips browser extension noise", () => {
    const extension = new Error("boom");
    extension.stack = "Error: boom\n at chrome-extension://abc/content.js:1:1";
    expect(clientErrorReport({ kind: "window_error", error: extension }, "/", "1d81ab1")).toBeNull();
  });
});
