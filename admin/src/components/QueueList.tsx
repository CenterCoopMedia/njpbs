import { Fragment, useState } from "react";
import { Link } from "react-router";
import { ActionControl } from "./ui/ActionControl";
import { SkeletonText } from "./ui/Skeleton";
import { EmptyState, StatusBadge, TableFrame, type StatusTone } from "./ui/Primitives";
import { contentStatusTone, displayContentStatus } from "../lib/content-status";
import type { PublicationRecheckResult } from "../lib/functions";
import { PublicationRecheckAction } from "./PublicationRecheckAction";
import { SiteUpdateRetryAction } from "./SiteUpdateRetryAction";
import type { SiteUpdateRetryResult } from "../lib/site-update-retry";
import { editRecordPath } from "../lib/routes";
import {
  publishedAt,
  publishedBy,
  publishedItem,
  titleTarget,
  type PublishedTitles,
} from "../lib/publish-activity-titles";

export interface QueueItem {
  id: string;
  status?: string | null;
  triggeredBy?: string | null;
  triggeredById?: string | null;
  changes?: unknown;
  timestamp?: Date | null;
  completedAt?: Date | null;
  error?: string | null;
  transport?: string | null;
  proofRecovery?: boolean;
  automaticSiteUpdate?: boolean;
  contextRetry?: boolean;
  proofExhausted?: boolean;
  contextRecheck?: boolean;
  contextCheckDueAt?: number;
  recheckMessage?: string;
  recheckOutcome?: string;
}

interface QueueChangeDetail {
  targetId: string | null;
  sourceVersion: number | null;
  operation: string | null;
}

function normalizedStatus(status: string | null | undefined): string {
  return status?.trim().toLowerCase() || "unknown";
}

function publicationStatusLabel(status: string, automaticSiteUpdate = false): string {
  switch (status) {
    case "success":
      return "Completed";
    case "public_unconfirmed":
      return "Needs confirmation";
    case "not_recorded":
      return "Not checked on the site yet";
    case "pending":
      return automaticSiteUpdate ? "Site update queued" : "Queued";
    case "failed":
      return automaticSiteUpdate ? "Site update failed" : displayContentStatus(status);
    default:
      return displayContentStatus(status);
  }
}

function publicationStatusTone(status: string): StatusTone {
  if (status === "superseded") return "cancelled";
  if (status === "checking") return "publishing";
  return contentStatusTone(status);
}

function publicationStatusClass(status: string): string {
  const suffix = status.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return `publication-status-${suffix || "unknown"}`;
}

function nonemptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function queueChangeDetail(entry: unknown): QueueChangeDetail {
  if (typeof entry === "string") {
    return { targetId: /^cms[A-Z][^/]*\//.test(entry) ? entry : null, sourceVersion: null, operation: null };
  }
  const value = (entry && typeof entry === "object" && !Array.isArray(entry) ? entry : {}) as Record<string, unknown>;
  const collection = nonemptyString(value.collection);
  const id = nonemptyString(value.id);
  return {
    targetId: collection && id ? `${collection}/${id}` : id,
    sourceVersion:
      Number.isSafeInteger(value.sourceVersion) && Number(value.sourceVersion) > 0 ? Number(value.sourceVersion) : null,
    operation: nonemptyString(value.operation),
  };
}

function queueChangeDetails(changes: unknown): QueueChangeDetail[] {
  if (Array.isArray(changes)) return changes.map(queueChangeDetail);
  if (changes === null || changes === undefined) return [];
  return [queueChangeDetail(changes)];
}

/** The first record by its title, its kind below it, and how many more went out with it. */
function PublishedItemCell({ changes, titles }: { changes: unknown; titles: PublishedTitles | undefined }) {
  const all = Array.isArray(changes) ? changes : changes === null || changes === undefined ? [] : [changes];
  if (all.length === 0) return <span className="publication-item-name">Site update</span>;
  const item = publishedItem(all[0], titles);
  const more = all.length > 1 ? `and ${all.length - 1} more` : "";
  return (
    <div className={titleTarget(all[0]) ? "publication-item publication-item-titled" : "publication-item"}>
      {item.loading ? (
        <SkeletonText width="60%" />
      ) : item.path ? (
        <Link className="publication-item-name" to={item.path} title={item.name}>
          {item.name}
        </Link>
      ) : (
        <span className="publication-item-name" title={item.name}>
          {item.name}
        </span>
      )}
      <span className="publication-item-kind">{[item.kind, more].filter(Boolean).join(", ")}</span>
    </div>
  );
}

function exactTimestamp(timestamp: Date | null | undefined): string {
  return timestamp && !Number.isNaN(timestamp.getTime()) ? timestamp.toISOString() : "Unavailable";
}

function QueueJobDetails({
  item,
  status,
  titles,
}: {
  item: QueueItem;
  status: string;
  titles: PublishedTitles | undefined;
}) {
  const changes = queueChangeDetails(item.changes).map((change, index) => {
    const published = publishedItem(Array.isArray(item.changes) ? item.changes[index] : item.changes, titles);
    return { ...change, name: published.name || published.kind };
  });
  return (
    <div className="publication-job-detail-content">
      <dl className="publication-job-metadata">
        <div>
          <dt>Job ID</dt>
          <dd>
            <code>{item.id}</code>
          </dd>
        </div>
        <div>
          <dt>Status code</dt>
          <dd>
            <code>{status}</code>
          </dd>
        </div>
        <div>
          <dt>Submitted at</dt>
          <dd>
            <code>{exactTimestamp(item.timestamp)}</code>
          </dd>
        </div>
        {item.completedAt ? (
          <div>
            <dt>Completed at</dt>
            <dd>
              <code>{exactTimestamp(item.completedAt)}</code>
            </dd>
          </div>
        ) : null}
        {item.transport ? (
          <div>
            <dt>Transport</dt>
            <dd>
              <code>{item.transport}</code>
            </dd>
          </div>
        ) : null}
        {item.triggeredById && item.triggeredById !== item.triggeredBy ? (
          <div>
            <dt>Requester ID</dt>
            <dd>
              <code>{item.triggeredById}</code>
            </dd>
          </div>
        ) : null}
      </dl>
      {item.error ? (
        <p className="publication-job-error">
          <strong>
            {item.automaticSiteUpdate || item.status === "cancelled" ? "Update outcome" : "Recorded error"}
          </strong>
          <span>{item.error}</span>
        </p>
      ) : null}
      {changes.length > 0 ? (
        <section aria-label="Recorded publication changes">
          <h3>Recorded changes</h3>
          <ol className="publication-change-list">
            {changes.map((change, index) => (
              <li key={`${change.targetId ?? change.name}-${index}`}>
                <strong>{change.name}</strong>
                {change.targetId && change.targetId !== change.name ? (
                  <span>
                    <code>{change.targetId}</code>
                  </span>
                ) : null}
                {change.sourceVersion ? <span>Source version {change.sourceVersion}</span> : null}
                {change.operation ? <span>Operation: {change.operation}</span> : null}
              </li>
            ))}
          </ol>
        </section>
      ) : null}
    </div>
  );
}

export function QueueList({
  items,
  titles,
  onCheckAgain,
  onRetrySiteUpdate,
}: {
  items: QueueItem[];
  titles?: PublishedTitles;
  onCheckAgain?: (queueId: string) => Promise<PublicationRecheckResult>;
  onRetrySiteUpdate?: (queueId: string, control: HTMLButtonElement) => Promise<SiteUpdateRetryResult>;
}) {
  const [expandedJobs, setExpandedJobs] = useState<ReadonlySet<string>>(new Set());
  if (items.length === 0) {
    return (
      <EmptyState
        title="No deployment requests yet."
        description="Publication jobs appear here after a publish or removal request succeeds."
      />
    );
  }

  return (
    <TableFrame className="publication-table-frame">
      <table className="data-table browse-table queue-table" aria-label="Publish activity">
        <thead>
          <tr>
            <th>Published item</th>
            <th>Result</th>
            <th>Person</th>
            <th>Time</th>
            <th>Details</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => {
            const status = normalizedStatus(item.status);
            const person = publishedBy(item, titles);
            const submittedAt = exactTimestamp(item.timestamp);
            const expanded = expandedJobs.has(item.id);
            const detailsId = `publication-details-${item.id}`;
            const detailRecheck = ["page-no-build-v1", "post-no-build-v1"].includes(item.transport ?? "");
            const supported = detailRecheck || item.contextRecheck === true;
            // A site update without a recorded public check can be checked, but it
            // is not recovery work (#790).
            const checkable = status === "not_recorded";
            const recoverable =
              ["failed", "public_unconfirmed"].includes(status) ||
              item.proofRecovery === true ||
              (item.contextRecheck === true && status === "superseded" && !item.recheckOutcome);
            const change = Array.isArray(item.changes) ? item.changes[0] : null;
            const recordPath =
              detailRecheck && typeof change?.id === "string"
                ? item.transport === "page-no-build-v1"
                  ? `/content/pages/${encodeURIComponent(change.id)}/edit`
                  : editRecordPath("post", change.id)
                : null;
            return (
              <Fragment key={item.id}>
                <tr data-testid="queue-item" data-expanded={expanded ? "true" : "false"}>
                  <td data-label="Published item" className="content-title">
                    <PublishedItemCell changes={item.changes} titles={titles} />
                  </td>
                  <td data-label="Result">
                    <StatusBadge
                      className={publicationStatusClass(status)}
                      tone={item.proofRecovery ? "failed" : publicationStatusTone(status)}
                    >
                      {item.proofRecovery
                        ? "Public check failed"
                        : publicationStatusLabel(status, item.automaticSiteUpdate)}
                    </StatusBadge>
                    {onCheckAgain && supported && (recoverable || checkable || item.recheckMessage) ? (
                      <PublicationRecheckAction
                        onCheck={() => onCheckAgain(item.id)}
                        available={recoverable || checkable}
                        recordedResult={
                          item.recheckMessage
                            ? { message: item.recheckMessage, failed: item.recheckOutcome === "failed" }
                            : undefined
                        }
                      />
                    ) : null}
                    {onCheckAgain && recoverable && recordPath ? (
                      <a className="publication-recheck-record" href={recordPath}>
                        Open record
                      </a>
                    ) : null}
                    {["failed", "public_unconfirmed"].includes(status) && !supported && !item.contextRetry ? (
                      <span className="published-version-note">
                        {item.automaticSiteUpdate
                          ? item.error
                          : "This publication cannot be checked here. Open the record to retry publication."}
                      </span>
                    ) : null}
                    {item.contextRetry && onRetrySiteUpdate ? (
                      <SiteUpdateRetryAction
                        available={status === "failed"}
                        onRetry={(control) => onRetrySiteUpdate(item.id, control)}
                      />
                    ) : null}
                  </td>
                  <td data-label="Person" className="queue-requester">
                    {person.loading ? (
                      <SkeletonText width="70%" />
                    ) : (
                      <span className="publication-person" title={person.name}>
                        {person.name}
                      </span>
                    )}
                  </td>
                  <td data-label="Time">
                    <time
                      dateTime={submittedAt === "Unavailable" ? undefined : submittedAt}
                      title={item.timestamp?.toLocaleString()}
                    >
                      {publishedAt(item.timestamp)}
                    </time>
                  </td>
                  <td data-label="Details">
                    <ActionControl
                      action={expanded ? "collapse" : "expand"}
                      size="compact"
                      label="Details"
                      contextLabel={`Publication job ${item.id}`}
                      type="button"
                      className="publication-details-toggle"
                      aria-expanded={expanded}
                      aria-controls={detailsId}
                      onClick={() =>
                        setExpandedJobs((current) => {
                          const next = new Set(current);
                          if (next.has(item.id)) next.delete(item.id);
                          else next.add(item.id);
                          return next;
                        })
                      }
                    />
                  </td>
                </tr>
                <tr className="publication-details-row" id={detailsId} hidden={!expanded}>
                  <td colSpan={5}>
                    <QueueJobDetails item={item} status={status} titles={titles} />
                  </td>
                </tr>
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </TableFrame>
  );
}
