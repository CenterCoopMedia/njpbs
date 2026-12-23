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

  const own = `${window.location.origin}/assets/media-preview-CnIwmYjs.js`;
  const failure = (stack: string | undefined, message = "x is not a function") =>
    Object.assign(new TypeError(message), { stack });

  it.each([
    ["a script a browser tool ran", "TypeError: x\n    at PerformanceObserver.observe.type (<anonymous>:2:117)"],
    ["a script put into the page", `TypeError: x\n    at ${window.location.origin}/media/videos:3:12`],
    ["an error with no stack", undefined],
  ])("does not report %s", (_name, stack) => {
    for (const kind of ["window_error", "unhandled_rejection"] as const) {
      expect(clientErrorReport({ kind, error: failure(stack) }, "/media", "1d81ab1")).toBeNull();
    }
  });

  it.each([
    ["Chromium", `TypeError: x\n    at Array.map (<anonymous>)\n    at Oo (${own}:1:12148)`],
    ["Firefox and Safari", `Oo@${own}:1:12148\n@${own}:1:200`],
  ])("reports an error from a Boardwalk file in %s", (_name, stack) => {
    expect(
      clientErrorReport({ kind: "unhandled_rejection", error: failure(stack) }, "/media", "1d81ab1"),
    ).not.toBeNull();
  });

  it("reports an error that only the browser's own file name ties to Boardwalk", () => {
    const input = { kind: "window_error", message: "SyntaxError: Unexpected token", source: own } as const;
    expect(clientErrorReport(input, "/media", "1d81ab1")).not.toBeNull();
    const missing = failure(undefined, `Failed to fetch dynamically imported module: ${own}`);
    expect(clientErrorReport({ kind: "unhandled_rejection", error: missing }, "/media", "1d81ab1")).not.toBeNull();
  });

  it("still reports a lost connection and a route crash, which carry no stack", () => {
    for (const message of ["Load failed", "Failed to fetch", "NetworkError when attempting to fetch resource."]) {
      const error = failure(undefined, message);
      expect(clientErrorReport({ kind: "unhandled_rejection", error }, "/media", "1d81ab1")).not.toBeNull();
    }
    expect(clientErrorReport({ kind: "route_crash", message: "404 Not Found" }, "/media", "1d81ab1")).not.toBeNull();
  });
});
