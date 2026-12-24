import { useEffect, useRef, useState } from "react";
import { ComponentEditorDialog } from "../ComponentEditorDialog";
import { Icon } from "../ui/Icon";
import { LoadingIndicator } from "../ui/LoadingIndicator";
import { AsyncActionButton, Button, InlineMessage, StatusBadge } from "../ui/Primitives";
import {
  COLLECTION_BADGE_LABELS,
  UNNAMED_STAFF,
  collectionListScope,
  collectionPermissionLabel,
  listMediaCollections,
  type MediaCollectionAccessChange,
  type MediaCollectionListScope,
  type MediaCollectionSummary,
} from "../../lib/media-collections";
import "./CollectionDestinationDialog.css";
import { failureMessage } from "../../lib/upload-failure";

type Level = {
  records: MediaCollectionSummary[];
  /** The reads that remain: one for each scope at the top level, or one for the open collection. */
  cursors: { scope?: MediaCollectionListScope; cursor?: string }[];
  loading: boolean;
  error: string;
};

function loadFailureMessage(failure: unknown): string {
  return failureMessage(failure, "Collections could not be loaded.");
}

const emptyLevel = (): Level => ({ records: [], cursors: [], loading: true, error: "" });

function accessChangeText({ before, after }: MediaCollectionAccessChange): string {
  if (!after) return "Loses access";
  const label = collectionPermissionLabel(after);
  return before
    ? `Changes from ${collectionPermissionLabel(before).toLowerCase()} to ${label.toLowerCase()}`
    : `Gets access: ${label.toLowerCase()}`;
}

