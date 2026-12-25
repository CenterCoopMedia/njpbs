import type { ComponentProps, ReactNode, Ref } from "react";
import { MediaToolbar } from "../components/media/MediaToolbar";
import { MediaPaging, type MediaPagingProps } from "../components/media/MediaPaging";
import { DropOverlay } from "../components/media/DropOverlay";
import { MediaGrid, type MediaGridProps } from "../components/media/MediaGrid";
import { MediaRowHeader, type MediaRowHeaderProps } from "../components/media/MediaRow";
import { LoadingIndicator } from "../components/ui/LoadingIndicator";
import { Button, EmptyState, InlineMessage } from "../components/ui/Primitives";
import type { SourceMediaAssetSummary, SourceMediaPage } from "../lib/source-media";

interface SourceMediaLibraryBrowseProps {
  label: string;
  description: string;
  toolbar: ComponentProps<typeof MediaToolbar>;
  /** The links to the other tabs' matches for an active search, shown under the search box. */
  searchAll?: ReactNode;
  /** Receives the element after the "No videos found" message, where `searchAll` lists other matches. */
  emptyResultsRef?: Ref<HTMLDivElement>;
  searchError: string;
  linkError: string;
  onRetryLink?: () => void;
  /** The list's download note or failures (useMediaDownloads). */
  downloadNotice: ReactNode;
  related: ReactNode;
  favoriteError: string;
  onRetryFavorites?: () => void;
  favoriteRetryDisabled: boolean;
  sizeSortFallback: boolean;
  selectionStatus: string;
  viewerAnnouncement: string;
  resultSummaryRef: Ref<HTMLParagraphElement>;
  resultQualifier: string;
  loading: boolean;
  error: string;
  onRetry: () => void;
  retryLabel?: string;
  page: SourceMediaPage | undefined;
  filtered: boolean;
  drop: Omit<ComponentProps<typeof DropOverlay>, "children">;
  grid: Omit<MediaGridProps<SourceMediaAssetSummary>, "header" | "items">;
  rowHeader: MediaRowHeaderProps;
  paging: MediaPagingProps | null;
  bulkOpen: boolean;
  bulkNotice: ReactNode;
  bulkInspector: ReactNode;
  bulkBar: ReactNode;
}

function videoCount(total: number | null, onPage: number) {
  const count = total ?? onPage;
  return `${count} ${count === 1 ? "video" : "videos"}${total === null ? " on this page" : ""}`;
}

export function SourceMediaLibraryBrowse({
  label,
  description,
  toolbar,
  searchAll,
  emptyResultsRef,
  searchError,
  linkError,
  onRetryLink,
  downloadNotice,
  related,
  favoriteError,
  onRetryFavorites,
  favoriteRetryDisabled,
  sizeSortFallback,
  selectionStatus,
  viewerAnnouncement,
  resultSummaryRef,
  resultQualifier,
  loading,
  error,
  onRetry,
  retryLabel = "Try again",
  page,
  filtered,
  drop,
  grid,
  rowHeader,
  paging,
  bulkOpen,
  bulkNotice,
  bulkInspector,
  bulkBar,
}: SourceMediaLibraryBrowseProps) {
  const resultSummary =
    page && !loading && !error ? `${videoCount(page.total, page.records.length)}${resultQualifier}` : undefined;
  return (
    <>
      <header className="surface-intro">
        <div>
          <h2 id="video-library-title" tabIndex={-1}>
            {label}
          </h2>
          <p>{description}</p>
        </div>
      </header>
      <div className="source-media-library-layout">
        <div className="source-media-library-main">
          <MediaToolbar {...toolbar} />
          {searchAll}
          {searchError ? <p role="alert">{searchError}</p> : null}
          {linkError ? (
            <InlineMessage tone="warning" title="Media link">
              {linkError}
              {onRetryLink ? <Button onClick={onRetryLink}>Try again</Button> : null}
            </InlineMessage>
          ) : null}
          {downloadNotice}
          {related}
          {favoriteError ? (
            <InlineMessage tone="error" title="Favorites need attention">
              <span>{favoriteError}</span>
              {onRetryFavorites ? (
                <Button disabled={favoriteRetryDisabled} onClick={onRetryFavorites}>
                  Try again
                </Button>
              ) : null}
            </InlineMessage>
          ) : null}
          {bulkNotice}
          {sizeSortFallback ? (
            <InlineMessage tone="info" role="status" title="File-size sorting is getting ready">
              Videos are shown by most recent update. Try file-size sorting again later.
            </InlineMessage>
          ) : null}
          <p className="sr-only" role="status">
            {selectionStatus}
          </p>
          <p className="sr-only" role="status">
            {viewerAnnouncement}
          </p>
          <p
            className="source-video-result-summary"
            ref={resultSummary ? resultSummaryRef : undefined}
            role="status"
            tabIndex={resultSummary ? -1 : undefined}
          >
            {resultSummary}
          </p>
          <DropOverlay {...drop}>
            <div className="source-video-results" data-bulk-open={bulkOpen || undefined}>
              {loading ? (
                <LoadingIndicator label="Loading videos" />
              ) : error ? (
                <InlineMessage tone="error" title="Video library unavailable">
                  {error}
                  <Button onClick={onRetry}>{retryLabel}</Button>
                </InlineMessage>
              ) : (
                page && (
                  <>
                    {page.records.length > 0 || grid.leading ? (
                      <MediaGrid {...grid} items={page.records} header={<MediaRowHeader {...rowHeader} />} />
                    ) : null}
                    {page.records.length === 0 ? (
                      page.hasMore ? (
                        <EmptyState title="Search continues" description="Choose Next to check more videos." />
                      ) : (
                        <EmptyState
                          title="No videos found"
                          description={
                            filtered
                              ? "Try a different name or clear the filters."
                              : "Videos will appear here after they are added to this library."
                          }
                        />
                      )
                    ) : null}
                  </>
                )
              )}
              {paging ? <MediaPaging {...paging} /> : null}
              {!loading && !error && page?.records.length === 0 && !page.hasMore ? <div ref={emptyResultsRef} /> : null}
              {/* The bar floats at the bottom of the results while something is selected, as on the
                images page, so selecting never moves the grid under the pointer. */}
              {bulkInspector}
              {bulkBar}
            </div>
          </DropOverlay>
        </div>
      </div>
    </>
  );
}
