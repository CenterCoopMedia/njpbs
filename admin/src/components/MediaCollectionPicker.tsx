import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { ComponentEditorDialog } from "./ComponentEditorDialog";
import { AsyncActionButton, Button, EmptyState, InlineMessage, StatusBadge } from "./ui/Primitives";
import { LoadingIndicator } from "./ui/LoadingIndicator";
import { Icon } from "./ui/Icon";
import {
  COLLECTION_BADGE_LABELS,
  COLLECTION_GROUP_LABELS,
  collectionPlaceLabel,
  confirmedCollectionChangedRefs,
  listMediaCollections,
  setMediaCollectionItems,
  type MediaCollectionItemRef,
  type MediaCollectionListScope,
  type MediaCollectionSummary,
} from "../lib/media-collections";
import { HttpError } from "../lib/functions";
import { useSuccessNotice } from "./ui/SuccessNoticeRegion";
import "./MediaCollectionPicker.css";
import { failureMessage } from "../lib/upload-failure";
import { setCollectionRefs } from "../lib/upload-collections";

const MAX_COLLECTION_BATCH = 30;

function requestId(): string {
  return globalThis.crypto.randomUUID().replaceAll("-", "");
}

type ScopeState = {
  records: MediaCollectionSummary[];
  cursor: string | null;
  loading: boolean;
  error: string;
};

const emptyScope = (): ScopeState => ({ records: [], cursor: null, loading: true, error: "" });

function collectionFailureMessage(error: unknown, fallback: string): string {
  if (error instanceof HttpError && (error.status === 401 || error.status === 403)) {
    return "Your collection access changed. Reload the page, then sign in again if needed.";
  }
  return failureMessage(error, fallback);
}

function itemCountLabel(count: number): string {
  return `${count} ${count === 1 ? "item" : "items"}`;
}

