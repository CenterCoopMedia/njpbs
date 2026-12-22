import { WorkspaceBrowseToolbar } from "./WorkspaceActions";
import { ControlSizingProvider } from "../context/ControlSizingContext";
import { useEffect, useMemo, useRef } from "react";
import type { PublicationRecheckResult } from "../lib/functions";
import type { SiteUpdateRetryResult } from "../lib/site-update-retry";
import { AsyncActionButton, Button, InlineMessage, Panel, StatusBadge } from "./ui/Primitives";
import { LoadingIndicator } from "./ui/LoadingIndicator";
import { QueueList, type QueueItem } from "./QueueList";
import "../workflow-surfaces.css";

export interface QueueSurfaceProps {
  publishItems: QueueItem[];
  publishLoading: boolean;
  publishError: string | null;
  publishRecoveryError?: string | null;
  publishRecoveryLoading?: boolean;
  /** The server's count of requests that need recovery; null while it loads or fails. */
  publishRecoveryCount?: number | null;
  onPublishRefresh: () => void;
  onCheckAgain?: (queueId: string) => Promise<PublicationRecheckResult>;
  onRetrySiteUpdate?: (queueId: string, control: HTMLButtonElement) => Promise<SiteUpdateRetryResult>;
  siteUpdateResult?: (SiteUpdateRetryResult & { focusOnAccept: boolean }) | null;
}

// The same view for live queue reads and deterministic gallery states. Authentication,
// capabilities, retries and the privileged subscription stay with QueueTab.
export function QueueSurface(props: QueueSurfaceProps) {
  return (
    <ControlSizingProvider size="standard">
      <QueueSurfaceContent {...props} />
    </ControlSizingProvider>
  );
}

function QueueSurfaceContent({
  publishItems,
  publishLoading,
  publishError,
  publishRecoveryError,
  publishRecoveryLoading = false,
  publishRecoveryCount = null,
  onPublishRefresh,
  onCheckAgain,
  onRetrySiteUpdate,
  siteUpdateResult,
}: QueueSurfaceProps) {
  const retryResult = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (siteUpdateResult?.focusOnAccept) retryResult.current?.focus();
  }, [siteUpdateResult]);
  const activePublishCount = useMemo(
    () =>
      publishItems.filter(
        (item) =>
          item.status === "reserved" ||
          item.status === "pending" ||
          item.status === "checking" ||
          item.status === "publishing",
      ).length,
    [publishItems],
  );

  return (
    <section className="queue-surface" aria-labelledby="queue-heading">
      <div className="surface-intro">
        <div>
          <h2 id="queue-heading">Publish activity</h2>
          <p>
            Latest 100 requests, active requests, and the latest failed requests and up to 100 public checks that need
            recovery. Completed jobs do not prove that every saved draft is live.
          </p>
        </div>
        <WorkspaceBrowseToolbar>
          <AsyncActionButton
            aria-label="Refresh publish activity"
            icon="refresh"
            label="Refresh"
            pending={publishLoading}
            pendingLabel="Refreshing publish activity"
            onClick={onPublishRefresh}
          />
        </WorkspaceBrowseToolbar>
      </div>

      <div className="queue-section queue-publication-section">
        {!publishLoading && !publishError ? (
          <div className="queue-section-heading">
            <div className="queue-summary-badges">
              <StatusBadge tone={activePublishCount > 0 ? "pending" : "neutral"}>
                {activePublishCount} {activePublishCount === 1 ? "active deployment" : "active deployments"}
              </StatusBadge>
              {/* The same server count as Home, above the table instead of left to be
                  found by scrolling. */}
              {publishRecoveryCount ? (
                <StatusBadge tone="failed">
                  {/* Short enough to stay beside the first badge on a phone. */}
                  {publishRecoveryCount} {publishRecoveryCount === 1 ? "needs recovery" : "need recovery"}
                </StatusBadge>
              ) : publishRecoveryLoading ? (
                <span role="status">
                  <StatusBadge tone="neutral">Checking recovery requests</StatusBadge>
                </span>
              ) : null}
            </div>
          </div>
        ) : null}

        {publishLoading ? (
          <Panel className="loading-panel">
            <LoadingIndicator
              label="Loading publish activity"
              stages={["Subscribing to the publish queue in Firestore", "Reading each job's stage and outcome"]}
            />
          </Panel>
        ) : null}
        {publishError ? (
          <InlineMessage tone="error" title="Publish activity could not be loaded">
            <span>{publishError} No deployment requests were changed.</span>
            <Button onClick={onPublishRefresh}>Try loading publish activity again</Button>
          </InlineMessage>
        ) : null}
        {!publishLoading && !publishError && publishRecoveryError ? (
          <InlineMessage
            className="queue-recovery-warning"
            tone="warning"
            title="Some recovery requests could not be loaded"
          >
            <span>{publishRecoveryError}</span>
            <Button size="comfortable" onClick={onPublishRefresh}>
              Retry recovery checks
            </Button>
          </InlineMessage>
        ) : null}
        {siteUpdateResult ? (
          <div ref={retryResult} tabIndex={-1} role="status">
            <InlineMessage tone="success">{siteUpdateResult.message}</InlineMessage>
          </div>
        ) : null}
        {!publishLoading && !publishError ? (
          <QueueList items={publishItems} onCheckAgain={onCheckAgain} onRetrySiteUpdate={onRetrySiteUpdate} />
        ) : null}
      </div>

      {publishLoading ? null : (
        <InlineMessage className="queue-boundary-notice" title="Check live versions on the content record">
          Confirm the exact public version on the content record before you say that a saved version is live.
        </InlineMessage>
      )}
    </section>
  );
}
