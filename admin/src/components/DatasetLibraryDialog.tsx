import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { UnsavedChangesPrompt } from "./ui/UnsavedChangesPrompt";
import { useSearchParams } from "react-router";
import { can, type Principal } from "../../../packages/content-core/src/rbac";
import {
  datasetRightsReminder,
  emptyDatasetRelease,
  emptyDatasetTableRelease,
  isTableRelease,
  validateAnyDatasetRelease,
  type AnyDatasetRelease,
  type DatasetRecord,
} from "../../../packages/content-core/src/datasets";
import { useAuth } from "../context/AuthContext";
import {
  datasetApi,
  latestReleaseFirst,
  type DatasetApi,
  type DatasetReleaseHead,
  type DatasetSummary,
  type DatasetRefreshSummary,
  type DatasetUse,
  type DiscardedDatasetDraft,
} from "../lib/datasets";
import { pluginApi, type PluginDatasetSample } from "../lib/plugins";
import { DATASET_DIALOG_PARAMS, SAVED_DATASET_STATE } from "../lib/routes";
import { putBackRelease } from "../lib/dataset-changes";
import { datasetErrorText } from "../lib/dataset-error-text";
import { ComponentEditorDialog } from "./ComponentEditorDialog";
import { DatasetChangedValues } from "./DatasetChangedValues";
import { DatasetDownloads } from "./DatasetDownloads";
import { DatasetReleaseFields } from "./DatasetReleaseFields";
import { DatasetTableChanges, DatasetTableFields, type FileReading } from "./DatasetTableFields";
import { SkeletonText } from "./ui/Skeleton";
import { AsyncActionButton, Button, InlineMessage, Select, StatusBadge, Textarea, TextInput } from "./ui/Primitives";
import { ControlSizingProvider } from "../context/ControlSizingContext";
import { useRegisterContentQuickEditGuard } from "../context/ContentQuickActionsContext";
import { focusIsLost } from "../lib/focus-lost";

/** The approved release that a draft is compared with: the one it corrects, or the last one for a new table. */
function comparedReleaseId(dataset: DatasetRecord, release: AnyDatasetRelease): string | null {
  if (release.changeKind === "correction") return dataset.workingReleaseId;
  return isTableRelease(release) ? dataset.approvedReleaseId : null;
}
/** A dataset opens even when the approved version of its draft cannot be read. */
async function readCorrected(api: DatasetApi, dataset: DatasetRecord): Promise<AnyDatasetRelease | null> {
  const releaseId = dataset.state === "approved" ? null : comparedReleaseId(dataset, dataset.workingRelease);
  if (!releaseId) return null;
  return api.release(dataset.id, releaseId).then(
    (result) => result.release,
    () => null,
  );
}

/** The end of the approval button: the uses that change with it, or nothing. */
function updatedUsesText(count: number): string {
  return count ? ` and update ${count} ${count === 1 ? "use" : "uses"}` : "";
}