/** Browses the collection tree one level at a time. The open level is the destination. */
export function CollectionDestinationDialog({
  title,
  description,
  scopes,
  currentId,
  movingId,
  allowTopLevel = false,
  pending,
  error,
  accessChanges = null,
  getIdToken,
  onChoose,
  onChooseAgain,
  onClose,
  onFocusFallback,
}: {
  title: string;
  description: string;
  scopes: readonly MediaCollectionListScope[];
  /** Where the thing being moved is now: a collection id, or null for the top level. */
  currentId: string | null;
  /** A collection being moved, which cannot go inside itself. */
  movingId?: string;
  allowTopLevel?: boolean;
  pending: boolean;
  error: string;
  /** Set when the server asks the person to accept these changes. Choosing the same place again accepts them. */
  accessChanges?: MediaCollectionAccessChange[] | null;
  getIdToken: () => Promise<string>;
  /** Null is the top level. `path` holds the destination and the collections above it, top level first. */
  onChoose: (destination: MediaCollectionSummary | null, path: MediaCollectionSummary[]) => void;
  /** Goes back from the access changes to the choice of a place. */
  onChooseAgain?: () => void;
  onClose: () => void;
  onFocusFallback?: () => void;
}) {
  const [path, setPath] = useState<MediaCollectionSummary[]>([]);
  const [level, setLevel] = useState<Level>(emptyLevel);
  const generation = useRef(0);
  const placeRef = useRef<HTMLHeadingElement>(null);
  const here = path.at(-1) ?? null;

  async function load(open: MediaCollectionSummary | null, more: Level["cursors"] | null) {
    const current = more ? generation.current : ++generation.current;
    setLevel((previous) => (more ? { ...previous, loading: true, error: "" } : emptyLevel()));
    const reads: Level["cursors"] = more ?? (open ? [{}] : scopes.map((scope) => ({ scope })));
    try {
      const token = await getIdToken();
      const pages = await Promise.all(
        reads.map(async ({ scope = scopes[0], cursor }) => {
          const page = { lifecycle: "active" as const, cursor, limit: 30 };
          const place = open ? { parentId: open.id } : { scope, parentId: null };
          try {
            const result = await listMediaCollections(token, { ...page, ...place });
            return { scope, records: result.collections, cursor: result.nextCursor ?? undefined };
          } catch (failure) {
            return { scope, records: [], cursor, failure };
          }
        }),
      );
      // One list that fails does not hide the others, and Try again reads only that list.
      const failed = pages.find((page) => page.failure);
      if (generation.current !== current) return;
      setLevel((previous) => ({
        records: [...previous.records, ...pages.flatMap((page) => page.records)],
        cursors: pages.flatMap(({ scope, cursor, failure }) => (cursor || failure ? [{ scope, cursor }] : [])),
        loading: false,
        error: failed ? loadFailureMessage(failed.failure) : "",
      }));
    } catch (failure) {
      if (generation.current !== current) return;
      setLevel((previous) => ({
        ...previous,
        loading: false,
        error: loadFailureMessage(failure),
      }));
    }
  }

  useEffect(() => {
    void load(null, null);
    return () => {
      generation.current++;
    };
    // The dialog mounts for one move and starts at the top level.
  }, []);

  const reviewing = accessChanges !== null;
  const wasReviewing = useRef(false);
  useEffect(() => {
    // The step that held focus was replaced, so the heading of the new step takes it.
    if (reviewing !== wasReviewing.current) placeRef.current?.focus();
    wasReviewing.current = reviewing;
  }, [reviewing]);

  function open(next: MediaCollectionSummary[]) {
    setPath(next);
    void load(next.at(-1) ?? null, null);
    // The chosen button leaves the page, so focus goes to the name of the level that replaces it.
    placeRef.current?.focus();
  }

  const records = level.records
    // A colleague can share a collection to view only, and nothing can move into that one.
    .filter((record) => record.id !== movingId && record.canEdit)
    .sort((left, right) => left.name.localeCompare(right.name));
  const isCurrent = (here?.id ?? null) === currentId;
  const blocked = isCurrent
    ? movingId
      ? "The collection is already here."
      : "The files are already here."
    : !here && !allowTopLevel
      ? "Open a collection to move the files into it."
      : null;
  return (
    <ComponentEditorDialog
      open
      className="collection-destination-dialog"
      onClose={onClose}
      onFocusFallback={onFocusFallback}
      closeDisabled={pending}
      closeLabel="Cancel"
      title={title}
      description={description}
      footerNote={null}
      footerActions={
        <>
          {reviewing ? (
            <Button disabled={pending} onClick={onChooseAgain}>
              Choose another place
            </Button>
          ) : null}
          <AsyncActionButton
            variant="primary"
            label={reviewing ? "Move and change access" : "Move here"}
            pending={pending}
            pendingLabel="Moving"
            disabled={blocked !== null}
            onClick={() => onChoose(here, path)}
          />
        </>
      }
    >
      {accessChanges ? (
        <div className="collection-destination">
          <div>
            <h3 ref={placeRef} tabIndex={-1}>
              This move changes who has access
            </h3>
            <p className="collection-destination-status">
              {here ? `People who can open ${here.name} can open what is inside it. ` : ""}
              The change also applies to the collections inside. Access that a person was given on this collection, or
              on one inside it, stays.
            </p>
          </div>
          {error ? (
            <InlineMessage tone="error" title="The move did not finish">
              {error}
            </InlineMessage>
          ) : null}
          <ul aria-label="Access changes">
            {accessChanges.map((change) => (
              <li key={change.uid} className="collection-destination-access">
                <strong>{change.name ?? UNNAMED_STAFF}</strong>
                <span>{accessChangeText(change)}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <div className="collection-destination">
          <nav className="collection-destination-path" aria-label="Destination path">
            <Button variant="ghost" disabled={pending || !here} onClick={() => open([])}>
              All collections
            </Button>
            {path.slice(0, -1).map((step, index) => (
              <span key={step.id}>
                <Icon name="chevron-right" />
                <Button variant="ghost" disabled={pending} onClick={() => open(path.slice(0, index + 1))}>
                  {step.name}
                </Button>
              </span>
            ))}
          </nav>
          <div>
            <h3 ref={placeRef} tabIndex={-1}>
              {here?.name ?? "Top level"}
            </h3>
            <p className="collection-destination-status" role="status">
              {blocked ??
                `Move here puts ${movingId ? "the collection" : "the files"} ${here ? `in ${here.name}` : "at the top level"}.`}
            </p>
          </div>
          {error ? (
            <InlineMessage tone="error" title="The move did not finish">
              {error}
            </InlineMessage>
          ) : null}
          {level.error ? (
            <InlineMessage tone="error" title="Collections were not loaded">
              <span>{level.error}</span>
              <Button onClick={() => void load(here, level.cursors.length ? level.cursors : null)}>Try again</Button>
            </InlineMessage>
          ) : null}
          {records.length ? (
            <ul aria-label={here ? `Collections in ${here.name}` : "Top-level collections"}>
              {records.map((record) => (
                <li key={record.id}>
                  <button type="button" disabled={pending} onClick={() => open([...path, record])}>
                    <span
                      className="media-collection-folder-mark"
                      data-color={record.color ?? "slate"}
                      aria-hidden="true"
                    >
                      <Icon name="folder" />
                    </span>
                    <strong>{record.name}</strong>
                    {!here && scopes.length > 1 ? (
                      <StatusBadge tone="neutral" icon={collectionListScope(record) === "private" ? "lock" : "users"}>
                        {COLLECTION_BADGE_LABELS[collectionListScope(record)]}
                      </StatusBadge>
                    ) : null}
                    <Icon name="chevron-right" />
                  </button>
                </li>
              ))}
            </ul>
          ) : level.loading ? (
            <LoadingIndicator label="Loading collections" />
          ) : level.error ? null : (
            <p>No collections inside.</p>
          )}
          {level.cursors.length && !level.error ? (
            <Button disabled={level.loading || pending} onClick={() => void load(here, level.cursors)}>
              {level.loading ? "Loading" : "Load more collections"}
            </Button>
          ) : null}
        </div>
      )}
    </ComponentEditorDialog>
  );
}
