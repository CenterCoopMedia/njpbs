import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useHref, useLocation, useNavigate } from "react-router";
import { can, type Resource } from "../../../packages/content-core/src/rbac";
import { useContentQuickActions, useContentQuickEditGuard } from "../context/ContentQuickActionsContext";
import { usePublicContentRoute } from "../context/PublicContentStatusContext";
import { publicSiteUrl } from "../lib/dev-origins";
import { HttpError } from "../lib/functions";
import { editRecordPath } from "../lib/routes";
import { BrowseRowActions, type BrowseRowMenuItem } from "./BrowseRowActions";
import { useSuccessNotice, type SuccessNoticeController } from "./ui/SuccessNoticeRegion";
import { AsyncActionButton, Button, InlineMessage } from "./ui/Primitives";
import "./ContentRowActions.css";

/** One list row's document, as the list already knows it. */
export interface ContentRowTarget {
  collection: "cmsPages" | "cmsPosts";
  id: string;
  /** "post" can be duplicated; the server copies posts only. */
  kind: string;
  title: string;
  status?: string;
  version?: number;
  liveSourceVersion?: number;
  editorPath: string;
  /** Pages carry their live address in the list. Omitted, the row asks the public site status. */
  liveUrl?: string | null;
  resource: Resource;
}

type Confirming = "unpublish" | "archive";

const CONFIRM_COPY: Record<
  Confirming,
  { title: (name: string) => string; body: string; label: string; pending: string }
> = {
  unpublish: {
    title: (name) => `Revert “${name}” to draft?`,
    body: "It comes off the public site at the next update. Its text, history and comments stay, and you can publish it again later.",
    label: "Revert to draft",
    pending: "Reverting…",
  },
  archive: {
    title: (name) => `Move “${name}” to recycle bin?`,
    body: "It leaves this list. If it is live or scheduled, it comes off the public site and its schedule ends. You can restore it from the recycle bin as a draft, then publish it again.",
    label: "Move to recycle bin",
    pending: "Moving…",
  },
};

