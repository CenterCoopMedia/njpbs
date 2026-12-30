import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { MAX_DOCUMENTS, MODEL_ID, MODEL_REVISION } from "../../../packages/browser-search/contracts";
import { normalize, packVector } from "../../../packages/browser-search/math";
import { WORKERS_ASSET_MAX_BYTES } from "../lib/workers-asset-limits";
import { checkSearchFile } from "./check-search-file";
import { loadSearchEncoder } from "./model";
import { lstat, readFile, writeFile, mkdir, readdir, rm } from "node:fs/promises";
import path from "node:path";
import type { AstroIntegration } from "astro";
import { fileURLToPath } from "node:url";

export { extractPassages, type SearchPassage } from "./passages";
import { extractPassages, type SearchPassage } from "./passages";

const searchIndexPath = "search/meaning-index.json";
const TOO_LARGE = "The search file is larger than 25 MiB";
const encoderInput = ({ title, text }: Pick<SearchPassage, "title" | "text">) => `${title}\n${text}`;

async function previousVectors(output: URL) {
  const empty = new Map<string, string>();
  try {
    // The publisher writes the last verified public index here before a render.
    // A vector depends on the encoder input, model and revision, not the release.
    const file = new URL(searchIndexPath, output);
    const status = await lstat(file);
    if (!status.isFile() || status.size > WORKERS_ASSET_MAX_BYTES) return empty;
    const index = JSON.parse(await readFile(file, "utf8"));
    if (
      index?.version !== 1 ||
      index.model !== MODEL_ID ||
      index.revision !== MODEL_REVISION ||
      !Array.isArray(index.passages) ||
      index.passages.length > MAX_DOCUMENTS
    )
      return empty;
    const vectors = new Map<string, string>();
    for (const passage of index.passages) {
      if (typeof passage?.title !== "string" || typeof passage.text !== "string") return empty;
      normalize(passage.vector); // Throws for a vector that search could not use.
      const vector = typeof passage.vector === "string" ? passage.vector : packVector(passage.vector);
      const key = encoderInput(passage);
      if ((vectors.get(key) ?? vector) !== vector) return empty;
      vectors.set(key, vector);
    }
    return vectors;
  } catch {
    // A missing or unusable prior index takes the full encoding path.
    return empty;
  }
}

