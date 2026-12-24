import type { ElectionResultsData } from "../../../packages/content-core/src/election-results";
import hub from "./election-results-hub.json";

/** The recorded hub races after every AP race call, stored as final. */
export function finalResults(): ElectionResultsData {
  const data = structuredClone(hub.data) as ElectionResultsData;
  return {
    final: true,
    races: data.races.map((race) => ({
      ...race,
      status: "called",
      sourceKind: "ap",
      sourceLabel: "The Associated Press",
      asOf: "2026-11-16T23:38:00Z",
      calledCandidateId: race.candidates[0].id,
      apCallUrl: "https://apnews.com/hub/election-2026",
      candidates: race.candidates.map((candidate, index) => ({
        ...candidate,
        votes: index === 0 ? 100 : 0,
        share: index === 0 ? 100 : 0,
      })),
    })),
  };
}
