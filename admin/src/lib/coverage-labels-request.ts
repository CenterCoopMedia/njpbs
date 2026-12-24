// The published coverage labels for the content list. Apart from functions.ts, because the check of the
// answer needs the settings rules, and the first load of Boardwalk includes functions.ts (#2229).
import { COVERAGE_LABELS_SETTINGS_ID } from "../../../packages/content-core/src/cms-settings-ids";
import {
  projectCoverageLabels,
  type CoverageLabelsBuildData,
} from "../../../packages/content-core/src/coverage-labels";
import { postFunction } from "./functions";

export async function cmsGetCoverageLabels(
  idToken: string,
  signal?: AbortSignal,
): Promise<CoverageLabelsBuildData | undefined> {
  const response = await postFunction<{ success: true; id: string; found: boolean; published?: unknown }>(
    "cmsGetCoverageLabels",
    idToken,
    { id: COVERAGE_LABELS_SETTINGS_ID },
    {},
    { signal },
  );
  if (response.success !== true || response.id !== COVERAGE_LABELS_SETTINGS_ID || typeof response.found !== "boolean")
    throw new Error("Coverage labels could not be read.");
  if (!response.found) return undefined;
  const sourceVersion =
    response.published && typeof response.published === "object" && "sourceVersion" in response.published
      ? response.published.sourceVersion
      : undefined;
  const projected = projectCoverageLabels({ version: sourceVersion, published: response.published });
  if (!projected) throw new Error("Published coverage labels are invalid.");
  return projected.data;
}
