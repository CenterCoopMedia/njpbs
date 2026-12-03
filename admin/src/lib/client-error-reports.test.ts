import { describe, expect, it } from "vitest";
import { clientErrorReport } from "./client-error-reports";
import { PageFileLoadError } from "./page-file-load";

describe("clientErrorReport", () => {
  it("sends the path, never query values, tokens or email addresses", () => {
    const error = new TypeError("Request for staff@example.org failed with Bearer abc.def.ghi");
    const report = clientErrorReport(
      { kind: "request_failed", error, status: 404, path: "/guide-content/resources/nj-politics.json?token=secret-value" },
      "/content/posts?draft=1#top",
      "1d81ab1",
    );
    expect(report).toMatchObject({ kind: "request_failed", status: 404, route: "/content/posts", path: "/guide-content/resources/nj-politics.json", build: "1d81ab1" });
    expect(report?.message).toContain("TypeError: Request for [redacted email]");
    expect(report?.message).not.toContain("abc.def.ghi");
  });

  it("skips a page file that a release removed and browser extension noise", () => {
    const released = new PageFileLoadError(new TypeError("Failed to fetch dynamically imported module: /assets/x.js"));
    expect(clientErrorReport({ kind: "route_crash", error: released }, "/media/videos", "1d81ab1")).toBeNull();
    const extension = new Error("boom");
    extension.stack = "Error: boom\n at chrome-extension://abc/content.js:1:1";
    expect(clientErrorReport({ kind: "window_error", error: extension }, "/", "1d81ab1")).toBeNull();
  });
});
