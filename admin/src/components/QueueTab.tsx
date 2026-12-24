import {
  collection,
  documentId,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  where,
  type DocumentData,
} from "firebase/firestore";
import { useEffect, useRef, useState } from "react";
import { useAuth } from "../context/AuthContext";
import { canManageSettings, canPublishContent } from "../lib/access";
import { retrySiteUpdate } from "../lib/site-update-retry";
import type { SiteUpdateRetryResult } from "../lib/site-update-retry";
import { cmsRecheckPublication } from "../lib/functions";
import { loadPublishActivitySummary, type PublishActivitySummary } from "../lib/publish-activity";
import { db } from "../lib/firebase";
import { useShell } from "../routes/ShellContext";
import { usePublishedTitles } from "../lib/publish-activity-titles";
import type { QueueItem } from "./QueueList";
import { QueueSurface } from "./QueueSurface";
import { PUBLISH_ATTENTION_LIMIT, PUBLISH_HISTORY_LIMIT, PUBLISH_RECOVERY_LIMIT } from "../lib/listener-limits";

function valueToDate(value: unknown): Date | null {
  if (value instanceof Date) return value;
  if (value && typeof value === "object" && "toDate" in value && typeof value.toDate === "function") {
    return value.toDate();
  }
  if (typeof value === "number" || typeof value === "string") {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  return null;
}

const WHOLE_SITE = { kind: "site" };

function queueItemFromDoc(id: string, data: DocumentData, settingsAccess: boolean): QueueItem {
  const legacyContext = data.transport === "public-context-no-build-v1";
  const automaticContext =
    legacyContext &&
    !data.settingsPublication &&
    !data.libraryCardPublication &&
    !data.recordPublication &&
    Array.isArray(data.changes) &&
    data.changes.length === 0;
  const requesterId = typeof data.triggeredBy === "string" && data.triggeredBy.trim() ? data.triggeredBy : null;
  const requesterEmail =
    typeof data.triggeredByEmail === "string" && data.triggeredByEmail.trim() ? data.triggeredByEmail : null;
  const contextRecheck =
    /^[A-Za-z0-9]{20}$/.test(id) &&
    legacyContext &&
    Boolean(
      data.recordPublication ||
      data.libraryCardPublication ||
      (settingsAccess && (automaticContext || data.settingsPublication)),
    );
  let status = typeof data.status === "string" ? data.status : "unknown";
  let check = data.lastPublicCheck;
  let contextCheckDueAt: number | undefined;
  if (legacyContext) {
    if (check?.queueStatus !== status || check?.alertEpoch !== (data.alertEpoch ?? null)) check = undefined;
    if (check?.outcome === "confirmed_late") status = "success";
    else if (check?.outcome === "superseded") status = "superseded";
    else if (legacyContext && status === "success") {
      const identity = data.recordPublication ?? data.settingsPublication ?? data.libraryCardPublication;
      const consumers = data.recordPublication ? ["pages", "home", "posts", "record"] : ["pages", "home", "posts"];
      const missingProof =
        identity &&
        consumers.some((name) => {
          const proof = data.consumerReceipts?.[name];
          return (
            proof?.rendererSha !== identity.rendererSha ||
            proof?.contextDigest !== identity.contextDigest ||
            proof?.contextRevision !== identity.contextRevision ||
            !(proof?.verifiedAt > 0)
          );
        });
      if (missingProof) {
        const startedAt = valueToDate(
          data.recordPublication
            ? (data.recordRetryAt ?? data.createdAt)
            : data.libraryCardPublication
              ? (data.cardRetryAt ?? data.createdAt)
              : (data.settingsRetryAt ?? data.triggeredAt ?? data.createdAt),
        );
        if (startedAt) contextCheckDueAt = startedAt.getTime() + 5 * 60_000;
        status = "checking";
      } else check = undefined;
    }
  }
  return {
    id,
    status,
    contextRecheck,
    contextCheckDueAt,
    automaticSiteUpdate: automaticContext,
    triggeredBy: requesterEmail ?? requesterId ?? (automaticContext ? "Automatic site update" : null),
    triggeredById: requesterId,
    changes: automaticContext
      ? [WHOLE_SITE]
      : legacyContext && data.settingsPublication
        ? [{ collection: "cmsSettings", id: data.settingsPublication.id }]
        : legacyContext && data.recordPublication
          ? [
              {
                collection: "cmsPosts",
                id: data.recordPublication.documentId,
                kind: data.recordPublication.family === "programs" ? "program" : "event",
                sourceVersion: data.recordPublication.sourceVersion,
              },
            ]
          : legacyContext && data.libraryCardPublication
            ? [
                {
                  collection: "cmsPosts",
                  id: data.libraryCardPublication.recordId,
                  kind: data.libraryCardPublication.kind,
                  sourceVersion: data.libraryCardPublication.sourceVersion,
                },
              ]
            : data.transport === "post-no-build-v1" && Array.isArray(data.changes)
              ? data.changes.map((change) =>
                  change && typeof change === "object" ? { kind: "post", ...change } : change,
                )
              : data.changes,
    timestamp: valueToDate(
      data.triggeredAt ?? (data.transport === "public-context-no-build-v1" ? data.createdAt : undefined),
    ),
    completedAt: valueToDate(data.completedAt),
    error:
      legacyContext && data.status === "failed"
        ? "The accepted site update did not complete."
        : legacyContext && ["public_context_superseded", "record_regeneration_superseded"].includes(data.error)
          ? "A newer site update took its place."
          : typeof data.error === "string"
            ? data.error
            : null,
    transport: typeof data.transport === "string" ? data.transport : null,
    proofExhausted:
      data.transport === "post-no-build-v1" &&
      data.status === "success" &&
      data.postProof?.status === "failed" &&
      data.postProof.nextAttemptAt === null &&
      Number.isSafeInteger(data.postProof.attempts) &&
      data.postProof.attempts >= 4,
    ...(typeof check?.message === "string"
      ? {
          recheckMessage: check.message,
          recheckOutcome: check.outcome,
        }
      : {}),
  };
}

async function readRecoveryQueueItems(
  summary: PublishActivitySummary,
  settingsAccess: boolean,
  isCurrent: () => boolean,
) {
  const ids = [...new Set(summary.postProofRecoveryIds)];
  const items: QueueItem[] = [];
  for (let offset = 0; offset < ids.length; offset += 30) {
    const batch = new Set(ids.slice(offset, offset + 30));
    const rows = await getDocs(query(collection(db, "cmsPublishQueue"), where(documentId(), "in", [...batch])));
    if (!isCurrent()) return [];
    items.push(
      ...rows.docs.map((row) => ({
        ...queueItemFromDoc(row.id, row.data(), settingsAccess),
        proofRecovery: batch.has(row.id),
      })),
    );
  }
  if (summary.contextRetry) {
    const { queueId, createdAt, lastPublicCheck } = summary.contextRetry;
    const status =
      lastPublicCheck?.outcome === "confirmed_late"
        ? "success"
        : lastPublicCheck?.outcome === "superseded"
          ? "superseded"
          : "failed";
    items.push({
      id: queueId,
      status,
      contextRecheck: settingsAccess,
      transport: "public-context-no-build-v1",
      automaticSiteUpdate: true,
      contextRetry: status === "failed",
      timestamp: valueToDate(createdAt),
      triggeredBy: "Automatic site update",
      changes: [WHOLE_SITE],
      error: "The accepted site update did not complete.",
      ...(lastPublicCheck ? { recheckMessage: lastPublicCheck.message, recheckOutcome: lastPublicCheck.outcome } : {}),
    });
  }
  return items;
}

export function QueueTab() {
  const { principal } = useShell();
  const { getIdToken } = useAuth();
  const settingsAccess = canManageSettings(principal);

  const [publishItems, setPublishItems] = useState<QueueItem[]>([]);
  const [publishLoading, setPublishLoading] = useState(true);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [publishRecoveryError, setPublishRecoveryError] = useState<string | null>(null);
  const [publishRecoveryLoading, setPublishRecoveryLoading] = useState(false);
  const [publishAttempt, setPublishAttempt] = useState(0);
  const [publishRecoveryCount, setPublishRecoveryCount] = useState<number | null>(null);
  const [siteUpdateResult, setSiteUpdateResult] = useState<(SiteUpdateRetryResult & { focusOnAccept: boolean }) | null>(
    null,
  );
  const siteUpdateObservation = useRef<{ queueId: string; changed: boolean } | null>(null);
  const proofRecoveryItems = useRef<QueueItem[]>([]);
  // Each server count read takes the next number; only the latest read sets the count.
  const recoveryCountRead = useRef(0);

  useEffect(() => {
    setSiteUpdateResult(null);
    setPublishLoading(true);
    setPublishError(null);
    setPublishRecoveryError(null);
    setPublishRecoveryLoading(true);
    const reads = [
      {
        source: query(collection(db, "cmsPublishQueue"), orderBy("triggeredAt", "desc"), limit(PUBLISH_HISTORY_LIMIT)),
        items: null as QueueItem[] | null,
        error: null as string | null,
      },
      // Active jobs must survive the recent-history window. Failed history has
      // its own recency bound so old failures cannot fill the active-job limit.
      {
        source: query(
          collection(db, "cmsPublishQueue"),
          where("status", "in", ["reserved", "pending", "publishing", "checking"]),
          limit(PUBLISH_ATTENTION_LIMIT + 1),
        ),
        items: null as QueueItem[] | null,
        error: null as string | null,
      },
      {
        source: query(
          collection(db, "cmsPublishQueue"),
          where("status", "in", ["failed", "public_unconfirmed"]),
          orderBy("triggeredAt", "desc"),
          limit(PUBLISH_RECOVERY_LIMIT + 1),
        ),
        items: null as QueueItem[] | null,
        error: null as string | null,
      },
    ];
    let current = true;
    let checkTimer: number | undefined;
    proofRecoveryItems.current = [];
    setPublishRecoveryCount(null);
    function updateItems() {
      if (!current) return;
      window.clearTimeout(checkTimer);
      const error = reads.find((read) => read.error)?.error;
      if (error) {
        setPublishLoading(false);
        setPublishError(error);
        return;
      }
      if (reads.some((read) => read.items === null)) return;
      const proofItems = new Map(proofRecoveryItems.current.map((item) => [item.id, item]));
      const items = new Map([
        ...proofItems,
        ...reads.flatMap((read) => read.items!.map((item) => [item.id, item] as const)),
      ]);
      const now = Date.now();
      const nextCheck = Math.min(
        ...[...items.values()].map((item) => item.contextCheckDueAt ?? Infinity).filter((at) => at > now),
      );
      if (Number.isFinite(nextCheck)) checkTimer = window.setTimeout(updateItems, nextCheck - now);
      setPublishItems(
        [...items.values()]
          .map((item) => {
            // A legacy site update whose receipts are still missing after its check
            // window has no recorded public check. Check again stays available, but it
            // is not counted as recovery work (#790 tracks the missing receipts).
            const status =
              item.status === "checking" && (item.contextCheckDueAt ?? Infinity) <= now ? "not_recorded" : item.status;
            return {
              ...item,
              status,
              ...(status === "checking" ? { recheckMessage: undefined, recheckOutcome: undefined } : {}),
              proofRecovery: proofItems.get(item.id)?.proofRecovery === true && item.proofExhausted === true,
              contextRetry: proofItems.get(item.id)?.contextRetry === true,
            };
          })
          .sort((a, b) => (b.timestamp?.getTime() ?? 0) - (a.timestamp?.getTime() ?? 0)),
      );
      setPublishLoading(false);
      setPublishError(null);
    }
    const stops = reads.map((read, index) =>
      onSnapshot(
        read.source,
        (snapshot) => {
          if (!current) return;
          if (
            siteUpdateObservation.current &&
            snapshot.docs.some((row) => row.id === siteUpdateObservation.current!.queueId)
          ) {
            siteUpdateObservation.current.changed = true;
          }
          read.error =
            index === 1 && snapshot.docs.length > PUBLISH_ATTENTION_LIMIT
              ? "Too many active publication requests. Contact an Owner."
              : null;
          const rows = index === 2 ? snapshot.docs.slice(0, PUBLISH_RECOVERY_LIMIT) : snapshot.docs;
          read.items = rows.map((row) => queueItemFromDoc(row.id, row.data(), settingsAccess));
          updateItems();
        },
        (error) => {
          read.error = error.message;
          updateItems();
        },
      ),
    );
    // Recovery membership is a bounded current-only server read on opening or
    // explicit refresh. Live history snapshots never repeat the queue scan. An
    // older proof that exhausts while the tab is open appears on refresh, as the
    // Home count does (coordinator ruling, Nov. 30, 2026, #785).
    void (async () => {
      const countRead = ++recoveryCountRead.current;
      try {
        const summary = await loadPublishActivitySummary(await getIdToken(), true);
        if (!current) return;
        const items = await readRecoveryQueueItems(summary, settingsAccess, () => current);
        if (!current) return;
        proofRecoveryItems.current = items;
        const contextIds = summary.contextRecheckIds ?? [];
        for (let offset = 0; offset < contextIds.length; offset += 30) {
          const source = query(
            collection(db, "cmsPublishQueue"),
            where(documentId(), "in", contextIds.slice(offset, offset + 30)),
          );
          const read = { source, items: [] as QueueItem[], error: null };
          reads.push(read);
          stops.push(
            onSnapshot(
              source,
              (snapshot) => {
                if (!current) return;
                read.items = snapshot.docs.map((row) => queueItemFromDoc(row.id, row.data(), settingsAccess));
                updateItems();
              },
              () => {
                if (!current) return;
                setPublishRecoveryError("Some site updates could not be loaded. Try the publish activity refresh.");
              },
            ),
          );
        }
        if (countRead === recoveryCountRead.current) setPublishRecoveryCount(summary.recoveryCount);
        setPublishRecoveryLoading(false);
        updateItems();
      } catch {
        if (!current) return;
        setPublishRecoveryLoading(false);
        setPublishRecoveryError(
          "Recent and failed requests are still shown. Try again to include older public checks and site updates.",
        );
      }
    })();
    return () => {
      current = false;
      window.clearTimeout(checkTimer);
      stops.forEach((stop) => stop());
    };
  }, [getIdToken, publishAttempt, settingsAccess]);

  // The server count is read on opening or refresh, and once more after a staff
  // action settles a request. It does not follow a request that fails while the
  // tab is open until then, as the Home count does (coordinator ruling, Nov. 30,
  // 2026, #785). A failed latest read clears the count and asks for a refresh.
  async function rereadRecoveryCount() {
    const countRead = ++recoveryCountRead.current;
    try {
      const summary = await loadPublishActivitySummary(await getIdToken());
      if (countRead === recoveryCountRead.current) setPublishRecoveryCount(summary.recoveryCount);
    } catch {
      if (countRead !== recoveryCountRead.current) return;
      setPublishRecoveryCount(null);
      setPublishRecoveryError("The number of rows that need attention could not be updated. Refresh publish activity.");
    }
  }

  const titles = usePublishedTitles(publishItems, getIdToken, publishAttempt);

  return (
    <QueueSurface
      publishItems={publishItems}
      publishedTitles={titles}
      publishLoading={publishLoading}
      publishError={publishError}
      publishRecoveryError={publishRecoveryError}
      publishRecoveryLoading={publishRecoveryLoading}
      publishRecoveryCount={publishRecoveryCount}
      onPublishRefresh={() => setPublishAttempt((value) => value + 1)}
      siteUpdateResult={siteUpdateResult}
      onRetrySiteUpdate={
        canManageSettings(principal)
          ? async (queueId, control) => {
              const observed = { queueId, changed: false };
              siteUpdateObservation.current = observed;
              try {
                const result = await retrySiteUpdate(await getIdToken(), queueId);
                void rereadRecoveryCount();
                proofRecoveryItems.current = proofRecoveryItems.current.filter((item) => item.id !== queueId);
                setPublishItems((items) =>
                  items.map((item) =>
                    item.id === queueId
                      ? {
                          ...item,
                          ...(observed.changed ? {} : { status: "pending" }),
                          contextRetry: false,
                        }
                      : item,
                  ),
                );
                setSiteUpdateResult({ ...result, focusOnAccept: document.activeElement === control });
                return result;
              } finally {
                if (siteUpdateObservation.current === observed) siteUpdateObservation.current = null;
              }
            }
          : undefined
      }
      onCheckAgain={
        canPublishContent(principal)
          ? async (queueId) => {
              const result = await cmsRecheckPublication(await getIdToken(), queueId);
              if (result.outcome !== "failed") {
                const settled = (item: QueueItem): QueueItem =>
                  item.id !== queueId
                    ? item
                    : {
                        ...item,
                        proofRecovery: false,
                        proofExhausted: false,
                        recheckMessage: result.message,
                        recheckOutcome: result.outcome,
                        status: result.outcome === "superseded" && item.status !== "success" ? "superseded" : "success",
                      };
                void rereadRecoveryCount();
                proofRecoveryItems.current = proofRecoveryItems.current.map(settled);
                setPublishItems((items) => items.map(settled));
              }
              return result;
            }
          : undefined
      }
    />
  );
}