export function MediaCollectionPicker({
  open,
  userId,
  refs,
  subclipAssetId,
  getIdToken,
  onClose,
  focusOpener,
  onFocusFallback,
  onAdded,
  onOpenCollections,
}: {
  open: boolean;
  userId: string;
  refs: readonly MediaCollectionItemRef[];
  subclipAssetId?: string;
  getIdToken: () => Promise<string>;
  onClose: () => void;
  focusOpener?: Element | null;
  onFocusFallback?: () => void;
  onAdded: (collection: MediaCollectionSummary) => void;
  onOpenCollections?: () => void;
}) {
  const notice = useSuccessNotice();
  const [privateState, setPrivateState] = useState<ScopeState>(emptyScope);
  const [sharedState, setSharedState] = useState<ScopeState>(emptyScope);
  const [allStaffState, setAllStaffState] = useState<ScopeState>(emptyScope);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const operation = useRef<{ collectionId: string; baseMembershipVersion: number; requestId: string }>();
  const generation = useRef(0);

  useEffect(() => {
    if (!open) return;
    setPending(false);
    setError("");
    setSelectedId("");
    operation.current = undefined;
    loadAllScopes();
    return () => {
      generation.current++;
    };
    // Opening under another account starts a new isolated request generation.
  }, [open, userId]);

  function loadAllScopes() {
    const current = ++generation.current;
    setPrivateState(emptyScope());
    setSharedState(emptyScope());
    setAllStaffState(emptyScope());
    void Promise.all([
      loadScope("private", undefined, current, setPrivateState),
      loadScope("shared", undefined, current, setSharedState),
      loadScope("all_staff", undefined, current, setAllStaffState),
    ]);
  }

  async function loadScope(
    scope: MediaCollectionListScope,
    cursor: string | undefined,
    current: number,
    setState: Dispatch<SetStateAction<ScopeState>>,
  ) {
    try {
      const result = await listMediaCollections(await getIdToken(), {
        scope,
        lifecycle: "active",
        cursor,
        limit: 30,
      });
      if (generation.current !== current) return;
      // A colleague can share a collection to view only.
      const usable = result.collections.filter((collection) => collection.canEdit);
      setState((previous) => ({
        records: cursor ? [...previous.records, ...usable] : usable,
        cursor: result.nextCursor,
        loading: false,
        error: "",
      }));
    } catch (error) {
      if (generation.current === current) {
        setState((previous) => ({
          ...previous,
          loading: false,
          error: collectionFailureMessage(error, "Collections could not be loaded."),
        }));
      }
    }
  }

  function loadMore(
    scope: MediaCollectionListScope,
    state: ScopeState,
    setState: Dispatch<SetStateAction<ScopeState>>,
  ) {
    if (!state.cursor || state.loading) return;
    setState((previous) => ({ ...previous, loading: true, error: "" }));
    void loadScope(scope, state.cursor, generation.current, setState);
  }

  const collections = [...privateState.records, ...sharedState.records, ...allStaffState.records];
  const selected = collections.find((collection) => collection.id === selectedId);

  async function add() {
    if (!selected || pending || refs.length < 1 || refs.length > MAX_COLLECTION_BATCH) return;
    const current = generation.current;
    const next =
      operation.current?.collectionId === selected.id
        ? operation.current
        : {
            collectionId: selected.id,
            baseMembershipVersion: selected.membershipVersion,
            requestId: requestId(),
          };
    operation.current = next;
    setPending(true);
    setError("");
    try {
      const getCurrentToken = async () => {
        const token = await getIdToken();
        if (generation.current !== current) throw new Error("The account or the files changed.");
        return token;
      };
      const result = await setCollectionRefs(
        getCurrentToken,
        {
          ...next,
          present: true,
          refs: [...refs],
          ...(subclipAssetId ? { subclipAssetId } : {}),
        },
        ({ collectionId, baseMembershipVersion, requestId }) => {
          if (generation.current === current) operation.current = { collectionId, baseMembershipVersion, requestId };
        },
      );
      if (generation.current !== current) return;
      if (result.collectionId !== selected.id) throw new Error("Collection response identity mismatch");
      operation.current = undefined;
      const changedRefs = confirmedCollectionChangedRefs(result, refs);
      if (changedRefs) {
        const owner = {
          collectionId: selected.id,
          collectionName: selected.name,
          membershipVersion: result.membershipVersion,
          refs: changedRefs,
        };
        let used = false;
        notice.show(`${itemCountLabel(changedRefs.length)} added to ${owner.collectionName}.`, {
          action: {
            label: "Undo",
            onClick: () => {
              if (used || !notice.isCurrent()) return;
              used = true;
              notice.show(`Undoing the add to ${owner.collectionName}.`);
              void getIdToken()
                .then((token) => {
                  if (!notice.isCurrent()) return null;
                  return setMediaCollectionItems(token, {
                    collectionId: owner.collectionId,
                    requestId: requestId(),
                    baseMembershipVersion: owner.membershipVersion,
                    present: false,
                    refs: [...owner.refs],
                  });
                })
                .then((reversed) => {
                  if (!reversed || !notice.isCurrent()) return;
                  if (reversed.collectionId !== owner.collectionId || !reversed.changed) {
                    throw new Error("Collection response identity mismatch");
                  }
                  notice.show(`${itemCountLabel(owner.refs.length)} removed from ${owner.collectionName}.`);
                })
                .catch((failure) => {
                  if (!notice.isCurrent()) return;
                  notice.show(
                    failure instanceof HttpError && failure.status === 409
                      ? `${owner.collectionName} changed before Undo. Undo was not applied. Open the collection to review its items.`
                      : `The add to ${owner.collectionName} could not be undone. Open the collection to review its items.`,
                    { tone: "error" },
                  );
                });
            },
          },
        });
      } else if (notice.available)
        notice.show(
          result.changed ? `Items were added to ${selected.name}.` : `${selected.name} already has these items.`,
        );
      onAdded({ ...selected, membershipVersion: result.membershipVersion });
    } catch (failure) {
      if (generation.current === current) {
        if (
          failure instanceof HttpError &&
          failure.status === 409 &&
          failure.data.code !== "subclip_replaced" &&
          failure.data.code !== "subclip_unavailable"
        ) {
          operation.current = undefined;
          setPending(false);
          setSelectedId("");
          setError("This collection changed. Current collections were reloaded; select it and try again.");
          loadAllScopes();
          return;
        }
        setError(collectionFailureMessage(failure, "The selected items could not be added. Try again."));
      }
    } finally {
      if (generation.current === current) setPending(false);
    }
  }

  const states = [privateState, sharedState, allStaffState];
  const loading = states.some((state) => state.loading);
  // The groups wait for each other, so a group that arrives later does not push the first one down.
  const firstLoad = states.some((state) => state.loading && !state.cursor);
  const loadError = states.find((state) => state.error)?.error;
  // A page of shared collections can hold only collections to view, with more after it.
  const noCollections = !loading && !loadError && !collections.length && !states.some((state) => state.cursor);
  return (
    <ComponentEditorDialog
      open={open}
      onClose={onClose}
      focusOpener={focusOpener}
      onFocusFallback={onFocusFallback}
      closeDisabled={pending}
      closeLabel="Cancel"
      title="Add selected to collection"
      description={`${refs.length} ${refs.length === 1 ? "item" : "items"} selected. Files keep their access permissions.`}
      footerNote={null}
      footerActions={
        <AsyncActionButton
          variant="primary"
          label="Add to collection"
          pending={pending}
          pendingLabel="Adding"
          disabled={!selected || refs.length < 1 || refs.length > MAX_COLLECTION_BATCH}
          onClick={() => void add()}
        />
      }
    >
      {refs.length > MAX_COLLECTION_BATCH ? (
        <InlineMessage tone="warning" title="Too many items selected">
          Select no more than {MAX_COLLECTION_BATCH} items for one collection change.
        </InlineMessage>
      ) : null}
      {error ? (
        <InlineMessage tone="error" title="Items were not added">
          {error}
        </InlineMessage>
      ) : null}
      {loadError ? (
        <InlineMessage tone="error" title="Some collections are unavailable">
          <span>{loadError}</span>
          <Button onClick={loadAllScopes}>Try again</Button>
        </InlineMessage>
      ) : null}
      <div className="media-collection-picker" aria-busy={loading || undefined}>
        {firstLoad ? (
          <LoadingIndicator label="Loading collections" />
        ) : noCollections ? (
          <EmptyState
            title="No active collections"
            description="Create a private collection or one that all active staff can organize."
            action={
              onOpenCollections ? (
                <Button variant="primary" onClick={onOpenCollections}>
                  Create collection
                </Button>
              ) : undefined
            }
          />
        ) : (
          (
            [
              [privateState, "private", setPrivateState],
              [sharedState, "shared", setSharedState],
              [allStaffState, "all_staff", setAllStaffState],
            ] as const
          ).map(([state, scope, setState]) =>
            state.records.length > 0 || state.cursor ? (
              <section key={scope}>
                <h3>{COLLECTION_GROUP_LABELS[scope]}</h3>
                <ul>
                  {state.records.map((collection) => (
                    <li key={collection.id}>
                      <label>
                        <input
                          className="sr-only"
                          type="radio"
                          name="media-collection"
                          value={collection.id}
                          checked={selectedId === collection.id}
                          disabled={pending}
                          onChange={() => {
                            setSelectedId(collection.id);
                            operation.current = undefined;
                            setError("");
                          }}
                        />
                        <span className="media-collection-picker-copy">
                          <strong>{collection.name}</strong>
                          {collection.parentId ? <span>{collectionPlaceLabel(collection, collections)}</span> : null}
                          {collection.description ? <span>{collection.description}</span> : null}
                        </span>
                        <span
                          className={`media-collection-picker-check${selectedId === collection.id ? " is-selected" : ""}`}
                          aria-hidden="true"
                        >
                          {selectedId === collection.id ? <Icon name="check" /> : null}
                        </span>
                        <StatusBadge tone="neutral" icon={scope === "private" ? "lock" : "users"}>
                          {COLLECTION_BADGE_LABELS[scope]}
                        </StatusBadge>
                      </label>
                    </li>
                  ))}
                </ul>
                {state.cursor ? (
                  <Button disabled={state.loading} onClick={() => loadMore(scope, state, setState)}>
                    {state.loading ? "Loading" : "Load more"}
                  </Button>
                ) : null}
              </section>
            ) : null,
          )
        )}
      </div>
    </ComponentEditorDialog>
  );
}
