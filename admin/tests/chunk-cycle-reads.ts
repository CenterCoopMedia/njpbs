import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseAst } from "vite";

// Built chunks can import each other in a cycle. The browser then runs one of them before the
// other, and which one runs first depends on the route that loads them. A chunk that reads a value
// from its own cycle while it loads can read it before it exists: a hoisted `var` is undefined, so
// an object default or a spread built from it is wrong for the whole session. Build 1d81ab17 broke
// the Videos page this way: the video transfer store read the empty upload tags from media-preview.
//
// This lists every load-time read of a value that a chunk imports from a chunk in its own cycle.
// Code inside a function runs later and is not a load-time read, unless the function is called
// where it is defined. A function declaration exists before its chunk runs, so a reference to one
// is safe at any time.

type Node = { type: string; start: number; [key: string]: unknown };
type Import = { from: string; local: string; imported: string };

const FUNCTION_NODES = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);

function isNode(value: unknown): value is Node {
  return typeof value === "object" && value !== null && typeof (value as Node).type === "string";
}

function chunkImports(body: Node[]): Import[] {
  return body.flatMap((node) => {
    if (node.type !== "ImportDeclaration") return [];
    const from = (node.source as { value: string }).value;
    if (!from.startsWith("./")) return [];
    return (node.specifiers as Node[]).map((specifier) => ({
      from: from.slice(2),
      local: (specifier.local as { name: string }).name,
      imported: (specifier.imported as { name?: string } | undefined)?.name ?? "default",
    }));
  });
}

/** Every chunk this chunk imports statically, side-effect imports and re-exports included. */
function staticDependencies(body: Node[]): string[] {
  return body.flatMap((node) => {
    if (!["ImportDeclaration", "ExportNamedDeclaration", "ExportAllDeclaration"].includes(node.type)) return [];
    const from = (node.source as { value: string } | null)?.value;
    return from?.startsWith("./") ? [from.slice(2)] : [];
  });
}

/** Exported names that are function declarations in their chunk. */
function hoistedExports(body: Node[]): Set<string> {
  const functions = new Set(body.filter((node) => node.type === "FunctionDeclaration").map((node) => (node.id as { name: string }).name));
  const names = new Set<string>();
  for (const node of body) {
    if (node.type !== "ExportNamedDeclaration" || node.source) continue;
    for (const specifier of node.specifiers as Node[]) {
      if (functions.has((specifier.local as { name: string }).name)) names.add((specifier.exported as { name: string }).name);
    }
  }
  return names;
}

/** Identifier names that the chunk's top level reads while it loads. */
function loadTimeReads(body: Node[]): Set<string> {
  const reads = new Set<string>();
  const visit = (node: Node) => {
    if (FUNCTION_NODES.has(node.type) || node.type === "ImportDeclaration") return;
    if (node.type === "ExportNamedDeclaration" && !node.declaration) return;
    if (node.type === "Identifier") reads.add(node.name as string);
    // A function that is called where it is defined runs while the chunk loads.
    if ((node.type === "CallExpression" || node.type === "NewExpression") && isNode(node.callee) && FUNCTION_NODES.has(node.callee.type)) {
      visit(node.callee.body as Node);
      (node.arguments as Node[]).forEach(visit);
      return;
    }
    // Class methods and instance fields run later; static fields and blocks run while the class
    // is defined.
    if (node.type === "ClassBody") {
      for (const member of node.body as Node[]) {
        if (member.computed && isNode(member.key)) visit(member.key);
        if (member.type === "StaticBlock") (member.body as Node[]).forEach(visit);
        else if (member.type === "PropertyDefinition" && member.static && isNode(member.value)) visit(member.value);
      }
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      if (node.type === "MemberExpression" && key === "property" && !node.computed) continue;
      if ((node.type === "Property" || node.type === "MethodDefinition") && key === "key" && !node.computed) continue;
      if (Array.isArray(value)) value.filter(isNode).forEach(visit);
      else if (isNode(value)) visit(value);
    }
  };
  body.forEach(visit);
  return reads;
}

const chunkName = (file: string) => file.replace(/-[\w-]{8}\.js$/, "");

export function cycleLoadReads(assetsDir: string): string[] {
  const files = readdirSync(assetsDir).filter((name) => name.endsWith(".js"));
  const chunks = new Map(files.map((name) => {
    const body = parseAst(readFileSync(path.join(assetsDir, name), "utf8")).body as unknown as Node[];
    return [name, { imports: chunkImports(body), dependencies: staticDependencies(body), hoisted: hoistedExports(body), reads: loadTimeReads(body) }];
  }));
  const reaches = (from: string, to: string) => {
    const seen = new Set([from]);
    const pending = [from];
    while (pending.length > 0) {
      const current = pending.shift() as string;
      if (current === to) return true;
      for (const next of chunks.get(current)?.dependencies ?? []) {
        if (!seen.has(next)) {
          seen.add(next);
          pending.push(next);
        }
      }
    }
    return false;
  };
  const problems: string[] = [];
  for (const [name, chunk] of chunks) {
    for (const item of chunk.imports) {
      if (!chunk.reads.has(item.local) || chunks.get(item.from)?.hoisted.has(item.imported)) continue;
      if (reaches(item.from, name)) problems.push(`${chunkName(name)} reads ${item.imported} from ${chunkName(item.from)} while it loads`);
    }
  }
  return problems;
}
