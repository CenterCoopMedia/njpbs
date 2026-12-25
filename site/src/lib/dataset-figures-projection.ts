import { isDataFigureData, type DataFigureData } from "../../../packages/content-core/src/data-figure.ts";
import {
  createDatasetFigureResolver,
  isDatasetFigures,
  type DatasetFigures,
} from "../../../packages/content-core/src/dataset-figures.ts";
import type { PageBlock } from "../../../packages/content-core/src/content-model.ts";
import { visibleLayoutBlocks } from "../../../packages/content-core/src/content-layout.ts";
import { figureSelections } from "../../../packages/content-core/src/scroll-story.ts";

function isSorted(values: readonly string[]): boolean {
  return values.every((value, index) => index === 0 || values[index - 1].localeCompare(value) <= 0);
}

/** After a checked projection lost ended sections: keep only what the remaining figures use. */
export function datasetFiguresFor(
  value: DatasetFigures | undefined,
  blocks: readonly PageBlock[],
): DatasetFigures | undefined {
  if (!value) return undefined;
  const ids = new Set(
    visibleLayoutBlocks(blocks)
      .flatMap(figureSelections)
      .map((figure) => figure.id),
  );
  const figures = value.figures.filter((binding) => ids.has(binding.blockId));
  if (figures.length === value.figures.length) return value;
  if (figures.length === 0) return undefined;
  const releases = value.releases.filter((release) =>
    figures.some(
      (binding) =>
        !("withdrawn" in binding) &&
        binding.datasetId === release.datasetId &&
        binding.releaseId === release.releaseId &&
        binding.revision === release.revision &&
        binding.digest === release.digest,
    ),
  );
  return { figures, releases };
}

/** Admit one exact, public-only dependency projection for the rendered blocks. */
export function projectDatasetFigures(
  value: unknown,
  blocks: readonly PageBlock[],
  owner: string,
  { required = true }: { required?: boolean } = {},
): DatasetFigures | undefined {
  const dataBlocks = visibleLayoutBlocks(blocks)
    .flatMap(figureSelections)
    .filter((block): block is { id: string; data: DataFigureData } => isDataFigureData(block.data, true));

  if (value === undefined) {
    if (required && dataBlocks.length > 0) {
      throw new Error(`${owner} has no frozen dataset figures`);
    }
    return undefined;
  }
  if (!isDatasetFigures(value)) {
    throw new Error(`${owner} has invalid frozen dataset figures`);
  }

  const figureKeys = value.figures.map((binding) => binding.blockId);
  const releaseKeys = value.releases.map((release) => `${release.datasetId}/${release.releaseId}`);
  if (!isSorted(figureKeys) || !isSorted(releaseKeys)) {
    throw new Error(`${owner} frozen dataset figures are not normalized`);
  }

  const expected = new Map(dataBlocks.map((block) => [block.id, block.data]));
  if (
    value.figures.length !== dataBlocks.length ||
    expected.size !== dataBlocks.length ||
    value.figures.some((binding) => expected.get(binding.blockId)?.datasetId !== binding.datasetId)
  ) {
    throw new Error(`${owner} frozen dataset figures do not match its blocks`);
  }
  const resolve = createDatasetFigureResolver(value);
  for (const block of dataBlocks) {
    const binding = value.figures.find((item) => item.blockId === block.id);
    if (!binding) throw new Error(`${owner} has an unfrozen data figure`);
    if ("withdrawn" in binding) continue;
    if (block.data.version.mode === "pinned" && binding.releaseId !== block.data.version.releaseId) {
      throw new Error(`${owner} frozen dataset figure version does not match its block`);
    }
    if (!resolve(block.id, block.data)) {
      throw new Error(`${owner} frozen dataset figure cannot be resolved`);
    }
  }
  return structuredClone(value);
}
