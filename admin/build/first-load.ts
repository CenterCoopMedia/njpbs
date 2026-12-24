import type { Plugin } from "vite";

// The first load is the code that a visit needs before its first screen: the entry chunk, the staff home,
// and every chunk that they import, directly or through other chunks. The content rules are large and belong to
// the pages that use them (#2229). One import from startup code, or one startup module inside a lazy
// chunk group, brings them back with no other sign than a slower start. So the build refuses it.
// The gallery pages and the browser tests build other entries on purpose with the rules inside, so
// only a build with the Boardwalk entry is checked.
const BOARDWALK = /admin[\\/]src[\\/]main\.tsx$/;
const STAFF_HOME = /admin[\\/]src[\\/]routes[\\/]DashboardRoute\.tsx$/;
const RULES =
  /packages[\\/]content-core[\\/]src[\\/](?:content-model|editor-admin|cms-settings|datasets)\.ts(?:\?.*)?$/;

export interface BuiltChunk {
  type: string;
  isEntry?: boolean;
  imports?: readonly string[];
  moduleIds?: readonly string[];
}

const holds = (chunk: BuiltChunk, file: RegExp) => Boolean(chunk.moduleIds?.some((id) => file.test(id)));
const startsVisit = (chunk: BuiltChunk) =>
  holds(chunk, STAFF_HOME) || (Boolean(chunk.isEntry) && holds(chunk, BOARDWALK));

/** One line for each rule file in the first load, with the chunks that lead to it. */
export function rulesInFirstLoad(bundle: Record<string, BuiltChunk>): string[] {
  const found: string[] = [];
  if (!Object.values(bundle).some((chunk) => holds(chunk, BOARDWALK))) return found;
  const paths = new Map(
    Object.keys(bundle)
      .filter((name) => startsVisit(bundle[name]!))
      .map((name) => [name, name]),
  );
  for (const [name, path] of paths) {
    for (const id of bundle[name]!.moduleIds ?? [])
      if (RULES.test(id)) found.push(`${id.replace(/^.*[\\/]/, "")} (${path})`);
    for (const next of bundle[name]!.imports ?? [])
      if (bundle[next] && !paths.has(next)) paths.set(next, `${path} > ${next}`);
  }
  return found;
}

export function firstLoadPlugin(): Plugin {
  return {
    name: "admin-first-load",
    apply: "build",
    generateBundle(_options, bundle) {
      const found = rulesInFirstLoad(bundle);
      if (found.length) {
        throw new Error(
          `The first load of Boardwalk must not include the content rules: ${found.join(", ")}. ` +
            "Import the small file that holds the value, or keep the startup module out of the lazy chunk group.",
        );
      }
    },
  };
}
