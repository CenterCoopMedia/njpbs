import type { ReactNode } from "react";
import { usePublicationMetadata } from "../context/PublicContentStatusContext";
import { displayContentStatus, livePublishedSourceVersion } from "../lib/content-status";
import type { ContentPublicationMetadata } from "../lib/functions";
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

/** The public state of a sponsor or newsletter card. `children` is an action such as a retry. */
export function CardPublicationStatus({
  receipt,
  children,
}: {
  receipt: ContentPublicationMetadata["libraryCardPublication"];
  children?: ReactNode;
}) {
  return (
    <InlineMessage
      tone={receipt?.warning ? "warning" : "info"}
      title={
        receipt?.status === "success"
          ? receipt.withdrawal
            ? "Card removed"
            : "Card update confirmed"
          : receipt
            ? "Card update pending"
            : CARD_PUBLICATION_NOTE.title
      }
    >
      {receipt?.warning ??
        (receipt?.status === "success"
          ? "The public card update is confirmed."
          : receipt
            ? "The saved card update is waiting for public confirmation."
            : CARD_PUBLICATION_NOTE.text)}
      {children}
    </InlineMessage>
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
  const loadedVersion = wholeVersion(record.version);
  const metadata = usePublicationMetadata("cmsPosts", documentId, loadedVersion)?.data;
  // The lock holder can save after this tab loaded the record. Both halves then use the newer save.
  const newer = metadata && (metadata.workingVersion ?? 0) > (loadedVersion ?? 0) ? metadata : null;
  const version = newer?.workingVersion ?? loadedVersion;
  const contentVersion = wholeVersion(newer ? newer.contentVersion : record.contentVersion) ?? version;
  const status = newer?.workingStatus ?? record.status;
  const published = record.published as { sourceVersion?: unknown } | null | undefined;
  return (
    <WorkspaceFeedback>
      <div className="lifecycle-feedback">
        <LifecycleVersionState
          version={version}
          contentVersion={contentVersion}
          status={typeof status === "string" ? status : undefined}
        >
          {card ? (
            <CardPublicationStatus receipt={metadata?.libraryCardPublication} />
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
