import { Window } from "happy-dom";
import { dataHubPageEnabled } from "./build-target";
import reader from "../data/njpbs-data-hub-v16.html?raw";
import { hubMetricOn, type HubScheduledChange } from "../../../packages/content-core/src/data-hub-schedule";
import tokens from "../styles/design-tokens.css?raw";

// Load the reader function without the call that mounts the browser interface.
const script = reader.match(/<script>([\s\S]*?)\(\);\s*<\/script>/i)![1];

type Snapshot = { asOf: string; metrics: { id: string; status: string; value: number | null; sourceUrl: string; editorialOverride?: boolean; scheduled?: HubScheduledChange }[] };
type EmbedRenderer = (snapshot: Snapshot) => (metric: Snapshot["metrics"][number], view: "chart" | "number") => string;
export type FigureEmbedPage = { id: string; snapshot: string | undefined; html: string };
const snapshots = import.meta.glob<Snapshot>("../data/data-hub-revisions/*.json", { eager: true, import: "default" });

function renderSnapshot(createRenderer: EmbedRenderer, snapshot: Snapshot, revision?: string): FigureEmbedPage[] {
  const render = createRenderer(snapshot);
  const pages: FigureEmbedPage[] = [];
  for (const metric of snapshot.metrics) {
    if (metric.status !== "verified" || !Number.isFinite(metric.value) || metric.editorialOverride) continue;
    for (const view of ["chart", "number"] as const) {
      const html = render(metric, view);
      if (!html || /<script\b|<iframe\b/i.test(html)) throw new Error(`Data Hub embed must be script-free: ${metric.id}`);
      const path = revision ? `${revision}/${view}` : view === "number" ? "number" : undefined;
      pages.push({ id: metric.id, snapshot: path, html });
    }
  }
  return pages;
}

let pages: Promise<FigureEmbedPage[]> | undefined;
export function dataHubEmbedPages(env: Record<string, string | undefined>): Promise<FigureEmbedPage[]> {
  if (!dataHubPageEnabled(env)) return Promise.resolve([]);
  return pages ??= (async () => {
    const current: Snapshot = JSON.parse(reader.match(/<script id="source-data" type="application\/json">([\s\S]*?)<\/script>/i)![1]);
    const published = snapshots[`../data/data-hub-revisions/${current.asOf}.json`];
    if (JSON.stringify(published) !== JSON.stringify(current)) {
      throw new Error("Save the updated Data Hub source under a new snapshot date before publishing embed code.");
    }
    const window = new Window({ settings: {
      disableIframePageLoading: true, disableCSSFileLoading: true, disableJavaScriptFileLoading: true,
    } });
    try {
      window.document.head.innerHTML = `<style>${tokens}</style>`;
      const createRenderer = window.eval(script) as EmbedRenderer;
      const latest = renderSnapshot(createRenderer, current);
      const result = [...latest];
      for (const [path, snapshot] of Object.entries(snapshots).sort(([left], [right]) => left.localeCompare(right))) {
        const revision = path.split("/").at(-1)!.slice(0, -5);
        if (snapshot === published) {
          result.push(...latest.map(page => ({ ...page, snapshot: `${revision}/${page.snapshot ?? "chart"}` })));
        } else {
          result.push(...renderSnapshot(createRenderer, snapshot, revision));
        }
      }
      // An announced value gets its own dated page, which the Worker serves from its first day. Saved snapshots
      // keep that page after the source moves on; the newest snapshot that names the day supplies it.
      for (const [, snapshot] of Object.entries(snapshots).sort(([left], [right]) => right.localeCompare(left))) {
        for (const metric of snapshot.metrics) {
          const day = metric.scheduled?.effectiveOn;
          if (!day || result.some(page => page.id === metric.id && page.snapshot === `${day}/chart`)) continue;
          result.push(...renderSnapshot(createRenderer, { ...snapshot, asOf: day, metrics: [hubMetricOn(metric, day)] }, day));
        }
      }
      return result;
    } finally {
      await window.happyDOM.close();
    }
  })();
}
