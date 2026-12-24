import { useRef } from "react";
import { MediaResultBar } from "../components/media/MediaResultBar";
import { MediaGrid, type MediaGridProps } from "../components/media/MediaGrid";
import { MediaRowHeader, type MediaRowHeaderProps } from "../components/media/MediaRow";
import { Spinner } from "../components/ui/LoadingIndicator";
import { Button, EmptyState } from "../components/ui/Primitives";
import type { ListMediaResponse, MediaAssetSummary } from "../lib/functions";
import { LIST_PAGE_START } from "../lib/list-page-start";
import { mediaEmptyMessage } from "../lib/media-filters";
import { MediaLoading } from "./MediaRouteLoading";

interface MediaLibraryResultsProps {
  result: ListMediaResponse | null;
  loading: boolean;
  requestPending: boolean;
  /** The search text of the result on screen. */
  resultQuery: string;
  filterLabels: readonly string[];
  clearFilters: () => void;
  grid: Omit<MediaGridProps<MediaAssetSummary>, "items" | "header">;
  rowHeader: MediaRowHeaderProps;
  /** The place of the page's first item in the list, and the size of a full page. */
  pageStart: number;
  pageSize: number;
  /** Every file in the list without a search or filter, when known. */
  libraryTotal?: number;
  onFirstCursorPage: () => void;
  onPreviousCursorPage: () => void;
  onNextCursorPage: (cursor: string) => void;
  onPage: (page: number) => void;
}

export function MediaLibraryResults({
  result,
  loading,
  requestPending,
  resultQuery,
  filterLabels,
  clearFilters,
  grid,
  rowHeader,
  pageStart,
  pageSize,
  libraryTotal,
  onFirstCursorPage,
  onPreviousCursorPage,
  onNextCursorPage,
  onPage,
}: MediaLibraryResultsProps) {
  const pageStartRef = useRef<HTMLParagraphElement>(null);
  const resultKeyword = Boolean(resultQuery.trim());
  const empty = mediaEmptyMessage({ q: resultQuery, filterCount: filterLabels.length, plural: "media" });
  return (
    <>
      {requestPending && result ? (
        // Visual only: the result status below the grid announces the refresh.
        <div className="media-results-updating" aria-hidden="true">
          <Spinner size="xs" />
          <span>Updating results</span>
        </div>
      ) : null}
      {loading ? <MediaLoading /> : null}
      {result ? (
        <>
          <p {...LIST_PAGE_START} ref={pageStartRef}>
            {grid.label}, page {result.page}
          </p>
          {result.records.length > 0 || grid.leading ? (
            <MediaGrid {...grid} items={result.records} header={<MediaRowHeader {...rowHeader} />} />
          ) : null}
          {result.records.length > 0 ? null : result.paging === "cursor" && result.nextCursor ? (
            <EmptyState title="Search continues" description="Choose Next to check more items." />
          ) : result.paging === "cursor" && (result.page > 1 || (result.total ?? 0) > 0) ? (
            <EmptyState title="No matches on this page" description="Return to a previous page." />
          ) : (
            <EmptyState
              title={empty.title}
              description={empty.description}
              action={empty.clearLabel ? <Button onClick={clearFilters}>{empty.clearLabel}</Button> : undefined}
            />
          )}

          {result.paging === "cursor" ? (
            <MediaResultBar
              filterLabels={filterLabels}
              keyword={resultKeyword}
              page={result.page}
              pageCount={null}
              paging="cursor"
              refreshing={requestPending}
              pageStartRef={pageStartRef}
              label={grid.label}
              items={{
                start: pageStart,
                shown: result.records.length,
                pageSize,
                total: result.total ?? (resultKeyword || filterLabels.length > 0 ? null : libraryTotal),
              }}
              isLastPage={!result.nextCursor}
              onFirst={onFirstCursorPage}
              onPrevious={onPreviousCursorPage}
              onNext={() => {
                if (result.nextCursor) onNextCursorPage(result.nextCursor);
              }}
            />
          ) : (
            <MediaResultBar
              filterLabels={filterLabels}
              keyword={resultKeyword}
              page={result.page}
              pageCount={result.pageCount}
              refreshing={requestPending}
              pageStartRef={pageStartRef}
              total={result.total}
              onPage={onPage}
            />
          )}
        </>
      ) : null}
    </>
  );
}
