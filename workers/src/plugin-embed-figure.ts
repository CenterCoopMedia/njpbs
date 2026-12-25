/** The page that Boardwalk draws at the address of a plugin embed when the plugin's own page is away. */
import { renderDatasetChart } from "../../packages/content-core/src/data-figure-render";
import type { DatasetPublicProjection } from "../../packages/content-core/src/data-figure";
import { escapeHtml } from "../../packages/content-core/src/safe-href";

const STYLE = `html{color-scheme:light}body{margin:0;padding:12px;background:#fff;color:#1c1c1c;font:16px/1.4 system-ui,sans-serif}
h1{margin:0;font-size:1rem}p{margin:0}summary{width:fit-content;min-height:24px;margin-top:8px;cursor:pointer;font-weight:700}
summary:focus-visible,.cms-data-figure__table-scroll:focus-visible{outline:3px solid #0b5cad;outline-offset:2px}
.cms-data-figure__table-scroll{overflow-x:auto}table{border-collapse:collapse}caption{padding:8px 0;font-weight:700;text-align:left}
th,td{padding:4px 12px 4px 0;text-align:left;vertical-align:top}.cms-data-figure__scroll-cue{display:none}
.cms-data-figure__unit,.cms-data-figure__value-axis,.cms-data-figure__axis-labels{font-size:.875rem;font-weight:700}
.cms-data-figure__plot{display:grid;grid-template-columns:fit-content(6rem) minmax(0,1fr);gap:8px;margin-top:8px}
.cms-data-figure__plot svg{display:block;width:100%;height:clamp(5rem,calc(100vh - 11.5rem),24rem);overflow:visible}
.cms-data-figure__value-axis{display:grid;grid-template-rows:7.5% 78.75% 13.75%;text-align:right}
.cms-data-figure__value-axis>span{align-self:start;grid-row:2;transform:translateY(-50%)}
.cms-data-figure__value-axis>span+span,.cms-data-figure__value-axis--baseline>span{grid-row:3}
.cms-data-figure__value-axis--single{grid-template-rows:46.875% 53.125%}
.cms-data-figure__axis-labels{display:flex;justify-content:space-between;grid-column:2;padding-inline:5.6% 2.4%}
.cms-data-figure__numbers dl{display:flex;flex-wrap:wrap;gap:8px 32px;margin:12px 0 4px}
.cms-data-figure__numbers dd{margin:0;font-size:1.5rem;font-weight:700}
.cms-data-figure__axis{fill:none;stroke:#595959;stroke-width:2;vector-effect:non-scaling-stroke}
.cms-data-figure__series{fill:none;stroke:#0b5cad;stroke-width:4;stroke-linecap:round;stroke-linejoin:round;vector-effect:non-scaling-stroke}
.cms-data-figure__point{fill:none;stroke:#1c1c1c;stroke-width:8;stroke-linecap:round;vector-effect:non-scaling-stroke}
.cms-data-figure__sr-only,.cms-data-figure__chart-text{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}`;

export const page = (title: string, body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body>${body}</body></html>`;

/** The approved data as Boardwalk draws it, with no file of the plugin. */
export function pluginEmbedFigure(projection: DatasetPublicProjection): string {
  const { label } = projection.release;
  return page(label, `<h1>${escapeHtml(label)}</h1>${renderDatasetChart(projection)}`);
}