export function DatasetLibraryDialog({
  api,
  principal,
  selectedId,
  loadSample,
  onClose,
  onBack,
  onSelect,
  onOpenRecord,
  guardNavigation = false,
}: {
  api: DatasetApi;
  principal: Principal;
  selectedId?: string;
  /** Opens a new, unsaved dataset filled in from a plugin's example. */
  loadSample?: () => Promise<PluginDatasetSample>;
  onClose: () => void;
  onSelect?: (id: string) => void;
  onBack?: () => void;
  onOpenRecord?: (id: string) => void;
  guardNavigation?: boolean;
}) {
  const [records, setRecords] = useState<DatasetSummary[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [record, setRecord] = useState<DatasetRecord | null>(null);
  const [editing, setEditing] = useState(Boolean(selectedId || loadSample));
  const [sampleReads, setSampleReads] = useState(0);
  const [release, setRelease] = useState<AnyDatasetRelease>(emptyDatasetRelease);
  /** The approved version that the open draft is compared with. */
  const [corrected, setCorrected] = useState<AnyDatasetRelease | null>(null);
  /** Each new release of a table starts without the last file, so its rows cannot come back with a new date. */
  const [uploadSession, setUploadSession] = useState(0);
  const [title, setTitle] = useState("");
  const [useCount, setUseCount] = useState(0);
  const [totalUseCount, setTotalUseCount] = useState(0);
  const [uses, setUses] = useState<DatasetUse[]>([]);
  const [refresh, setRefresh] = useState<DatasetRefreshSummary | null>(null);
  const [dirty, setDirty] = useState(false);
  const [activity, setActivity] = useState<"reading" | "writing" | null>("reading");
  const busy = activity !== null;
  const [fileReading, setFileReading] = useState<FileReading>("done");
  const readingFile = fileReading === "reading";
  // An exit would lose a file that is not in the table yet.
  const unsaved = dirty || fileReading !== "done";
  // A read holds no work, so a person can leave while it runs.
  const writing = activity === "writing";
  // Each new page and each write starts a new turn. A read that answers after its turn changes nothing.
  const turn = useRef(0);
  const [operation, setOperation] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [discard, setDiscard] = useState<"close" | "list" | null>(null);
  const [draftStarted, setDraftStarted] = useState(false);
  const [decision, setDecision] = useState<"discard" | "archive" | null>(null);
  const [discardReason, setDiscardReason] = useState("");
  const [viewedReason, setViewedReason] = useState("");
  const [owners, setOwners] = useState<{ uid: string; name: string }[] | null>(null);
  const [ownerCursor, setOwnerCursor] = useState<string | null>(null);
  const [ownerChoice, setOwnerChoice] = useState("");
  const [releases, setReleases] = useState<DatasetReleaseHead[]>([]);
  const [releasesWaiting, setReleasesWaiting] = useState(false);
  const [releaseCursor, setReleaseCursor] = useState<string | null>(null);
  // "waiting" holds the rows until the list arrives. "viewing" replaces them with the draft's notice.
  const [discardedDrafts, setDiscardedDrafts] = useState<DiscardedDatasetDraft[] | "waiting" | "viewing" | null>(null);
  const [discardedBefore, setDiscardedBefore] = useState<number | null>(null);
  const discardedNotice = useRef<HTMLDivElement>(null);
  const discardedTrigger = useRef<HTMLButtonElement>(null);
  const returnToDiscarded = useRef(false);
  const discardReturnFocus = useRef<{ element: HTMLElement; fallback: "close" | "back" | null } | null>(null);
  const createdRecordAddress = useRef<string | null>(null);
  const savedRecordAddress = useRef<string | null>(null);
  useEffect(() => {
    if (busy || dirty || !createdRecordAddress.current || !onOpenRecord) return;
    const id = createdRecordAddress.current;
    createdRecordAddress.current = null;
    savedRecordAddress.current = id;
    onOpenRecord(id);
  }, [busy, dirty, onOpenRecord]);
  const pendingKey = useRef<{ signature: string; id: string } | null>(null);
  const errorBox = useRef<HTMLDivElement>(null);
  const decisionConfirm = useRef<HTMLElement>(null);
  const discardTrigger = useRef<HTMLButtonElement>(null);
  const archiveTrigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!decision) return;
    decisionConfirm.current?.focus({ preventScroll: true });
    decisionConfirm.current?.scrollIntoView?.({ block: "nearest" });
  }, [decision]);
  const library = useRef<HTMLDivElement>(null);
  const returnToRecord = useRef<string | null>(null);
  const backTrigger = useRef<HTMLButtonElement>(null);
  const editorFields = useRef<HTMLFieldSetElement>(null);
  const errorId = useId();
  const canCreate = can(principal, "content.create", { ownerId: principal.id, unassignedDraft: true });
  const canEdit = !record || record.canEdit;
  const viewingDiscarded = discardedDrafts === "viewing";
  const comparedId = record ? comparedReleaseId(record, release) : null;
  const comparing = Boolean(comparedId && !viewingDiscarded && (draftStarted || record?.state !== "approved"));
  const rightsReminder = datasetRightsReminder(release.reuse);
  // Without an approved release to go back to, a discard archives the dataset. The server names who may do that.
  const discardArchives = Boolean(record && !record.approvedReleaseId);
  const canDiscard = Boolean(
    record &&
    !dirty &&
    (discardArchives ? record.canDiscard : record.canEdit && ["draft", "review"].includes(record.state)),
  );
  // Each step replaces the button that had focus, so focus moves to what took its place.
  useEffect(() => {
    if (viewingDiscarded) discardedNotice.current?.focus();
    else if (returnToDiscarded.current && !busy) {
      returnToDiscarded.current = false;
      discardedTrigger.current?.focus();
    }
  }, [viewingDiscarded, busy]);
  const canChange =
    canEdit &&
    !viewingDiscarded &&
    (!record || record.state !== "approved" || draftStarted) &&
    (!selectedId || Boolean(record));
  useEffect(() => {
    if (editing || busy || !returnToRecord.current) return;
    library.current?.querySelector<HTMLElement>(`[data-dataset-open="${CSS.escape(returnToRecord.current)}"]`)?.focus();
    returnToRecord.current = null;
  }, [editing, busy]);
  useEffect(() => {
    if (discard || busy || !discardReturnFocus.current) return;
    const { element, fallback } = discardReturnFocus.current;
    discardReturnFocus.current = null;
    const dialog = editorFields.current?.closest("dialog");
    const target = element.isConnected
      ? element
      : fallback === "close"
        ? dialog?.querySelector<HTMLElement>("[data-action=close]")
        : fallback === "back"
          ? backTrigger.current
          : null;
    if (target?.isConnected && focusIsLost()) target.focus();
  }, [busy, discard]);
  // A save made to leave waits for the file, then saves the release that holds its rows.
  const exitSaves = useRef<(() => void)[]>([]);
  const exitSave = useRef<() => Promise<boolean>>(async () => false);
  useLayoutEffect(() => {
    // A save cannot hold a file that is not in the table, so the person places it or chooses to leave without it.
    exitSave.current = async () => fileReading !== "unplaced" && save(true);
  });
  useEffect(() => {
    if (!readingFile) for (const resume of exitSaves.current.splice(0)) resume();
  }, [readingFile]);
  useRegisterContentQuickEditGuard({
    label: title || "Dataset",
    dirty: unsaved,
    saving: writing,
    save: async () => {
      if (readingFile) await new Promise<void>((resume) => exitSaves.current.push(resume));
      return { status: (await exitSave.current()) ? "saved" : "failed" };
    },
  });
  useEffect(() => {
    for (const input of editorFields.current?.querySelectorAll<HTMLElement>("[data-dataset-invalid]") ?? []) {
      input.removeAttribute("aria-invalid");
      input.removeAttribute("aria-describedby");
      input.removeAttribute("data-dataset-invalid");
    }
    if (!error) return;
    let path = error.split(":", 1)[0];
    const dialog = errorBox.current?.closest("dialog");
    let field = dialog?.querySelector<HTMLElement>(`[data-dataset-path="${CSS.escape(path)}"]`);
    while (!field && path.includes(".")) {
      path = path.slice(0, path.lastIndexOf("."));
      field = dialog?.querySelector<HTMLElement>(`[data-dataset-path="${CSS.escape(path)}"]`);
    }
    const details = field?.closest("details");
    if (details) details.open = true;
    const input = field?.matches("input,textarea,select")
      ? field
      : field?.querySelector<HTMLElement>("input,textarea,select");
    if (input) {
      input.setAttribute("aria-invalid", "true");
      input.setAttribute("aria-describedby", errorId);
      input.setAttribute("data-dataset-invalid", "true");
      input.focus();
    } else errorBox.current?.focus();
  }, [error, errorId]);

  function showUses(result: Awaited<ReturnType<typeof api.get>>) {
    setUseCount(result.affectedUseCount ?? result.useCount);
    setTotalUseCount(result.useCount);
    setUses(result.uses ?? []);
  }
  /** A new release and a correction update different figures, so a stored change of the draft needs its own count. */
  async function recount(id: string) {
    // The change is stored, also when this read fails. The next approval reads the count again.
    const fresh = await api.get(id).catch(() => null);
    if (fresh) showUses(fresh);
  }
  function accept(next: DatasetRecord) {
    setRecord(next);
    setTitle(next.title);
    setRelease(next.workingRelease);
    setDirty(false);
    setFileReading("done");
    setEditing(true);
    setReleases([]);
    setReleaseCursor(null);
    setDiscardedDrafts(null);
    pendingKey.current = null;
    setDraftStarted(false);
    setOwners(null);
    setDecision(null);
    setRecords((current) => [next, ...current.filter((item) => item.id !== next.id)]);
  }
  async function run(task: () => Promise<void>, action = "dataset") {
    // A save made to leave does not wait for a read.
    if (writing) return false;
    turn.current += 1;
    setActivity("writing");
    setOperation(action);
    setError("");
    setNotice("");
    try {
      await task();
      return true;
    } catch (error) {
      setError(error instanceof Error ? error.message : "The dataset request failed. Try again.");
      return false;
    } finally {
      setActivity(null);
    }
  }
  async function read<T>(
    request: (current: () => boolean) => Promise<T>,
    show: (result: T) => void,
    action = "dataset",
    failed?: () => void,
  ) {
    if (busy) return;
    const started = ++turn.current;
    const current = () => turn.current === started;
    setActivity("reading");
    setOperation(action);
    setError("");
    setNotice("");
    try {
      const result = await request(current);
      if (current()) show(result);
    } catch (error) {
      if (!current()) return;
      setError(error instanceof Error ? error.message : "The dataset request failed. Try again.");
      failed?.();
    } finally {
      if (current()) setActivity(null);
    }
  }
  useEffect(() => {
    if (selectedId && savedRecordAddress.current === selectedId) {
      savedRecordAddress.current = null;
      return;
    }
    let current = true;
    turn.current += 1;
    setActivity("reading");
    setEditing(Boolean(selectedId || loadSample));
    setRecord(null);
    setDiscardedDrafts(null);
    // Whoever left the last page with changes already chose to discard them.
    setDirty(false);
    setError("");
    setNotice("");
    setUseCount(0);
    setTotalUseCount(0);
    setUses([]);
    setRefresh(null);
    const request = selectedId
      ? api.get(selectedId).then(async (result) => {
          const approved = await readCorrected(api, result.dataset);
          if (!current) return;
          accept(result.dataset);
          setCorrected(approved);
          showUses(result);
          if (result.dataset.refreshJobId) {
            const nextRefresh = (await api.refresh(result.dataset.id)).refresh;
            if (current) setRefresh(nextRefresh);
          }
        })
      : loadSample
        ? loadSample().then((sample) => {
            if (!current) return;
            setTitle(sample.title);
            setRelease({ ...sample.release, changeKind: "new_release" });
            setDraftStarted(true);
            setDirty(true);
            setNotice(
              "Filled in from the plugin's example. Nothing is saved yet. Check every value against its source, then save the draft.",
            );
          })
        : api.list().then((result) => {
            if (!current) return;
            setRecords(result.datasets);
            setCursor(result.nextCursor);
            setEditing(false);
            setRecord(null);
            setDiscardedDrafts(null);
            setDirty(false);
          });
    void request
      .catch((error) => {
        if (!current) return;
        setError(error instanceof Error ? error.message : "Datasets could not be loaded.");
        if (loadSample && !selectedId) setEditing(false);
      })
      .finally(() => {
        if (current) setActivity(null);
      });
    return () => {
      current = false;
    };
  }, [api, selectedId, loadSample, sampleReads]);
  useEffect(() => {
    if (!unsaved) return;
    const prevent = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", prevent);
    return () => window.removeEventListener("beforeunload", prevent);
  }, [unsaved]);
  function requestDiscard(destination: "close" | "list") {
    if (discard) return;
    const element = document.activeElement;
    if (element instanceof HTMLElement) {
      discardReturnFocus.current = {
        element,
        fallback: element.matches("[data-action=close]") ? "close" : element === backTrigger.current ? "back" : null,
      };
    }
    setDiscard(destination);
  }
  function close() {
    if (unsaved && !guardNavigation) requestDiscard("close");
    else onClose();
  }
  async function list() {
    if (busy) return;
    // The dataset is left before the list loads, so changes a person discarded stop counting at once.
    setEditing(false);
    setRecord(null);
    setDiscardedDrafts(null);
    setDirty(false);
    setDiscard(null);
    setUseCount(0);
    setTotalUseCount(0);
    setUses([]);
    setRefresh(null);
    await read(
      () => api.list(),
      (result) => {
        setRecords(result.datasets);
        setCursor(result.nextCursor);
      },
    );
  }
  function back() {
    returnToRecord.current = record?.id ?? null;
    if (onBack) onBack();
    else if (unsaved) requestDiscard("list");
    else void list();
  }
  async function open(id: string) {
    await read(async (current) => {
      const result = await api.get(id);
      const approved = await readCorrected(api, result.dataset);
      if (!current()) return null;
      // The dataset opens even when its update status cannot be read.
      accept(result.dataset);
      setCorrected(approved);
      showUses(result);
      setRefresh(null);
      return result.dataset.refreshJobId ? (await api.refresh(result.dataset.id)).refresh : null;
    }, setRefresh);
  }
  function key(body: unknown) {
    const signature = JSON.stringify(body);
    if (pendingKey.current?.signature !== signature) pendingKey.current = { signature, id: crypto.randomUUID() };
    return pendingKey.current.id;
  }
  // A save made to leave keeps the address: a change to it would cancel the exit that waits for the save.
  async function save(leaving = false) {
    return run(async () => {
      validateAnyDatasetRelease(release);
      const body = {
        title,
        release,
        ...(record ? { id: record.id, baseVersion: record.version } : {}),
        ...(release.changeKind === "correction" && record ? { releaseId: record.workingReleaseId } : {}),
      };
      const result = await api.save({ ...body, requestId: key(body) });
      if (!record && !leaving) createdRecordAddress.current = result.dataset.id;
      accept(result.dataset);
      if (record && !leaving) await recount(result.dataset.id);
      setNotice("Draft saved. Approved values stay in use until approval.");
    }, "save");
  }
  async function listReleases() {
    if (!record) return;
    setDiscardedDrafts(null);
    setReleasesWaiting(true);
    await read(
      () => api.releases(record.id),
      (result) => {
        setReleases(result.releases);
        setReleaseCursor(result.nextCursor ?? null);
      },
      "releases",
    );
    setReleasesWaiting(false);
  }
  async function listDiscardedDrafts() {
    if (!record) return;
    setReleases([]);
    setReleaseCursor(null);
    setDiscardedDrafts("waiting");
    await read(
      () => api.discardedDrafts(record.id),
      (result) => {
        setDiscardedDrafts(result.drafts);
        setDiscardedBefore(result.nextBefore);
      },
      "discardedDrafts",
      () => setDiscardedDrafts(null),
    );
  }
  /** Shows a discarded draft in the locked form. The dataset itself does not change. */
  async function viewDiscardedDraft({ version, reason }: DiscardedDatasetDraft) {
    if (!record) return;
    setDiscardedDrafts("viewing");
    setViewedReason(reason);
    await read(
      () => api.discardedDraft(record.id, version),
      (draft) => {
        setTitle(draft.title);
        setRelease(draft.release);
      },
      "discardedDrafts",
      leaveDiscardedDraft,
    );
  }
  function leaveDiscardedDraft() {
    if (!record) return;
    setTitle(record.title);
    setRelease(record.workingRelease);
    setDiscardedDrafts(null);
    returnToDiscarded.current = true;
  }
  async function transition(action: "discard" | "restore" | "review" | "approve" | "archive") {
    if (!record || dirty) return;
    await run(async () => {
      if (action === "approve" || action === "archive") {
        const fresh = await api.get(record.id);
        const affected = fresh.affectedUseCount ?? fresh.useCount;
        showUses(fresh);
        if (fresh.dataset.version !== record.version)
          throw new Error("This dataset changed. Reload it, then review it again.");
        if (action === "approve" ? affected !== useCount : fresh.useCount !== totalUseCount)
          throw new Error(
            action === "approve"
              ? `The number of figures that this approval updates changed from ${useCount} to ${affected}. Check it, then approve again.`
              : `The number of figures that use this dataset changed from ${totalUseCount} to ${fresh.useCount}. Check it, then archive again.`,
          );
      }
      const body = {
        action,
        id: record.id,
        baseVersion: record.version,
        ...(["approve", "archive"].includes(action)
          ? { expectedUseCount: action === "archive" ? totalUseCount : useCount }
          : {}),
        ...(action === "discard" && !discardArchives ? { reason: discardReason.trim() } : {}),
      };
      const result = await api.transition({ ...body, requestId: key(body) });
      accept(result.dataset);
      await recount(result.dataset.id);
      setRefresh(result.dataset.refreshJobId ? (await api.refresh(result.dataset.id)).refresh : null);
      setNotice(
        action === "discard"
          ? result.dataset.archived
            ? "Dataset discarded. A publisher or an admin can bring it back."
            : "Draft discarded. The dataset shows its approved release again."
          : action === "restore"
            ? "The dataset is back as a draft."
            : action === "review"
              ? "Review requested. The approved release stays in use."
              : action === "archive"
                ? "Dataset archived. Its history is retained."
                : "Dataset revision approved. Check the public update receipts below.",
      );
    }, action);
  }
  function retryComparison() {
    if (!record || !comparedId) return;
    void read(
      () => api.release(record.id, comparedId),
      (result) => setCorrected(result.release),
    );
  }
  function startNew(next: AnyDatasetRelease) {
    setUploadSession((session) => session + 1);
    setRecord(null);
    setDiscardedDrafts(null);
    setTitle("");
    setRelease(next);
    setCorrected(null);
    setUseCount(0);
    setTotalUseCount(0);
    setUses([]);
    setRefresh(null);
    setReleases([]);
    setReleaseCursor(null);
    setOwners(null);
    setDecision(null);
    setEditing(true);
    setDirty(false);
    setDraftStarted(true);
  }
  function startCorrection(releaseId: string, approved: AnyDatasetRelease, next: AnyDatasetRelease) {
    setUploadSession((session) => session + 1);
    setCorrected(approved);
    setRecord((current) => (current ? { ...current, workingReleaseId: releaseId } : current));
    setRelease(next);
    setDirty(true);
    setReleases([]);
    setReleaseCursor(null);
    setDraftStarted(true);
  }
  /** Fills a correction of the latest release with an earlier version. Nothing is saved or public yet. */
  async function putBack(item: DatasetReleaseHead) {
    const latestId = record?.approvedReleaseId;
    if (!record || !latestId) return;
    const undo = item.id === latestId;
    await read(
      () =>
        Promise.all([
          api.release(record.id, latestId),
          api.release(record.id, item.id, undo ? item.approvedRevision - 1 : undefined),
        ]),
      ([latest, earlier]) => {
        const note = undo
          ? "The numbers from before the last correction are back."
          : `The numbers for ${item.period.label}, released on ${item.releasedOn}, are back.`;
        startCorrection(latestId, latest.release, putBackRelease(latest.release, earlier.release, note));
        setNotice(
          "The earlier version is filled in. Nothing is saved yet. Check the changed values, then save the draft.",
        );
      },
      "putBack",
    );
  }
  const tableComparison =
    comparing && (release.changeKind === "new_release" || corrected)
      ? { approved: corrected, busy, onRetry: retryComparison }
      : undefined;
  const discardedDraftsButton = record?.discardedDraftCount ? (
    <Button ref={discardedTrigger} disabled={busy} onClick={() => void listDiscardedDrafts()}>
      Discarded drafts
    </Button>
  ) : null;
  return (
    <ControlSizingProvider size="standard">
      <ComponentEditorDialog
        open
        className="dataset-editor-dialog"
        closeActionLabel="Close"
        title={editing ? "Edit dataset" : "Datasets"}
        onClose={close}
        closeDisabled={writing}
        footerNote={
          editing ? "Save stays a draft. A review request is optional." : "Shared source records for Data figures."
        }
        footerActions={
          editing && canChange ? (
            <>
              <AsyncActionButton
                variant="primary"
                disabled={busy || readingFile || !title.trim() || !dirty}
                pending={busy && operation === "save"}
                pendingLabel="Saving draft…"
                label="Save draft"
                onClick={() => void save()}
              />
              {record?.state === "draft" ? (
                <AsyncActionButton
                  disabled={busy || readingFile || dirty}
                  pending={busy && operation === "review"}
                  pendingLabel="Requesting review…"
                  label="Request review"
                  onClick={() => void transition("review")}
                />
              ) : null}
              {record && record.state !== "approved" && record.canApprove ? (
                <Button
                  disabled={busy || readingFile || dirty || Boolean(refresh && refresh.status !== "success")}
                  onClick={() => void transition("approve")}
                >
                  {release.changeKind === "correction"
                    ? `Approve correction${updatedUsesText(useCount)}`
                    : `Approve release${updatedUsesText(useCount)}`}
                </Button>
              ) : null}
            </>
          ) : undefined
        }
      >
        {error ? (
          <div id={errorId} ref={errorBox} tabIndex={-1}>
            <InlineMessage tone="error">{datasetErrorText(error, isTableRelease(release))}</InlineMessage>
          </div>
        ) : null}
        {notice ? <InlineMessage tone="success">{notice}</InlineMessage> : null}
        {busy && editing ? (
          <p role="status" className={["discardedDrafts", "releases"].includes(operation) ? "sr-only" : undefined}>
            {operation === "approve"
              ? "Approving this release…"
              : operation === "archive"
                ? "Archiving this dataset…"
                : operation === "assign"
                  ? "Changing the dataset owner…"
                  : operation === "review"
                    ? "Requesting review…"
                    : operation === "save"
                      ? "Saving this draft…"
                      : "Loading dataset details…"}
          </p>
        ) : null}
        {discard ? (
          <UnsavedChangesPrompt
            question="Discard unsaved dataset changes?"
            disabled={writing || (busy && discard === "list")}
            onKeep={() => setDiscard(null)}
            onDiscard={() => {
              discardReturnFocus.current = null;
              if (discard === "list") void list();
              else onClose();
            }}
          />
        ) : null}
        {busy && !editing ? <p role="status">Loading datasets…</p> : null}
        {error && !editing ? (
          <Button disabled={busy} onClick={() => (loadSample ? setSampleReads((reads) => reads + 1) : void list())}>
            Try again
          </Button>
        ) : null}
        {!editing ? (
          <div ref={library} className="dataset-library">
            {canCreate ? (
              <div className="button-row">
                <Button disabled={busy} onClick={() => startNew(emptyDatasetRelease())}>
                  New dataset
                </Button>
                <Button disabled={busy} onClick={() => startNew(emptyDatasetTableRelease())}>
                  New table
                </Button>
              </div>
            ) : null}
            {!busy && records.length === 0 ? <p>No datasets yet. Create a source record, then approve it.</p> : null}
            <ul className="dataset-library-list">
              {records.map((item) => (
                <li key={item.id}>
                  <span>
                    <strong>{item.title}</strong>{" "}
                    <StatusBadge tone="neutral">{item.archived ? "Archived" : item.state}</StatusBadge>
                  </span>
                  <Button
                    data-dataset-open={item.id}
                    disabled={busy}
                    onClick={() => (onOpenRecord ? onOpenRecord(item.id) : void open(item.id))}
                  >
                    {item.canEdit ? "Edit dataset" : "View dataset"}
                  </Button>
                  {onSelect && item.approvedReleaseId && !item.archived && item.kind !== "table" ? (
                    <Button disabled={busy} onClick={() => onSelect(item.id)}>
                      Choose
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
            {cursor ? (
              <Button
                disabled={busy}
                onClick={() =>
                  void read(
                    () => api.list(cursor),
                    (result) => {
                      setRecords((current) => [...current, ...result.datasets]);
                      setCursor(result.nextCursor);
                    },
                  )
                }
              >
                Load more datasets
              </Button>
            ) : null}
          </div>
        ) : loadSample && !selectedId && !record && !draftStarted ? null : !selectedId || record ? (
          <>
            <div className="dataset-editor-heading">
              <div className="dataset-editor-bar">
                <Button ref={backTrigger} disabled={busy} onClick={back}>
                  Back to datasets
                </Button>
                {onSelect && record?.approvedReleaseId && !record.archived && !isTableRelease(release) ? (
                  <Button disabled={busy || dirty} onClick={() => onSelect(record.id)}>
                    Choose this dataset
                  </Button>
                ) : null}
                <p className="dataset-owner-status">
                  <span>Owner: {record?.ownerUid === principal.id ? "You" : (record?.ownerName ?? "You")}</span>
                  <StatusBadge tone="neutral">
                    {record?.archived ? "Archived" : dirty ? "Unsaved draft" : (record?.state ?? "New draft")}
                  </StatusBadge>
                </p>
                {record && can(principal, "content.edit.any", {}) && !record.archived ? (
                  <Button
                    disabled={busy || unsaved}
                    onClick={() =>
                      void read(
                        () => api.owners(),
                        (result) => {
                          setOwners(result.owners);
                          setOwnerCursor(result.nextCursor);
                          setOwnerChoice(record.ownerUid);
                        },
                      )
                    }
                  >
                    Change owner
                  </Button>
                ) : null}
              </div>
              {owners && record ? (
                <div className="dataset-fields">
                  <label className="dataset-field">
                    <span>Staff owner</span>
                    <Select value={ownerChoice} onChange={(event) => setOwnerChoice(event.target.value)}>
                      <option value="">Choose a staff author</option>
                      {owners.map((owner) => (
                        <option key={owner.uid} value={owner.uid}>
                          {owner.name}
                        </option>
                      ))}
                    </Select>
                  </label>
                  {ownerCursor ? (
                    <Button
                      disabled={busy}
                      onClick={() =>
                        void read(
                          () => api.owners(ownerCursor),
                          (result) => {
                            setOwners((current) => [...(current ?? []), ...result.owners]);
                            setOwnerCursor(result.nextCursor);
                          },
                        )
                      }
                    >
                      Load more staff authors
                    </Button>
                  ) : null}
                  <Button
                    disabled={busy || unsaved || !ownerChoice || ownerChoice === record.ownerUid}
                    onClick={() =>
                      void run(async () => {
                        const body = { id: record.id, baseVersion: record.version, ownerUid: ownerChoice };
                        accept((await api.assign({ ...body, requestId: key(body) })).dataset);
                        setNotice("Dataset owner changed.");
                      }, "assign")
                    }
                  >
                    Assign owner
                  </Button>
                </div>
              ) : null}
            </div>
            {totalUseCount > 0 ? (
              <p className="dataset-use-summary">
                This dataset has {totalUseCount} published {totalUseCount === 1 ? "figure" : "figures"}.
                {record?.state !== "approved" && !unsaved ? ` Approval updates ${useCount} of them.` : ""}
              </p>
            ) : (
              <p className="dataset-use-summary">
                {!isTableRelease(release)
                  ? "No published figures use this record."
                  : record?.approvedReleaseId
                    ? "This table is ready for a lookup on a page. No page shows it yet."
                    : "No page shows this table yet."}
              </p>
            )}
            {refresh ? (
              <InlineMessage
                tone={refresh.status === "success" ? "success" : refresh.failedOwnerCount > 0 ? "warning" : "info"}
              >
                <p>
                  {refresh.status === "success"
                    ? `Public update verified for all ${refresh.expectedOwnerCount} content records.`
                    : `Public update ${refresh.status}. Verified ${refresh.verifiedOwnerCount + refresh.supersededOwnerCount} of ${refresh.expectedOwnerCount} content records; ${refresh.failedOwnerCount} need attention.`}
                </p>
                {refresh.siteWideRunning ? <p>Search, lists and feeds follow in a few minutes.</p> : null}
                {refresh.status !== "success" && record && record.state !== "approved" && record.canApprove ? (
                  <p>You can approve this version after the last public update is verified.</p>
                ) : null}
                {refresh.expectedOwnerCount > 0 ? (
                  <p>Review the surrounding text in each affected content record.</p>
                ) : null}
                <div className="button-row">
                  <Button
                    disabled={busy}
                    onClick={() =>
                      void read(async (current) => {
                        const { refresh } = await api.refresh(record!.id);
                        if (current()) setRefresh(refresh);
                        return api.get(record!.id);
                      }, showUses)
                    }
                  >
                    Check public update
                  </Button>
                  {refresh.failedOwnerCount > 0 && can(principal, "datasets.approve", {}) ? (
                    <Button
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          if (!record) return;
                          await api.retry(record.id);
                          setRefresh((await api.refresh(record.id)).refresh);
                        })
                      }
                    >
                      Retry failed updates
                    </Button>
                  ) : null}
                </div>
                {refresh.owners.length ? (
                  <ul>
                    {refresh.owners.map((owner, index) => (
                      <li key={index}>
                        {owner.title}: {owner.status}
                        {owner.error ? `: ${owner.error}` : ""}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </InlineMessage>
            ) : null}
            {uses.length ? (
              <details>
                <summary>Where this dataset is used ({uses.length})</summary>
                <ul>
                  {uses.map((use, index) => (
                    <li key={index}>
                      {use.publicPath && /^\/[a-z0-9/-]+\/$/.test(use.publicPath) ? (
                        <a href={use.publicPath} target="_blank" rel="noopener noreferrer">
                          {use.title} (opens in new tab)
                        </a>
                      ) : (
                        use.title
                      )}{" "}
                      · {use.policy}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
            {record && !record.archived && rightsReminder ? <p className="field-hint">{rightsReminder}</p> : null}
            {/* A new approval or a different record starts the check again. */}
            {record ? (
              <DatasetDownloads
                key={`${record.id}:${record.version}:${totalUseCount > 0}`}
                api={api}
                record={record}
                used={totalUseCount > 0}
              />
            ) : null}
            {record?.state === "approved" && !dirty && !viewingDiscarded ? (
              <div className="button-row dataset-release-actions">
                <Button
                  disabled={busy || !canEdit}
                  onClick={() =>
                    void read(
                      async () => {
                        if (!record.approvedReleaseId)
                          throw new Error("The latest approved reporting release is unavailable.");
                        return api.release(record.id, record.approvedReleaseId);
                      },
                      (latest) => {
                        // The last release's next date is this release, so the owner sets a new one.
                        const next = { nextReleaseOn: undefined, changeKind: "new_release", changeNote: "" } as const;
                        setCorrected(latest.release);
                        setUploadSession((session) => session + 1);
                        // A table keeps its columns, not its rows, so last year's numbers cannot get a new date.
                        setRelease(
                          isTableRelease(latest.release)
                            ? { ...latest.release, ...next, rows: [], groups: undefined, total: undefined }
                            : { ...latest.release, ...next },
                        );
                        setReleases([]);
                        setReleaseCursor(null);
                        setDiscardedDrafts(null);
                        setDirty(true);
                        setDraftStarted(true);
                      },
                    )
                  }
                >
                  Start next reporting release
                </Button>
                <Button disabled={busy || !canEdit} onClick={() => void listReleases()}>
                  Correct a reporting release
                </Button>
                {discardedDraftsButton}
              </div>
            ) : null}
            {record && record.state !== "approved" && !dirty && !viewingDiscarded && discardedDraftsButton ? (
              <div className="button-row dataset-release-actions">{discardedDraftsButton}</div>
            ) : null}
            {viewingDiscarded ? (
              <div ref={discardedNotice} tabIndex={-1} className="dataset-discarded-notice">
                <InlineMessage tone="info">
                  <p>The fields below show a discarded draft. You can read it, but not change it.</p>
                  {viewedReason ? <p>Reason: {viewedReason}</p> : null}
                  <div className="button-row">
                    <Button disabled={busy} onClick={leaveDiscardedDraft}>
                      Back to the current version
                    </Button>
                  </div>
                </InlineMessage>
              </div>
            ) : discardedDrafts && !dirty ? (
              <ul className="dataset-library-list" aria-label="Discarded drafts">
                {discardedDrafts === "waiting"
                  ? Array.from({ length: Math.min(record?.discardedDraftCount ?? 0, 20) }, (_, index) => (
                      <li key={index} aria-hidden="true">
                        <span className="dataset-discarded-draft">
                          <SkeletonText width="8rem" />
                          <small>
                            <SkeletonText width="14rem" />
                          </small>
                          <small>
                            <SkeletonText width="10rem" />
                          </small>
                        </span>
                        <Button disabled>View this draft</Button>
                      </li>
                    ))
                  : discardedDrafts.map((draft) => (
                      <li key={draft.version}>
                        <span className="dataset-discarded-draft">
                          <span>{draft.period || draft.label || "No period yet"}</span>
                          <small>
                            Discarded {new Date(draft.discardedAt).toLocaleDateString("en-US", { dateStyle: "medium" })}{" "}
                            by {draft.discardedByName}
                          </small>
                          <small className="dataset-discard-reason">
                            {draft.reason ? `Reason: ${draft.reason}` : "No reason recorded"}
                          </small>
                        </span>
                        <Button disabled={busy} onClick={() => void viewDiscardedDraft(draft)}>
                          View this draft
                        </Button>
                      </li>
                    ))}
              </ul>
            ) : null}
            {Array.isArray(discardedDrafts) && discardedBefore && !dirty ? (
              <Button
                disabled={busy}
                onClick={() =>
                  void read(
                    () => api.discardedDrafts(record!.id, discardedBefore),
                    (result) => {
                      setDiscardedDrafts([...discardedDrafts, ...result.drafts]);
                      setDiscardedBefore(result.nextBefore);
                    },
                    "discardedDrafts",
                  )
                }
              >
                Load more discarded drafts
              </Button>
            ) : null}
            {releasesWaiting || releases.length ? (
              <div className="dataset-release-scroll" role="region" aria-label="Reporting releases" tabIndex={0}>
                {releases.length ? (
                  <ul className="dataset-library-list dataset-release-list">
                    {latestReleaseFirst(releases, record?.approvedReleaseId).map((item) => (
                      <li key={item.id}>
                        <span id={`${errorId}-release-${item.id}`}>
                          {item.id === record?.approvedReleaseId ? <strong>Latest release · </strong> : null}
                          {item.label} · {item.period.label} · Released {item.releasedOn} · Revision{" "}
                          {item.approvedRevision}
                          <small className="dataset-release-approval">
                            {item.approvedAt
                              ? `Approved ${new Date(item.approvedAt).toLocaleDateString("en-US", { dateStyle: "medium" })} by ${item.approvedByName}`
                              : "Approval date not recorded"}
                            {item.changeNote ? ` · ${item.changeNote}` : null}
                          </small>
                        </span>
                        <div className="button-row">
                          <Button
                            disabled={busy}
                            onClick={() =>
                              void read(
                                () => api.release(record!.id, item.id),
                                (result) =>
                                  startCorrection(item.id, result.release, {
                                    ...result.release,
                                    changeKind: "correction",
                                    changeNote: "",
                                  }),
                              )
                            }
                          >
                            Correct this release
                          </Button>
                          {item.id !== record?.approvedReleaseId || item.approvedRevision > 1 ? (
                            <Button
                              aria-describedby={`${errorId}-release-${item.id}`}
                              disabled={busy}
                              onClick={() => void putBack(item)}
                            >
                              {item.id === record?.approvedReleaseId
                                ? `Put revision ${item.approvedRevision - 1} back`
                                : "Put this version back"}
                            </Button>
                          ) : null}
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p>Loading reporting releases…</p>
                )}
                {releaseCursor && record ? (
                  <Button
                    disabled={busy}
                    onClick={() =>
                      void read(
                        () => api.releases(record.id, releaseCursor),
                        (result) => {
                          setReleases((current) => [...current, ...result.releases]);
                          setReleaseCursor(result.nextCursor ?? null);
                        },
                        "releases",
                      )
                    }
                  >
                    Load more reporting releases
                  </Button>
                ) : null}
              </div>
            ) : null}
            {comparing && release.changeKind === "correction" ? (
              <DatasetChangedValues approved={corrected} release={release} busy={busy} onRetry={retryComparison} />
            ) : null}
            <fieldset ref={editorFields} disabled={busy || !canChange} className="dataset-fields">
              <label className="dataset-field" data-dataset-path="title">
                <span>Dataset title</span>
                <TextInput
                  maxLength={300}
                  value={title}
                  onChange={(event) => {
                    setTitle(event.target.value);
                    setDirty(true);
                  }}
                />
              </label>
              <p>
                {release.changeKind === "correction"
                  ? "Correction to the selected reporting release. Explain every change in the change note."
                  : "New release. Figures set to follow the latest approved version will update after this release is approved."}
              </p>
              {isTableRelease(release) ? (
                <DatasetTableFields
                  // A discarded draft is another release, so a file for the current one ends here.
                  key={`${uploadSession}-${viewingDiscarded}`}
                  value={release}
                  comparison={canChange ? tableComparison : undefined}
                  onReading={setFileReading}
                  onChange={(next) => {
                    setRelease(next);
                    setDirty(true);
                  }}
                />
              ) : (
                <DatasetReleaseFields
                  value={release}
                  onChange={(next) => {
                    setRelease(next);
                    setDirty(true);
                  }}
                />
              )}
            </fieldset>
            {/* The form is locked for a reader, and a locked form would lock Try again too. */}
            {!canChange && tableComparison && isTableRelease(release) ? (
              <DatasetTableChanges {...tableComparison} release={release} />
            ) : null}
            {record?.canRestore ? (
              <div className="dataset-archive-action">
                <div className="button-row">
                  <Button disabled={busy} onClick={() => void transition("restore")}>
                    Bring back this dataset
                  </Button>
                </div>
              </div>
            ) : null}
            {!viewingDiscarded && (canDiscard || (record?.canArchive && !dirty)) ? (
              <div className="dataset-archive-action">
                <div className="button-row">
                  {canDiscard ? (
                    <Button
                      ref={discardTrigger}
                      disabled={busy}
                      onClick={() => {
                        setDiscardReason("");
                        setDecision("discard");
                      }}
                    >
                      {discardArchives ? "Discard dataset" : "Discard draft"}
                    </Button>
                  ) : null}
                  {record?.canArchive ? (
                    <Button
                      ref={archiveTrigger}
                      variant="danger"
                      disabled={busy || Boolean(refresh && refresh.status !== "success")}
                      onClick={() => setDecision("archive")}
                    >
                      Archive dataset
                    </Button>
                  ) : null}
                </div>
                {decision ? (
                  <section
                    ref={decisionConfirm}
                    tabIndex={-1}
                    aria-label={
                      decision === "discard"
                        ? `${discardArchives ? "Discard dataset" : "Discard draft"} confirmation`
                        : "Archive dataset confirmation"
                    }
                    className="dataset-decision"
                  >
                    <InlineMessage tone="warning">
                      <p>
                        {decision === "discard" && discardArchives
                          ? "Discard this dataset? It was never approved, so no public figure changes. Boardwalk archives it with its values, and only a publisher or an admin can bring it back."
                          : decision === "discard"
                            ? "Discard this draft? The dataset goes back to its approved release, and public figures do not change. You can still read the draft under Discarded drafts, but you cannot get it back. The dataset's title stays as it is now."
                            : `Archive this dataset and remove its ${totalUseCount} public figures? Its approved history stays private and available to staff.`}
                      </p>
                    </InlineMessage>
                    {/* Outside the message, because staff hear its text again when that text changes. */}
                    {decision === "discard" && !discardArchives ? (
                      <label className="dataset-field">
                        Reason
                        <Textarea
                          rows={2}
                          maxLength={500}
                          required
                          value={discardReason}
                          onChange={(event) => setDiscardReason(event.target.value)}
                        />
                      </label>
                    ) : null}
                    <div className="button-row">
                      <Button
                        variant="danger"
                        disabled={busy || (decision === "discard" && !discardArchives && !discardReason.trim())}
                        onClick={() => void transition(decision)}
                      >
                        {decision === "discard" ? "Confirm discard" : "Confirm archive"}
                      </Button>
                      <Button
                        onClick={() => {
                          setDecision(null);
                          (decision === "discard" ? discardTrigger : archiveTrigger).current?.focus();
                        }}
                      >
                        Cancel
                      </Button>
                    </div>
                  </section>
                ) : null}
              </div>
            ) : null}
          </>
        ) : (
          <div className="button-row">
            <Button disabled={busy} onClick={() => void open(selectedId!)}>
              Try again
            </Button>
            <Button onClick={back}>Back to datasets</Button>
          </div>
        )}
      </ComponentEditorDialog>
    </ControlSizingProvider>
  );
}

/**
 * The dataset window over any page, with its state in that page's address. The whole visit is one step in the
 * browser's history, so Back closes the window and never returns to an example that is already saved.
 */
export default function ConnectedDatasetLibrary({
  principal,
  onSelect,
}: {
  principal: Principal;
  /** Offers Choose on approved datasets. The window closes after a choice. */
  onSelect?: (id: string) => void;
}) {
  const { getIdToken } = useAuth();
  const api = useMemo(() => datasetApi(getIdToken), [getIdToken]);
  const [params, setParams] = useSearchParams();
  const pluginId = params.get("samplePlugin");
  const datasetKey = params.get("sampleDataset");
  const loadSample = useMemo(
    () => (pluginId && datasetKey ? () => pluginApi(getIdToken).datasetSample({ pluginId, datasetKey }) : undefined),
    [getIdToken, pluginId, datasetKey],
  );
  const change = (edit: (next: URLSearchParams) => void, state?: object) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        edit(next);
        return next;
      },
      { replace: true, state },
    );
  const leaveSample = (next: URLSearchParams) => {
    next.delete("samplePlugin");
    next.delete("sampleDataset");
  };
  const close = () =>
    change((next) => {
      for (const name of DATASET_DIALOG_PARAMS) next.delete(name);
    });
  return (
    <DatasetLibraryDialog
      api={api}
      principal={principal}
      guardNavigation
      onOpenRecord={(id) =>
        change((next) => {
          leaveSample(next);
          next.set("dataset", id);
        }, SAVED_DATASET_STATE)
      }
      selectedId={params.get("dataset") ?? undefined}
      loadSample={loadSample}
      onClose={close}
      onSelect={
        onSelect
          ? (id) => {
              onSelect(id);
              close();
            }
          : undefined
      }
      onBack={
        params.has("dataset") || loadSample
          ? () =>
              change((next) => {
                next.delete("dataset");
                leaveSample(next);
              })
          : undefined
      }
    />
  );
}
