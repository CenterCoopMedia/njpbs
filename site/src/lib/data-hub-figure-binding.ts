import { hubReleaseFigure, hubReleaseProblem } from "../../../packages/content-core/src/data-hub-releases.ts";
import { createDatasetFigureResolver } from "../../../packages/content-core/src/dataset-figures.ts";
import { visibleLayoutBlocks } from "../../../packages/content-core/src/content-layout.ts";
import type { PageBlock } from "../../../packages/content-core/src/content-model.ts";
import { timedSectionIds } from "../../../packages/content-core/src/section-hide.ts";
import { isTableFigure, type DatasetPublicProjection } from "../../../packages/content-core/src/data-figure.ts";

/** The approved releases frozen with the Hub Page, one for each figure they replace. The Page blocks leave out
 * a data figure when its Hub section shows the release; otherwise, or with a hide time, that block stays as an
 * ordinary chart. */
export function hubReleaseBinding(page: {
  dataHubCompositionVersion?: 1;
  datasetFigures?: unknown;
  blocks: readonly PageBlock[];
}): { projections: DatasetPublicProjection[]; blocks: PageBlock[] } | undefined {
  if (page.dataHubCompositionVersion !== 1) return undefined;
  const resolve = createDatasetFigureResolver(page.datasetFigures);
  const visible = visibleLayoutBlocks(page.blocks);
  const timed = timedSectionIds(visible);
  const found = new Map<string, DatasetPublicProjection>();
  const replaced = new Set<string>();
  for (const block of visible) {
    // A figure with a hide time (#2305), its own or its row's, must stay its own section, which can leave the page.
    if (block.type !== "data_figure" || timed.has(block.id) || timed.has(block.layout?.rowId ?? "")) continue;
    const projection = resolve(block.id, block.data);
    if (!projection || isTableFigure(projection)) continue;
    const figure = hubReleaseFigure(projection.release);
    if (!figure || found.has(figure) || hubReleaseProblem(projection.release)) continue;
    found.set(figure, projection);
    if (visible.some((item) => item.type === "data_hub_section" && item.data.sectionId === figure))
      replaced.add(block.id);
  }
  if (!found.size) return undefined;
  return {
    projections: [...found.values()],
    blocks: !replaced.size
      ? [...page.blocks]
      : page.blocks
          .filter((item) => !replaced.has(item.id))
          .sort((a, b) => a.order - b.order)
          .map((item, order) => ({ ...item, order })),
  };
}