function readVersion(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 ? value : undefined;
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** The server explains each refusal, such as a changed version or a page it cannot remove. */
function failureMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/**
 * The row's Edit button and inline actions, plus a "..." menu with what the row does not show:
 * view and copy links, duplicate, version history, revert to draft and move to recycle bin. Every
 * change goes through the same server endpoints as the editor, which check the row's version, so a
 * repeated or late request changes nothing twice.
 */
export function ContentRowActions({
  target,
  primaryAction,
  children,
  liveInRow = false,
  details,
  origin,
  persistentEditorDirty = false,
  onChanged,
}: {
  target: ContentRowTarget;
  primaryAction: ReactNode;
  children?: ReactNode;
  /** The row shows its own View live link where inline actions are visible. */
  liveInRow?: boolean;
  /** The row's Details toggle, repeated in the menu where the row hides it. */
  details?: { expanded: boolean; toggle: () => void };
  origin?: unknown;
  /** The full editor holds an unsaved draft. */
  persistentEditorDirty?: boolean;
  onChanged: () => void;
}) {
  const api = useContentQuickActions();
  const quickEdit = useContentQuickEditGuard();
  const notice = useSuccessNotice();
  const navigate = useNavigate();
  const editorHref = useHref(target.editorPath);
  const location = useLocation();
  const currentLocation = useRef(location.key);
  currentLocation.current = location.key;
  // A row that unmounts stops seeing location changes, so leaving it counts as moving on.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [confirming, setConfirming] = useState<Confirming | null>(null);
  const busy = useRef(false);
  const duplicateKeys = useRef(new Map<string, string>());

  const publiclyVisible = target.status === "published" || target.liveSourceVersion !== undefined;
  const route = usePublicContentRoute(
    target.liveUrl === undefined && publiclyVisible ? target.collection : undefined,
    target.id,
  );
  const liveUrl = target.liveUrl !== undefined ? target.liveUrl : route ? publicSiteUrl(route.path) : null;
  const principal = api?.principal;
  const version = readVersion(target.version);
  const changeable = api !== null && version !== undefined && target.status !== "archived";
  const canDuplicate =
    changeable &&
    target.kind === "post" &&
    principal !== undefined &&
    can(principal, "content.create", target.resource) &&
    (can(principal, "content.edit.any", target.resource) || can(principal, "content.edit.own", target.resource));
  const canUnpublish =
    changeable && publiclyVisible && principal !== undefined && can(principal, "content.unpublish", target.resource);
  const canArchive = changeable && principal !== undefined && can(principal, "content.delete", target.resource);
  // A lifecycle change reloads the list, which would close an open quick edit and lose its fields,
  // so it waits for unsaved work, as the quick edit's own lifecycle actions do.
  const unsavedWorkReason = () =>
    persistentEditorDirty
      ? "Save or discard the full editor draft first."
      : quickEdit.saving || quickEdit.hasUnsavedWork()
        ? "Save or discard your quick edits first."
        : undefined;
  const lifecycleHeld = unsavedWorkReason();

  async function copy(text: string, what: string) {
    try {
      await navigator.clipboard.writeText(text);
      notice.show(`${what} copied.`);
    } catch {
      notice.show(`${what} could not be copied. Copy it from the address bar instead.`, { tone: "error" });
    }
  }

  async function duplicate() {
    if (!api || version === undefined || busy.current) return;
    busy.current = true;
    // One key per saved version: a second press, or a retry after a lost response, returns the
    // first copy instead of making another.
    const sourceKey = `${target.id}:${version}`;
    const startedAt = currentLocation.current;
    const key = duplicateKeys.current.get(sourceKey) ?? globalThis.crypto.randomUUID();
    duplicateKeys.current.set(sourceKey, key);
    try {
      const copyDocument = await api.duplicatePost(target.id, version, key);
      duplicateKeys.current.delete(sourceKey);
      const copyId = readString(copyDocument.id);
      if (!copyId) throw new Error("The copy was made but did not report its id. Find it at the top of Posts.");
      const copyPath = editRecordPath("post", copyId);
      if (!mounted.current || currentLocation.current !== startedAt) {
        // Staff moved on while the copy was made, within the list or away from it. Do not pull
        // them away; the notice region also refuses late reports on a new screen, so the reloaded
        // list is where the copy shows.
        onChanged();
        return;
      }
      notice.show(`Draft copy of “${target.title}” created.`, { preserveOnNextRoute: true });
      navigate(copyPath, { state: origin });
    } catch (error) {
      // The server explains its refusals, such as a Spanish edition that cannot be copied.
      const reason = error instanceof Error && error.message ? error.message : "Try again.";
      notice.show(`“${target.title}” was not duplicated. ${reason}`, { tone: "error" });
    } finally {
      busy.current = false;
    }
  }

  /** `report` is the notice controller of the route where Undo was pressed. */
  async function restore(archived: Record<string, unknown>, report: SuccessNoticeController = notice) {
    const archivedVersion = readVersion(archived.version);
    if (!api || archivedVersion === undefined || busy.current) return;
    busy.current = true;
    try {
      await api.transition({
        collection: target.collection,
        id: target.id,
        action: "restore",
        baseVersion: archivedVersion,
      });
      report.show(`“${target.title}” is back as a draft.`);
    } catch (error) {
      report.show(failureMessage(error, `“${target.title}” was not restored. Restore it from the recycle bin.`), {
        tone: "error",
      });
    } finally {
      busy.current = false;
      onChanged();
    }
  }

  /** Resolves when the dialog should close; rejects with the message the dialog shows. */
  async function confirm(action: Confirming) {
    if (!api || version === undefined || busy.current) return;
    const held = unsavedWorkReason();
    if (held) throw new Error(held);
    busy.current = true;
    let failure: unknown = null;
    try {
      const result = await api.transition({
        collection: target.collection,
        id: target.id,
        action,
        baseVersion: version,
      });
      setConfirming(null);
      if (action === "archive") {
        const leftSite = publiclyVisible || target.status === "scheduled";
        notice.show(`“${target.title}” moved to recycle bin.${leftSite ? " Undo brings it back as a draft." : ""}`, {
          action: { label: "Undo", onClick: (current) => void restore(result, current) },
          // The reload can move a list that lost its last row back one page, which is a route change.
          preserveOnNextRoute: true,
        });
      } else {
        notice.show(`“${target.title}” is a draft again. The public site updates shortly.`);
      }
    } catch (error) {
      failure = error;
    } finally {
      busy.current = false;
      // Reload after every attempt: a lost response may still have changed the row.
      onChanged();
    }
    if (failure === null) return;
    const message = failureMessage(failure, `“${target.title}” was not changed. Try again.`);
    if (failure instanceof HttpError && failure.status === 409) {
      setConfirming(null);
      notice.show(message, { tone: "error" });
      return;
    }
    throw new Error(message);
  }

  const items: BrowseRowMenuItem[] = [
    {
      key: "view-live",
      label: "View live",
      icon: "external-link",
      group: "open",
      inRow: liveInRow,
      hidden: !liveUrl,
      onSelect: () => {
        if (liveUrl) window.open(liveUrl, "_blank", "noopener,noreferrer");
      },
    },
    {
      key: "details",
      label: details?.expanded ? "Hide details" : "Show details",
      icon: "info",
      group: "open",
      inRow: true,
      hidden: !details,
      onSelect: () => details?.toggle(),
    },
    {
      key: "history",
      label: "Version history",
      icon: "history",
      group: "open",
      // The editor path can carry a query (?figure=), so the hash is appended to the whole path.
      onSelect: () => navigate(`${target.editorPath}#history`, { state: origin }),
    },
    {
      key: "copy-live",
      label: "Copy live link",
      icon: "link",
      group: "copy",
      hidden: !liveUrl,
      onSelect: () => {
        if (liveUrl) void copy(liveUrl, "Live link");
      },
    },
    {
      key: "copy-editor",
      label: "Copy Boardwalk link",
      icon: "link",
      group: "copy",
      onSelect: () => void copy(new URL(editorHref, window.location.href).toString(), "Boardwalk link"),
    },
    {
      key: "duplicate",
      label: "Duplicate",
      description: "Opens a new draft copy",
      icon: "stack",
      group: "copy",
      hidden: !canDuplicate,
      onSelect: () => void duplicate(),
    },
    {
      key: "unpublish",
      label: "Revert to draft",
      description: "Takes it off the public site",
      icon: "undo",
      group: "change",
      hidden: !canUnpublish,
      disabledReason: lifecycleHeld,
      onSelect: () => setConfirming("unpublish"),
    },
    {
      key: "archive",
      label: "Move to recycle bin",
      icon: "trash",
      group: "delete",
      danger: true,
      hidden: !canArchive,
      disabledReason: lifecycleHeld,
      onSelect: () => setConfirming("archive"),
    },
  ];

  return (
    <>
      <BrowseRowActions name={target.title} primaryAction={primaryAction} items={items}>
        {children}
      </BrowseRowActions>
      {confirming ? (
        <RowActionConfirmDialog
          name={target.title}
          action={confirming}
          onConfirm={() => confirm(confirming)}
          onClose={() => setConfirming(null)}
        />
      ) : null}
    </>
  );
}

function RowActionConfirmDialog({
  name,
  action,
  onConfirm,
  onClose,
}: {
  name: string;
  action: Confirming;
  /** Rejects with an Error whose message the dialog shows. */
  onConfirm: () => Promise<void>;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const bodyId = useId();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const copy = CONFIRM_COPY[action];

  useEffect(() => {
    const element = dialog.current;
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (element && !element.open) {
      if (typeof element.showModal === "function") element.showModal();
      else element.setAttribute("open", "");
    }
    cancel.current?.focus();
    return () => {
      if (typeof element?.close === "function") element.close();
      if (trigger?.isConnected) trigger.focus();
    };
  }, []);

  async function run() {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      await onConfirm();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : `${name} was not changed. Try again.`);
      setPending(false);
    }
  }

  return createPortal(
    <dialog
      ref={dialog}
      className="row-action-dialog"
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      onCancel={(event) => {
        event.preventDefault();
        if (!pending) onClose();
      }}
      onKeyDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <h2 id={titleId}>{copy.title(name)}</h2>
      <p id={bodyId}>{copy.body}</p>
      {error ? (
        <InlineMessage tone="error" role="alert" title="Not changed">
          {error}
        </InlineMessage>
      ) : null}
      <div className="row-action-dialog-actions">
        <Button ref={cancel} disabled={pending} onClick={onClose}>
          Cancel
        </Button>
        <AsyncActionButton
          label={copy.label}
          onClick={() => void run()}
          pending={pending}
          pendingAnnouncement={`${copy.label}: ${name}.`}
          pendingLabel={copy.pending}
          variant="danger"
        />
      </div>
    </dialog>,
    document.getElementById("admin-overlay-root") ?? document.body,
  );
}
