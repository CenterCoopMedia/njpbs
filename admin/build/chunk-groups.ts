// A chunk group that captures only the modules its test matches, without their dependencies.
//
// Rolldown places each dependency that a group leaves behind by the entries that reach it. A
// dependency that only the group's modules import is reached through the group, so it lands in a
// chunk that also imports the group: the dynamic-import facade of a captured route, or a sibling
// chunk. The two chunks then import each other, and which runs first depends on the route
// (#1121; the December 3 Videos crash, #1119). So the group also captures every static dependency
// whose importers are all in the group, and so on up the import graph. A dependency that
// something outside the group imports stays out, and a dynamic import target keeps its own chunk.
//
// Rolldown documents `includeDependenciesRecursively: false` as unsafe without
// `strictExecutionOrder`; this helper is the only place the config uses it.

type ModuleInfo = { importers: readonly string[]; dynamicImporters: readonly string[] };
type ModuleGraph = { getModuleInfo(id: string): ModuleInfo | null };

/** Whether the group captures this module: its test matches, or every importer is captured. */
function captured(graph: ModuleGraph, test: RegExp, id: string, visiting: Set<string>): boolean {
  if (test.test(id)) return true;
  // An import cycle outside the group's own modules never reaches the group alone.
  if (visiting.has(id)) return false;
  const info = graph.getModuleInfo(id);
  if (!info || info.importers.length === 0 || info.dynamicImporters.length > 0) return false;
  visiting.add(id);
  const result = info.importers.every(importer => captured(graph, test, importer, visiting));
  visiting.delete(id);
  return result;
}

export function capturedGroup({ name, test, priority }: { name: string; test: RegExp; priority: number }) {
  return {
    // Rolldown passes a new graph object on each call, so nothing is cached between modules.
    name: (id: string, graph: ModuleGraph): string | null => (captured(graph, test, id, new Set()) ? name : null),
    includeDependenciesRecursively: false,
    priority,
  };
}
