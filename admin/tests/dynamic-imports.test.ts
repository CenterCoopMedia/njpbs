import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// A lazy part can ask for a file while a deploy runs, or for a file of an old build (#2064). Only
// loadPageFile waits, tries again and names the fault, so every import() goes through it.
const LOADERS = new Set(["loadPageFile", "lazyPage", "deferEditor", "page"]);

// These two load inside a function that another place wraps. The value names that place.
const WRAPPED_BY_CALLER: Record<string, string> = {
  // `page` keeps the failure of the first load, and the tray asks again.
  "lib/video-transfer-store.ts": "components/media/ShellUploadTray.tsx",
  "routes/MediaRoute.tsx": "routes/MediaRouteLoading.tsx",
};

function unguardedImports(name: string, text: string): string[] {
  const source = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, name.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: string[] = [];
  const guarded = (node: ts.Node): boolean => {
    for (let parent = node.parent; parent; parent = parent.parent)
      if (ts.isCallExpression(parent) && ts.isIdentifier(parent.expression) && LOADERS.has(parent.expression.text)) return true;
    return false;
  };
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && !guarded(node))
      found.push(node.arguments[0]?.getText(source) ?? "");
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe("lazy parts of Boardwalk", () => {
  it("load only through the loader that recovers a missing file", () => {
    const root = path.resolve("src");
    const files = readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$|\.d\.ts$/.test(file) && !file.startsWith("dev/"));
    expect(files.length).toBeGreaterThan(300);
    const unguarded = Object.fromEntries(files
      .map((file) => [file, unguardedImports(file, readFileSync(path.join(root, file), "utf8"))] as const)
      .filter(([, imports]) => imports.length));
    expect(unguarded).toEqual({
      "lib/video-transfer-store.ts": ['"../components/media/ShellVideoTransfers"'],
      "routes/MediaRoute.tsx": ['"./MediaSecondaryRoutes"'],
    });
    for (const [file, caller] of Object.entries(WRAPPED_BY_CALLER)) {
      expect(unguarded).toHaveProperty([file]);
      expect(readFileSync(path.join(root, caller), "utf8")).toMatch(/loadPageFile\(|lazyPage\(/);
    }
  });

  it("finds an import outside the loader", () => {
    expect(unguardedImports("a.tsx", 'const A = lazy(() => import("./A")); const B = lazyPage(() => import("./B"));')).toEqual(['"./A"']);
  });
});
