import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import type { LibrarySelection } from "../lib/content-library";
import { DEFAULT_CONTENT_QUERY, type ContentQuery } from "../lib/content-query";
import type { ContentRecordSummary } from "../lib/content-records";
import { listOriginState } from "../lib/editor-back";
import type { BulkArchiveOutcome } from "../lib/functions";
import { contentLibraryPath, editRecordPath } from "../lib/routes";
import { useStoredState } from "../lib/use-stored-state";
import { AsyncActionButton, Button, InlineMessage, Panel } from "./ui/Primitives";

// The person's own post drafts, oldest edit first, so drafts left behind surface on Home
// instead of waiting in Posts. "Own" is the library's "Mine": the person who last edited it.
const myDraftsQuery: ContentQuery = {
  ...DEFAULT_CONTENT_QUERY,
  types: ["post"],
  statuses: ["draft"],
  ownerMode: "me",
  sortField: "updatedAt",
  sortDirection: "asc",
  sortExplicit: true,
};
export const MY_DRAFTS_QUERY: Readonly<ContentQuery> = Object.freeze(myDraftsQuery);

const SHOWN_DRAFTS = 5;
const STALE_DRAFT_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
// The height of the last list on this device. The wait keeps it, so the panels below stay still.
const LIST_HEIGHT_KEY = "njpbs-admin-home-drafts-height";
const parseHeight = (raw: string | null) => Math.min(Math.max(Number(raw) || 0, 0), 800);

type DraftsState =
  { status: "loading" } | { status: "ready"; selection: LibrarySelection } | { status: "error"; message: string };

function draftAgeDays(updatedAt: string | undefined, nowMs: number): number | null {
  const editedMs = updatedAt ? Date.parse(updatedAt) : Number.NaN;
  return Number.isFinite(editedMs) ? Math.max(0, Math.floor((nowMs - editedMs) / DAY_MS)) : null;
}

function editedLabel(days: number | null): string {
  if (days === null) return "Edit time unavailable";
  if (days === 0) return "Edited today";
  if (days === 1) return "Edited yesterday";
  return `Edited ${days} days ago`;
}

// Home archives only drafts that were never published. The list summary cannot tell a
// confirmed withdrawal from a public copy that is still served, and archiving a post with a
// public copy also removes it from the site, which Posts explains before it happens.
function neverPublished(draft: ContentRecordSummary): boolean {
  return !draft.publishedSourceVersion && !draft.liveSourceVersion && draft.publicUpdatePending !== true;
}

interface ArchiveNotice {
  // "success" and "warning" are announced politely; the archived row leaves the list, so the
  // result must be heard.
  tone: "error" | "warning" | "success";
  message: string;
}

function withWarnings(message: string, warnings: readonly string[] | undefined): string {
  return warnings?.length ? `${message} ${warnings.join(" ")}` : message;
}

// What the person needs to know after an archive request.
function archiveNotice(outcome: BulkArchiveOutcome | undefined): ArchiveNotice | null {
  switch (outcome?.status) {
    case "archived":
    case "already_archived":
      if (outcome.publication?.status === "failed") {
        return {
          tone: "error",
          message: withWarnings(
            "The draft was archived, but its public copy was not withdrawn. Open the record in Recycle bin and retry removal.",
            outcome.publication.warnings,
          ),
        };
      }
      if (outcome.publication?.status === "queued") {
        return {
          tone: "warning",
          message: withWarnings(
            "The draft was archived. Its public copy stays on the site until the removal finishes.",
            outcome.publication.warnings,
          ),
        };
      }
      return { tone: "success", message: "It is in Recycle bin." };
    case "conflict":
      return { tone: "error", message: "This draft changed since Home loaded. Open it to see the latest version." };
    case "missing":
      return { tone: "error", message: "This draft is no longer available." };
    default:
      return { tone: "error", message: outcome?.message ?? "The draft could not be archived." };
  }
}

// On phones the link has its own line, so the wait keeps that line for a list seen before.
function AllDraftsLink({ total, hold }: { total: number | undefined; hold: boolean }) {
  if (!total && !hold) return null;
  return (
    <Link to={contentLibraryPath(MY_DRAFTS_QUERY)} style={hold ? { visibility: "hidden" } : undefined}>
      {hold ? "View all" : `View all ${total}`}
    </Link>
  );
}

interface HomeDraftsProps {
  loadDrafts: () => Promise<LibrarySelection>;
  /** Present only for people who may archive posts. */
  archiveDraft?: (draft: ContentRecordSummary & { version: number }) => Promise<BulkArchiveOutcome | undefined>;
  /** Runs after an archive so the rest of Home shows current counts. */
  onArchived?: () => void;
  now?: () => number;
}