async function htmlFiles(directory: string): Promise<string[]> {
  const result: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (["wiki", "prototype", "design-system"].includes(entry.name)) continue;
    const name = path.join(directory, entry.name);
    if (entry.isDirectory()) result.push(...(await htmlFiles(name)));
    else if (entry.name.endsWith(".html")) result.push(name);
  }
  return result;
}
export function meaningSearchIndex(): AstroIntegration {
  let baseline: Map<string, string> | undefined;
  let baselineReadMs = 0;
  return {
    name: "meaning-search-index",
    hooks: {
      "astro:config:done": async ({ config }) => {
        baseline = undefined;
        baselineReadMs = 0;
        // config-input: CMS_OFFLINE_BUILD, PUBLIC_ARTIFACT_BATCH_MODE, PUBLIC_ARTIFACT_RETAINED_BUNDLE_PATH
        const { CMS_OFFLINE_BUILD, PUBLIC_ARTIFACT_BATCH_MODE, PUBLIC_ARTIFACT_RETAINED_BUNDLE_PATH } = process.env;
        if (
          CMS_OFFLINE_BUILD === "1" &&
          PUBLIC_ARTIFACT_BATCH_MODE === "background" &&
          PUBLIC_ARTIFACT_RETAINED_BUNDLE_PATH
        ) {
          // Astro empties outDir during the build. Read the previous render first.
          const started = performance.now();
          baseline = await previousVectors(config.outDir);
          baselineReadMs = performance.now() - started;
        }
      },
      "astro:build:done": async ({ dir }) => {
        if (
          ["1", "true", "yes", "on"].includes((process.env.PUBLIC_ONLY ?? "").toLowerCase()) ||
          process.env.CMS_PREVIEW_INPUT_PATH
        ) {
          // Direct Astro rollback/preview builds skip both indexers too.
          await rm(new URL("search/content-links.json", dir), { force: true });
          return;
        }
        const started = performance.now();
        const directory = fileURLToPath(dir);
        const publicPassages: SearchPassage[] = [],
          guidePassages: SearchPassage[] = [];
        for (const file of await htmlFiles(directory)) {
          const url =
            "/" +
            path
              .relative(directory, file)
              .split(path.sep)
              .join("/")
              .replace(/index\.html$/, "");
          const scope = url.startsWith("/admin/docs/") ? "guide" : "public";
          const passages = extractPassages(await readFile(file, "utf8"), url, scope);
          (scope === "guide" ? guidePassages : publicPassages).push(...passages);
        }
        const linked = JSON.parse(
          await readFile(path.join(directory, "search/content-links.json"), "utf8").catch((error) => {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return "[]";
            throw error;
          }),
        );
        for (const record of linked)
          publicPassages.push({
            id: createHash("sha256")
              .update(`${record.path}\n${record.title}\n${record.text}`)
              .digest("hex")
              .slice(0, 24),
            url: record.path,
            title: record.title,
            text: record.text,
            sourcePath: record.path,
            contentLinkUrl: record.contentLinkUrl,
            contentLinkNewTab: record.contentLinkNewTab !== false,
          });
        for (const passages of [publicPassages, guidePassages]) {
          const single = new Map<string, SearchPassage>();
          for (const passage of passages) {
            if (single.has(passage.id)) console.warn(`Left out a repeated search passage of ${passage.url}`);
            else single.set(passage.id, passage);
          }
          passages.splice(0, passages.length, ...single.values());
        }
        // The rendered HTML and current links supply the complete passage roster.
        // Only the numeric vector can come from an exact prior encoder input.
        let encoder: Awaited<ReturnType<typeof loadSearchEncoder>> | undefined;
        let reused = 0;
        let encoded = 0;
        try {
          for (const passages of [publicPassages, guidePassages]) {
            for (const passage of passages) {
              const input = encoderInput(passage);
              const isPublic = passages === publicPassages;
              const vector = isPublic ? baseline?.get(input) : undefined;
              if (vector) {
                passage.vector = vector;
                reused += 1;
                continue;
              }
              encoder ??= await loadSearchEncoder();
              const output = await encoder(input, { pooling: "mean", normalize: true });
              const values = Array.from(output.data, (value) => Math.round(Number(value) * 1e6) / 1e6);
              // An open guide page from an earlier release finds keywords only in passages with a list of
              // numbers. The guide file is small and stays in that form. A public page searches keywords
              // in Pagefind, so an earlier page that skips these passages still answers.
              passage.vector = isPublic ? packVector(values) : values;
              encoded += 1;
            }
          }
        } finally {
          await encoder?.dispose();
        }
        const write = async (relative: string, passages: SearchPassage[]) => {
          const destination = path.join(directory, relative);
          await mkdir(path.dirname(destination), { recursive: true });
          await writeFile(
            destination,
            JSON.stringify({
              version: 1,
              model: MODEL_ID,
              revision: MODEL_REVISION,
              ...(relative === searchIndexPath ? { withdrawalSources: 1 } : {}),
              passages,
            }),
          );
        };
        await write(searchIndexPath, publicPassages);
        const check = async () => {
          const file = await readFile(path.join(directory, searchIndexPath));
          // One larger file stops the whole publication, see assertWorkersAssetLimits.
          if (file.length > WORKERS_ASSET_MAX_BYTES) return TOO_LARGE;
          return (await checkSearchFile(JSON.parse(file.toString("utf8")))).fault;
        };
        const fault = await check();
        if (fault) {
          // Keyword search and the pages do not need this file, so the publication goes on.
          // Search keeps the passages of this build that it already had. The old file itself cannot stay,
          // because it can hold the text of a page that staff withdrew.
          const kept = publicPassages.flatMap((passage) => {
            const vector = baseline?.get(encoderInput(passage));
            return vector ? [{ ...passage, vector }] : [];
          });
          if (kept.length || fault === TOO_LARGE) await write(searchIndexPath, kept);
          const works = kept.length > 0 && !(await check());
          console.error(
            `${fault}. ${works ? `Search keeps ${kept.length} of ${publicPassages.length} passages.` : "Search by meaning is off."}`,
          );
        }
        if (guidePassages.length) await write("admin/docs/meaning-index.json", guidePassages);
        if (baseline) {
          console.log(
            JSON.stringify({
              event: "cms_public_build_timing",
              stage: "meaning_search_complete",
              elapsedMs: Math.round(baselineReadMs + performance.now() - started),
              reused,
              encoded,
            }),
          );
        }
      },
    },
  };
}
