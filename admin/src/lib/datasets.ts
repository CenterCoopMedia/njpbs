import type { DataFigureVersion, DatasetPublicProjection } from "../../../packages/content-core/src/data-figure";
import type { AnyDatasetRelease, DatasetRecord, DatasetRelease } from "../../../packages/content-core/src/datasets";
import { postFunction } from "./functions";

export type DatasetSummary = Omit<DatasetRecord, "workingRelease" | "workingReleaseId" | "updatedBy">;
export interface DatasetUse {
  title: string;
  publicPath?: string;
  policy: string;
}
export interface DatasetRefreshSummary {
  owners: { title: string; status: string; error: string | null }[];
  id: string;
  status: "preparing" | "pending" | "partial" | "success";
  /** Lists, search or feeds can still show the number from before this approval. An older Function does not say. */
  siteWideRunning?: boolean;
  expectedUseCount: number;
  expectedOwnerCount: number;
  verifiedOwnerCount: number;
  supersededOwnerCount: number;
  failedOwnerCount: number;
  receipt: unknown;
}
/** One approved reporting release in the list of releases to correct. */
export interface DatasetReleaseHead {
  id: string;
  label: string;
  period: DatasetRelease["period"];
  releasedOn: string;
  approvedRevision: number;
  approvedAt: string | null;
  approvedByName: string;
  changeNote: string;
}
/** The release that figures and latest downloads use comes first, then the newest release dates. */
export function latestReleaseFirst(releases: DatasetReleaseHead[], latestId?: string | null): DatasetReleaseHead[] {
  return [...releases].sort(
    (a, b) => Number(b.id === latestId) - Number(a.id === latestId) || b.releasedOn.localeCompare(a.releasedOn),
  );
}
export interface DiscardedDatasetDraft {
  version: number;
  label: string;
  period: string;
  discardedAt: string;
  discardedByName: string;
  /** Empty for a draft discarded before Boardwalk asked for a reason. */
  reason: string;
}
export interface DatasetApi {
  refresh(id: string): Promise<{ refresh: DatasetRefreshSummary | null }>;
  retry(id: string): Promise<{ refresh: DatasetRefreshSummary | null }>;
  figure(input: { id: string; version: DataFigureVersion }): Promise<DatasetPublicProjection>;
  list(cursor?: string, approvedOnly?: boolean): Promise<{ datasets: DatasetSummary[]; nextCursor: string | null }>;
  get(
    id: string,
  ): Promise<{ dataset: DatasetRecord; useCount: number; affectedUseCount?: number; uses?: DatasetUse[] }>;
  releases(
    id: string,
    cursor?: string,
  ): Promise<{
    releases: DatasetReleaseHead[];
    hasMore: boolean;
    nextCursor?: string | null;
  }>;
  /** The approved version of a release, or one of its earlier versions by revision number. */
  release(id: string, releaseId: string, revision?: number): Promise<{ release: AnyDatasetRelease }>;
  discardedDrafts(id: string, before?: number): Promise<{ drafts: DiscardedDatasetDraft[]; nextBefore: number | null }>;
  discardedDraft(id: string, draftVersion: number): Promise<{ title: string; release: AnyDatasetRelease }>;
  owners(cursor?: string): Promise<{ owners: { uid: string; name: string }[]; nextCursor: string | null }>;
  assign(input: {
    id: string;
    baseVersion: number;
    ownerUid: string;
    requestId: string;
  }): Promise<{ dataset: DatasetRecord }>;
  save(input: {
    id?: string;
    baseVersion?: number;
    title: string;
    release: AnyDatasetRelease;
    releaseId?: string;
    requestId: string;
  }): Promise<{ dataset: DatasetRecord }>;
  transition(input: {
    action: "discard" | "restore" | "review" | "approve" | "archive";
    id: string;
    baseVersion: number;
    requestId: string;
    expectedUseCount?: number;
    reason?: string;
  }): Promise<{ dataset: DatasetRecord }>;
}
export function datasetApi(getToken: () => Promise<string>): DatasetApi {
  async function request<T>(body: unknown, write = false) {
    return postFunction<T>(
      "cmsDatasets",
      await getToken(),
      body,
      {},
      { operation: write ? "content-write" : "content-list" },
    );
  }
  return {
    refresh: (id) => request({ action: "refresh", id }),
    retry: (id) => request({ action: "retry", id }, true),
    figure: (input) =>
      request<{ figure: DatasetPublicProjection }>({ action: "figure", ...input }).then((result) => result.figure),
    list: (cursor, approvedOnly = false) => request({ action: "list", approvedOnly, ...(cursor ? { cursor } : {}) }),
    get: (id) => request({ action: "get", id }),
    releases: (id, cursor) => request({ action: "releases", id, ...(cursor ? { cursor } : {}) }),
    release: (id, releaseId, revision) =>
      request({ action: "release", id, releaseId, ...(revision ? { revision } : {}) }),
    discardedDrafts: (id, before) => request({ action: "discardedDrafts", id, ...(before ? { before } : {}) }),
    discardedDraft: (id, draftVersion) => request({ action: "discardedDraft", id, draftVersion }),
    owners: (cursor) => request({ action: "owners", ...(cursor ? { cursor } : {}) }),
    assign: (input) => request({ action: "assign", ...input }, true),
    save: (input) => request({ action: "save", ...input }, true),
    transition: (input) => request(input, true),
  };
}