export function HomeDrafts({ loadDrafts, archiveDraft, onArchived, now = Date.now }: HomeDraftsProps) {
  const origin = listOriginState(useLocation());
  const [state, setState] = useState<DraftsState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [archiving, setArchiving] = useState<string | null>(null);
  const [archiveResult, setArchiveResult] = useState<(ArchiveNotice & { title: string }) | null>(null);
  // The archived row and its button leave the list, so focus moves to the stable panel heading.
  const headingRef = useRef<HTMLHeadingElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [listHeight, setListHeight] = useStoredState(LIST_HEIGHT_KEY, parseHeight, String);

  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });
    loadDrafts()
      .then((selection) => {
        if (!cancelled) setState({ status: "ready", selection });
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setState({
            status: "error",
            message: error instanceof Error ? error.message : "Your drafts could not be loaded.",
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [attempt, loadDrafts]);

  useLayoutEffect(() => {
    if (state.status === "ready") setListHeight(list.current?.offsetHeight ?? 0);
  }, [setListHeight, state]);

  async function archive(draft: ContentRecordSummary & { version: number }) {
    if (!archiveDraft) return;
    setArchiving(draft.id);
    setArchiveResult(null);
    let outcome: BulkArchiveOutcome | undefined;
    try {
      outcome = await archiveDraft(draft);
    } catch {
      // The archive may have committed before the response was lost, so read the
      // current state again instead of asserting that nothing changed.
      setArchiveResult({
        tone: "error",
        title: draft.title,
        message:
          "Boardwalk could not confirm the archive. The list was reloaded; check whether the draft is still here.",
      });
      setAttempt((value) => value + 1);
      onArchived?.();
      setArchiving(null);
      headingRef.current?.focus();
      return;
    }
    const notice = archiveNotice(outcome);
    if (notice) setArchiveResult({ ...notice, title: draft.title });
    setArchiving(null);
    if (outcome?.status === "archived" || outcome?.status === "already_archived") {
      setAttempt((value) => value + 1);
      onArchived?.();
      headingRef.current?.focus();
    }
  }

  const resultTitle = archiveResult
    ? archiveResult.tone === "error"
      ? `Archiving "${archiveResult.title}" needs attention`
      : `"${archiveResult.title}" was archived`
    : "";
  const nowMs = now();
  const selection = state.status === "ready" ? state.selection : null;
  const drafts = selection?.records.slice(0, SHOWN_DRAFTS) ?? [];

  return (
    <Panel className="home-drafts-panel" tone="soft" aria-label="My drafts">
      <div className="home-drafts-heading">
        <div>
          <h3 ref={headingRef} tabIndex={-1}>
            My drafts
          </h3>
          <p>Posts you last edited, oldest first</p>
        </div>
        <AllDraftsLink total={selection?.total} hold={state.status === "loading" && listHeight > 0} />
      </div>
      {state.status === "loading" ? (
        <p className="home-drafts-note" style={{ minHeight: listHeight || undefined }}>
          Loading your drafts…
        </p>
      ) : null}
      {state.status === "error" ? (
        <InlineMessage tone="error" title="Your drafts could not be loaded">
          <span>{state.message}</span>
          <Button onClick={() => setAttempt((value) => value + 1)}>Try loading drafts again</Button>
        </InlineMessage>
      ) : null}
      {/* Mounted before any result, so screen readers announce the text written into it. */}
      <p aria-atomic="true" className="sr-only" role="status">
        {archiveResult && archiveResult.tone !== "error" ? `${resultTitle}. ${archiveResult.message}` : ""}
      </p>
      {archiveResult ? (
        <InlineMessage
          tone={archiveResult.tone}
          title={resultTitle}
          // Errors interrupt as alerts; other results are announced by the status region above.
          role={archiveResult.tone === "error" ? "alert" : undefined}
        >
          {archiveResult.message}
        </InlineMessage>
      ) : null}
      {selection && drafts.length === 0 ? <p className="home-drafts-note">You have no open post drafts.</p> : null}
      {drafts.length > 0 ? (
        <ul className="home-drafts-list" ref={list}>
          {drafts.map((draft) => {
            const days = draftAgeDays(draft.updatedAt, nowMs);
            const version = draft.version;
            const canArchive =
              archiveDraft !== undefined &&
              days !== null &&
              days >= STALE_DRAFT_DAYS &&
              neverPublished(draft) &&
              typeof version === "number" &&
              Number.isSafeInteger(version) &&
              version > 0;
            return (
              <li key={draft.id}>
                <div className="home-drafts-main">
                  <Link state={origin} to={editRecordPath("post", draft.id)}>
                    {draft.title || "Untitled post"}
                  </Link>
                  <span>{editedLabel(days)}</span>
                </div>
                {canArchive ? (
                  <AsyncActionButton
                    aria-label={`Archive ${draft.title || "untitled post"}`}
                    disabled={archiving !== null && archiving !== draft.id}
                    label="Archive"
                    onClick={() => void archive({ ...draft, version })}
                    pending={archiving === draft.id}
                    pendingLabel="Archiving"
                    size="compact"
                  />
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </Panel>
  );
}
