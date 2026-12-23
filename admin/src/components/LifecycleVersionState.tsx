import type { ReactNode } from "react";
import { displayContentStatus, livePublishedSourceVersion } from "../lib/content-status";
import { CARD_PUBLICATION_NOTE } from "./EditorSkeleton";
import { PublishedVersionStatus } from "./PublishedVersionStatus";
import { InlineMessage } from "./ui/Primitives";
import { WorkspaceFeedback } from "./WorkspaceActions";

/** The version band: the working version and its status, then the public site state in `children`. */
export function LifecycleVersionState({
  version,
  contentVersion,
  status,
  children,
}: {
  version?: number;
  contentVersion?: number;
  status?: string;
  children: ReactNode;
}) {
  return (
    <dl className="lifecycle-version-state" aria-label="Publication status" aria-live="polite">
      <div>
        <dt>Working version</dt>
        <dd>
          {version ? (
            <>
              <span className="lifecycle-version-label">Version {contentVersion}</span> ·{" "}
            </>
          ) : (
            "Version not recorded · "
          )}
          {displayContentStatus(status)}
        </dd>
      </div>
      <div>
        <dt>Public site</dt>
        <dd>{children}</dd>
      </div>
    </dl>
  );
}

function wholeVersion(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 ? value : undefined;
}

/**
 * The version band of a record that another session is editing. The band stays where the loading
 * screen held its space, so the lock notice below it opens in place. It has no actions.
 */
export function LockedVersionBand({
  documentId,
  record,
  card,
}: {
  documentId: string;
  record: Record<string, unknown>;
  card: boolean;
}) {
  const version = wholeVersion(record.version);
  const contentVersion = wholeVersion(record.contentVersion) ?? version;
  const published = record.published as { sourceVersion?: unknown } | null | undefined;
  return (
    <WorkspaceFeedback>
      <div className="lifecycle-feedback">
        <LifecycleVersionState
          version={version}
          contentVersion={contentVersion}
          status={typeof record.status === "string" ? record.status : undefined}
        >
          {card ? (
            <InlineMessage tone="info" title={CARD_PUBLICATION_NOTE.title}>
              {CARD_PUBLICATION_NOTE.text}
            </InlineMessage>
          ) : (
            <PublishedVersionStatus
              compact
              collection="cmsPosts"
              documentId={documentId}
              liveSourceVersion={livePublishedSourceVersion(record)}
              publicBuildQueueId={typeof record.publishBuildQueueId === "string" ? record.publishBuildQueueId : null}
              publicUpdatePending={record.publishBuildPending === true}
              pendingSourceVersion={wholeVersion(published?.sourceVersion)}
              workingVersion={version}
              contentVersion={contentVersion}
            />
          )}
        </LifecycleVersionState>
      </div>
    </WorkspaceFeedback>
  );
}
