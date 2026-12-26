import { useEditorWorkspaceView } from "../context/EditorWorkspaceView";
import { EditorActionSlot, useEditorActionsAvailable } from "./EditorActions";
import { captionsReminder } from "../lib/publication-videos";
import { mediaPermalink } from "../lib/media-permalink";
import { mediaVideosPath } from "../lib/routes";
import { altTextReminder, missingAltTextCount } from "../lib/alt-text-reminder";
import { tonightReminder } from "../lib/tonight-reminder";
import { Icon, type IconName } from "./ui/Icon";
import { InfoTooltip } from "./ui/InfoTooltip";
import { Tooltip } from "./ui/Tooltip";
import { createContext, Fragment, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import type {
  LifecycleAction,
  TransitionContentRequest,
  TransitionContentResponse,
  PublicRuntimeReceipt,
  PublishBuildResponse,
} from "../lib/functions";
import { didPublicationCommitBeforeError, isConflictError } from "../lib/functions";
import type { ScheduledPublishFailure } from "../../../packages/content-core/src/content-model";
import { publicationScheduleDeadline } from "../../../packages/content-core/src/publication-schedule";
import { instantToStationLocal } from "../../../packages/content-core/src/station-time";
import { formatPublicationTime, resolvePublicationSchedule } from "../lib/publication-schedule";
import { contentStatusTone, displayContentStatus } from "../lib/content-status";
import { scheduledEditReason } from "../lib/editor-save-decisions";
import { AsyncActionButton, Button, InlineMessage, Panel, Select, StatusBadge, TextInput } from "./ui/Primitives";
import {
  WorkspaceActions,
  WorkspaceFeedback,
  WorkspaceSecondaryActions,
  useWorkspaceFeedbackAvailable,
  useWorkspaceSecondaryActionsAvailable,
} from "./WorkspaceActions";
import { useSuccessNotice } from "./ui/SuccessNoticeRegion";
import { CardPublicationStatus, LifecycleVersionState } from "./LifecycleVersionState";
import { PublishedVersionStatus } from "./PublishedVersionStatus";
import { usePublicationMetadata } from "../context/PublicContentStatusContext";
import { focusIsLost } from "../lib/focus-lost";
import { failureMessage, requestUnanswered, unansweredChange } from "../lib/upload-failure";

interface LifecycleActionsPanelProps {
  collection: "cmsPages" | "cmsPosts";
  documentId: string;
  recordTitle?: string;
  unifiedStatus?: boolean;
  status?: string;
  scheduledPublishFailure?: ScheduledPublishFailure;
  /** Who set the schedule, when the server knows the name. */
  scheduledByName?: string;
  baseVersion?: number;
  contentVersion?: number;
  /** Known live snapshot version. Undefined means this surface did not load publication state. */
  liveSourceVersion?: number | null;
  publicUpdatePending?: boolean;
  publicBuildQueueId?: string | null;
  pendingSourceVersion?: number;
  canApprove?: boolean;
  canEdit?: boolean;
  canPublish?: boolean;
  canSchedule?: boolean;
  publicationSupported: boolean;
  cardPublication?: boolean;
  translationReview?: boolean;
  /** Matches the server approval rule: library cards, Spanish editions, and visible election results. */
  approvable?: boolean;
  publicationDisabledReason?: string;
  canArchive: boolean;
  canUnpublish: boolean;
  canRestore: boolean;
  /** The reason lasts one round trip, so it is for screen readers only and does not move the editor. */
  briefDisabledReason?: boolean;
  disabledReason?: string;
  headless?: boolean;
  onTransition?: (
    request: TransitionContentRequest,
    options?: { retryAcceptedCard: true },
  ) => Promise<TransitionContentResponse>;
  onPublish?: (
    baseVersion: number,
    onProgress?: (message: string) => void,
  ) => Promise<{
    document: Record<string, unknown>;
    videosWithoutCaptions?: string[];
    publicReceipt?: PublicRuntimeReceipt | null;
    buildQueued?: boolean;
    transport?: PublishBuildResponse["transport"];
  }>;
  onSchedule?: (
    baseVersion: number,
    scheduleAt: string,
    onProgress?: (message: string) => void,
  ) => Promise<{
    document: Record<string, unknown>;
    videosWithoutCaptions?: string[];
  }>;
  onChanged?: (document: Record<string, unknown>) => void;
  onReload?: () => void;
  onSubmittingChange?: (submitting: boolean) => void;
  workspaceActions?: boolean;
  onReveal?: () => void;
}

const LifecycleFeedbackRevealContext = createContext<(() => void) | undefined>(undefined);

export function LifecycleFeedbackRevealProvider({ children, onReveal }: { children: ReactNode; onReveal: () => void }) {
  return <LifecycleFeedbackRevealContext.Provider value={onReveal}>{children}</LifecycleFeedbackRevealContext.Provider>;
}

interface ActionDefinition {
  action: PanelAction;
  label: string;
  confirmLabel: string;
  description: string;
  successTitle: string;
  errorTitle: string;
  variant: "primary" | "secondary" | "danger";
}

const ACTION_ICONS: Record<PanelAction, IconName> = {
  edit: "pencil",
  approve: "check",
  unschedule: "calendar",
  publish: "upload",
  schedule: "calendar",
  unpublish: "eye-off",
  archive: "trash",
  restore: "undo",
};

type PanelAction = Exclude<LifecycleAction, "revise"> | "publish" | "schedule";
// Actions that sit in the header publishing menu when the editor groups its actions.
const GROUPED_MENU_ACTIONS: readonly PanelAction[] = ["publish", "schedule", "unschedule", "unpublish", "archive"];

function isSecondaryWorkspaceAction(action: PanelAction): boolean {
  return ["unschedule", "unpublish", "archive", "approve"].includes(action);
}

const PUBLISHING_HELP =
  "Save your edits before publishing. Publish uses the saved version. A saved draft is separate from what visitors see; check the public-version status for the result.";

const ACTIONS: Record<PanelAction, ActionDefinition> = {
  edit: {
    action: "edit",
    label: "Edit",
    confirmLabel: "Edit",
    description: "Open this content for editing while its current public version stays live.",
    successTitle: "Editing enabled",
    errorTitle: "Editing was not enabled",
    variant: "primary",
  },
  approve: {
    action: "approve",
    label: "Approve",
    confirmLabel: "Confirm approval",
    description:
      "Approve this exact saved version for publishing or scheduling. Approval does not publish it. It stays read-only until someone selects Edit.",
    successTitle: "Content approved",
    errorTitle: "Content was not approved",
    variant: "primary",
  },
  unschedule: {
    action: "unschedule",
    label: "Cancel scheduled publication",
    confirmLabel: "Confirm cancellation",
    description: "Cancel the scheduled publication and return this saved version to draft for editing or rescheduling.",
    successTitle: "Scheduled publication cancelled",
    errorTitle: "Scheduled publication was not cancelled",
    variant: "secondary",
  },
  publish: {
    action: "publish",
    label: "Publish",
    confirmLabel: "Confirm publication",
    description:
      "Publish this exact saved version. The CMS confirms the public result or queues the required site build.",
    successTitle: "Publication started",
    errorTitle: "Publication did not start",
    variant: "primary",
  },
  schedule: {
    action: "schedule",
    label: "Schedule publish",
    confirmLabel: "Confirm schedule",
    description:
      "Schedule this saved version in New York time, up to one calendar month ahead. It stays read-only until publication or cancellation.",
    successTitle: "Publication scheduled",
    errorTitle: "Publication was not scheduled",
    variant: "secondary",
  },
  unpublish: {
    action: "unpublish",
    label: "Unpublish",
    confirmLabel: "Confirm unpublish",
    description:
      "Request removal of the CMS version from the public site. The working copy and last public snapshot stay saved. Any scheduled publication is cancelled. A built-in page returns to its site content.",
    successTitle: "Removal requested",
    errorTitle: "Content was not unpublished",
    variant: "danger",
  },
  archive: {
    action: "archive",
    label: "Delete",
    confirmLabel: "Move to recycle bin",
    description:
      "This moves the content out of active editorial work and into Recycle bin. Its working copy, published snapshot, revision history, and audit evidence remain intact.",
    successTitle: "Content deleted",
    errorTitle: "Content was not moved to Recycle bin",
    variant: "danger",
  },
  restore: {
    action: "restore",
    label: "Restore to draft",
    confirmLabel: "Confirm restore",
    description:
      "Restoring returns this deleted content to draft. It does not publish the content or replace its last published snapshot.",
    successTitle: "Content restored to draft",
    errorTitle: "Content was not restored",
    variant: "primary",
  },
};

// Edit returns scheduled content to draft, which cancels its schedule. Ask first.
const SCHEDULED_EDIT: ActionDefinition = {
  ...ACTIONS.edit,
  confirmLabel: "Cancel schedule and edit",
  description:
    "This content is scheduled. Editing cancels the scheduled publication and returns the content to draft. Schedule it again when your edits are done.",
  successTitle: "Scheduled publication cancelled",
};

const TRANSLATION_REVIEW_ACTIONS = {
  ...ACTIONS,
  approve: {
    ...ACTIONS.approve,
    label: "Approve translation",
    description: "Compare this saved Spanish version in Preview with the original Post before approving it.",
    successTitle: "Translation approved",
  },
};

function availableActions(
  status: string | undefined,
  canSchedule: boolean,
  publicationSupported: boolean,
  approvable: boolean,
): PanelAction[] {
  const publish: PanelAction[] = publicationSupported ? ["publish"] : [];
  const schedule: PanelAction[] = canSchedule && publicationSupported ? ["schedule"] : [];
  const approve: PanelAction[] = approvable ? ["approve"] : [];
  switch (status) {
    case "draft":
      return [...approve, ...publish, ...schedule, "archive"];
    case "approved":
      return ["edit", ...publish, ...schedule, "archive"];
    case "scheduled":
      return ["edit", "unschedule", "archive"];
    case "published":
      return ["unpublish", "archive"];
    case "archived":
      return ["restore"];
    default:
      return [];
  }
}

export function LifecycleActionsPanel({
  collection,
  documentId,
  recordTitle,
  unifiedStatus = true,
  status,
  scheduledPublishFailure,
  scheduledByName,
  baseVersion,
  contentVersion = baseVersion,
  liveSourceVersion,
  publicUpdatePending,
  publicBuildQueueId,
  pendingSourceVersion,
  canApprove = false,
  canEdit = false,
  canPublish = false,
  canSchedule = true,
  publicationSupported,
  cardPublication = false,
  translationReview = false,
  approvable = false,
  publicationDisabledReason,
  canArchive,
  canUnpublish,
  canRestore,
  briefDisabledReason = false,
  disabledReason,
  headless = false,
  onTransition,
  onPublish,
  onSchedule,
  onChanged,
  onReload,
  onSubmittingChange,
  workspaceActions = false,
  onReveal,
}: LifecycleActionsPanelProps) {
  const groupedActions = useEditorActionsAvailable();
  const secondaryActionsAvailable = useWorkspaceSecondaryActionsAvailable();
  const secondaryMenu = workspaceActions && !groupedActions && secondaryActionsAvailable;
  const publication = usePublicationMetadata(collection, documentId, baseVersion);
  const cardReceipt = publication?.data?.libraryCardPublication;
  const editCancelsSchedule = status === "scheduled";
  const scheduleEditReasonId = useId();
  const baseDefinitions = cardPublication
    ? {
        ...ACTIONS,
        approve: {
          ...ACTIONS.approve,
          description: "Approve this saved version and update its public cards. Later draft edits stay private.",
        },
      }
    : translationReview
      ? TRANSLATION_REVIEW_ACTIONS
      : ACTIONS;
  const definitions = editCancelsSchedule ? { ...baseDefinitions, edit: SCHEDULED_EDIT } : baseDefinitions;
  const workspaceFeedbackAvailable = useWorkspaceFeedbackAvailable();
  const editorView = useEditorWorkspaceView();
  const successNotice = useSuccessNotice();
  const revealHostedFeedback = useContext(LifecycleFeedbackRevealContext);
  const [pending, setPending] = useState<PanelAction | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submittingAction, setSubmittingAction] = useState<PanelAction | null>(null);
  const [progress, setProgress] = useState("");
  const [scheduleAt, setScheduleAt] = useState("");
  const [scheduleOccurrence, setScheduleOccurrence] = useState("");
  const [scheduleClock, setScheduleClock] = useState(Date.now);
  const scheduleInputId = useId();
  const publishingHelpId = useId();
  const menuReasonId = useId();
  const scheduleHelpId = useId();
  const scheduleErrorId = useId();
  const scheduleOccurrenceId = useId();
  const schedule = resolvePublicationSchedule(scheduleAt, scheduleOccurrence, scheduleClock);
  // Start at midnight so native min validation permits the second occurrence of
  // a repeated hour, even if its wall-clock minute is earlier than the first.
  const scheduleMin = instantToStationLocal(new Date(scheduleClock).toISOString()).slice(0, 10) + "T00:00";
  // Likewise, an earlier absolute instant in the first occurrence can have a
  // later wall-clock minute than the ceiling in the second occurrence.
  const scheduleMax =
    instantToStationLocal(new Date(publicationScheduleDeadline(scheduleClock)).toISOString()).slice(0, 10) + "T23:59";
  const confirmationTitleId = useId();
  const confirmationDescriptionId = useId();
  const confirmationRef = useRef<HTMLDivElement>(null);
  const feedbackRef = useRef<HTMLDivElement>(null);
  const actionButtonRefs = useRef(new Map<PanelAction, HTMLButtonElement>());
  const returnFocusAction = useRef<PanelAction | null>(null);
  const [result, setResult] = useState<{
    tone: "success" | "error";
    title: string;
    message: string;
    /** The panel shows an old version, or cannot know the current one. */
    outdated?: boolean;
    reloadPublishedVersion?: boolean;
  } | null>(null);

  useEffect(() => {
    setPending(null);
    setScheduleAt("");
    setScheduleOccurrence("");
    setResult(null);
  }, [collection, documentId, status, baseVersion]);

  useEffect(() => {
    if (pending !== "schedule") return;
    setScheduleClock(Date.now());
    const timer = window.setInterval(() => setScheduleClock(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, [pending]);

  useEffect(() => () => onSubmittingChange?.(false), [onSubmittingChange]);

  useEffect(() => {
    if (!workspaceActions || (!submittingAction && !result && pending !== "schedule")) return;
    const feedback = feedbackRef.current;
    const header = feedback?.closest(".workspace-shell")?.querySelector(".workspace-header");
    if (!feedback || !header) return;
    // Publish remains available in the sticky toolbar while reading a long
    // article. Reveal its response below that toolbar, not behind it.
    feedback.style.scrollMarginTop = `${header.getBoundingClientRect().height}px`;
    feedback.scrollIntoView({ block: "nearest" });
  }, [pending, result, submittingAction, workspaceActions]);

  useEffect(() => {
    if (pending) {
      confirmationRef.current?.querySelector<HTMLElement>("[data-lifecycle-initial-focus]")?.focus();
      return;
    }
    const action = returnFocusAction.current;
    if (!action) return;
    const actionButton = actionButtonRefs.current.get(action);
    // A phone menu may have closed while the confirmation was open.
    const menuTrigger = actionButton
      ?.closest(".workspace-more-panel[hidden]")
      ?.parentElement?.querySelector<HTMLButtonElement>(".workspace-more-trigger");
    const actionMenu = actionButton?.closest(".post-template-action-menu[hidden]");
    const actionMenuTrigger = actionMenu
      ? document.querySelector<HTMLElement>(`[aria-controls="${actionMenu.id}"]`)
      : null;
    (actionMenuTrigger ?? menuTrigger ?? actionButton)?.focus();
    returnFocusAction.current = null;
  }, [pending]);

  // Edit stays in view here, unavailable, so that the reason has a place that the person looks at.
  const scheduleNeedsPublisher = editCancelsSchedule && canEdit && !canPublish;
  const scheduleEditBlock = scheduleNeedsPublisher ? scheduledEditReason(scheduledByName) : undefined;
  const actions = availableActions(status, canSchedule, publicationSupported, approvable).filter(
    (action) => permissionFor(action) || (action === "edit" && scheduleNeedsPublisher),
  );
  const hasPublicSnapshot =
    status === "published" ||
    (publication?.data?.publiclyVisible === true && (publication.data.workingVersion ?? 0) >= (baseVersion ?? 0));
  if (status !== "archived" && canUnpublish && hasPublicSnapshot && !actions.includes("unpublish")) {
    actions.push("unpublish");
  }
  if (actions.length === 0 && !(status === "archived" && publicationSupported)) return null;

  const versionReason = baseVersion === undefined ? "Save this content once before changing its lifecycle." : undefined;
  const sharedReason = disabledReason ?? versionReason;

  function permissionFor(action: PanelAction): boolean {
    if (action === "edit") return canEdit && !scheduleNeedsPublisher;
    if (action === "approve") return canApprove && (!cardPublication || canPublish);
    if (action === "unschedule" || action === "publish" || action === "schedule") {
      return canPublish;
    }
    if (action === "archive") return canArchive;
    return action === "restore" ? canRestore : canUnpublish;
  }

  function permissionReason(action: PanelAction): string | undefined {
    if (permissionFor(action)) return undefined;
    if (action === "edit") return scheduleEditBlock ?? "Your role cannot edit this content.";
    if (action === "approve" && cardPublication && !canPublish) return "Your role cannot publish this card.";
    if (action === "approve") return "Your role cannot approve this content.";
    if (action === "unschedule") return "Your role cannot cancel publication.";
    if (action === "publish" || action === "schedule") {
      return "Your role cannot publish content.";
    }
    if (action === "archive") return "Your role cannot move content to Recycle bin.";
    if (action === "restore") return "Your role cannot restore deleted content.";
    return "Your role cannot take published content off the site.";
  }

  function connectionReason(action: PanelAction): string | undefined {
    if ((action === "publish" || action === "schedule") && publicationDisabledReason) return publicationDisabledReason;
    if (action === "publish") {
      return onPublish ? undefined : "Publishing is not connected in this workspace.";
    }
    if (action === "schedule") {
      return onSchedule ? undefined : "Scheduling is not connected in this workspace.";
    }
    return onTransition ? undefined : "Lifecycle actions are not connected in this workspace.";
  }

  // The confirmation and the publishing menu button leave the screen with the new status, and
  // focus on them would drop to the page body. Move it to the document title. Focus on a control
  // that stays, such as Save draft or a link in the More menu, is left alone.
  function focusTitleBeforeControlsLeave() {
    const active = document.activeElement;
    if (
      focusIsLost() ||
      confirmationRef.current?.contains(active) ||
      active?.closest(".editor-actions .post-template-actions")
    ) {
      document.getElementById("page-title")?.focus({ preventScroll: true });
    }
  }

  async function submit(action: PanelAction, retryCard = false) {
    if (submitting || sharedReason || !permissionFor(action) || connectionReason(action) || baseVersion === undefined) {
      return;
    }
    const definition = definitions[action];
    setSubmitting(true);
    setSubmittingAction(action);
    onSubmittingChange?.(true);
    setResult(null);
    try {
      let document: Record<string, unknown>;
      let successMessage: string;
      let removalDidNotStart = false;
      let videosWithoutCaptions: string[] = [];
      if (action === "publish") {
        const response = await onPublish!(baseVersion, setProgress);
        document = response.document;
        videosWithoutCaptions = response.videosWithoutCaptions ?? [];
        if (response.publicReceipt?.status === "confirmed") {
          successMessage = response.buildQueued
            ? `The saved version is published. ` +
              `${response.publicReceipt.label} ` +
              `is confirmed on the public site; an existing site build is still queued.`
            : `The saved version is published. ` +
              `${response.publicReceipt.label} ` +
              `is confirmed on the public site; no public build was needed.`;
        } else if (response.publicReceipt?.status === "unconfirmed") {
          successMessage =
            `Publication requested. ` +
            `${response.publicReceipt.label} ` +
            `is not confirmed on the public site yet; check again shortly.`;
        } else if (
          response.transport === "post-no-build-v1" ||
          response.transport === "page-no-build-v1" ||
          response.transport === "public-context-no-build-v1"
        ) {
          successMessage =
            "Publication requested. The public site has not confirmed this version yet. Check again shortly.";
        } else {
          successMessage = "Publication requested. The saved version is queued for a public build.";
        }
      } else if (action === "schedule") {
        const selected = resolvePublicationSchedule(scheduleAt, scheduleOccurrence, Date.now());
        if (!selected.instant) {
          setScheduleClock(Date.now());
          throw new Error(selected.error!);
        }
        const response = await onSchedule!(baseVersion, selected.instant, setProgress);
        document = response.document;
        videosWithoutCaptions = response.videosWithoutCaptions ?? [];
        successMessage = `Publication scheduled for ${formatPublicationTime(selected.instant)} (New York). The content appears when the site update finishes.`;
      } else {
        const request: TransitionContentRequest = {
          collection,
          id: documentId,
          action,
          baseVersion: retryCard && cardReceipt ? cardReceipt.sourceVersion - 1 : baseVersion,
        };
        const response = retryCard
          ? await onTransition!(request, { retryAcceptedCard: true })
          : await onTransition!(request);
        document = response.document;
        successMessage =
          action === "edit" && editCancelsSchedule
            ? "The scheduled publication is cancelled. Schedule the content again when your edits are done."
            : action === "approve" && publicationSupported
              ? "The content is now approved. Approval does not publish it."
              : `The content is now ${displayContentStatus(response.toStatus).toLowerCase()}.`;
        if (response.publication) {
          removalDidNotStart = action === "unpublish" && response.publication.status === "failed";
          successMessage =
            response.publication.status === "queued"
              ? response.publication.cardPublication
                ? action === "approve"
                  ? "Approval saved. Check the public card status for confirmation."
                  : "Removal saved. Check the public card status for confirmation."
                : "Removal saved. The public update is queued; the current public version remains visible until removal is confirmed."
              : "Removal saved, but the public update did not start. Use Retry removal. Your working copy is unchanged.";
          if (response.publication.warnings?.length) {
            successMessage = `${successMessage} ${response.publication.warnings.join(" ")}`;
          }
        }
      }
      if (action === "publish" || action === "schedule") {
        const reminders = [
          altTextReminder(missingAltTextCount(collection, document)),
          tonightReminder(collection, document),
          captionsReminder(videosWithoutCaptions),
        ];
        successMessage = [successMessage, ...reminders.filter(Boolean)].join(" ");
      }
      setPending(null);
      setScheduleAt("");
      setScheduleOccurrence("");
      setResult({
        tone: removalDidNotStart ? "error" : "success",
        title: definition.successTitle,
        message: successMessage,
      });
      focusTitleBeforeControlsLeave();
      // The editor reloads the committed snapshot and unmounts this panel. Keep
      // the accepted-request receipt visible while live metadata takes over.
      if (
        action === "publish" ||
        action === "schedule" ||
        action === "unpublish" ||
        (action === "edit" && editCancelsSchedule)
      ) {
        const [video] = videosWithoutCaptions;
        // A new tab, so the editor stays open.
        const openVideo = () =>
          window.open(mediaPermalink(mediaVideosPath("video-library"), video), "_blank", "noopener,noreferrer");
        successNotice.show(successMessage, {
          ...(removalDidNotStart ? { tone: "error" as const } : {}),
          ...(video ? { action: { label: "Open the video in a new tab", onClick: openVideo } } : {}),
        });
      }
      onChanged?.(document);
    } catch (error) {
      const reloadPublishedVersion = didPublicationCommitBeforeError(error);
      const unanswered = !reloadPublishedVersion && requestUnanswered(error);
      const failure = unanswered
        ? unansweredChange(definition.label)
        : {
            title: definition.errorTitle,
            message: failureMessage(error, "The request failed. Try again."),
          };
      successNotice.show(`${failure.title}. ${failure.message}`, {
        tone: "error",
        action: {
          label: "Review details",
          onClick: () => {
            if (onReveal) onReveal();
            else revealHostedFeedback?.();
            requestAnimationFrame(() => feedbackRef.current?.scrollIntoView({ block: "center" }));
          },
        },
      });
      if (workspaceActions && action === "restore") {
        revealHostedFeedback?.();
      }
      if (workspaceActions && action === "edit") {
        if (onReveal) onReveal();
        else revealHostedFeedback?.();
      }
      setResult({
        tone: "error",
        ...failure,
        outdated: isConflictError(error) || unanswered,
        reloadPublishedVersion,
      });
      // Reloading here unmounts the error before the person can read it.
      // The explicit reload action handles conflicts and committed snapshots.
    } finally {
      setSubmitting(false);
      setSubmittingAction(null);
      setProgress("");
      onSubmittingChange?.(false);
    }
  }

  // The disabled actions and their reasons, one entry per distinct reason, in action order.
  // In the header menu each unavailable action shows its own reason. Painting it in the workspace
  // band too would add and remove a band above the editor on every edit and save, so the band
  // keeps it only for screen readers: disabled menu items take no focus, so this copy stays
  // reachable when every publishing action is unavailable.
  const reasonsInMenu = groupedActions && actions.every((action) => GROUPED_MENU_ACTIONS.includes(action));
  const reasonClass =
    reasonsInMenu || briefDisabledReason ? "lifecycle-actions-disabled sr-only" : "lifecycle-actions-disabled";
  const unavailableActionGroups = actions.reduce<Array<{ reason: string; labels: string[] }>>((groups, action) => {
    const reason = permissionReason(action) ?? connectionReason(action);
    if (!reason || reason === scheduleEditBlock) return groups;
    const group = groups.find((candidate) => candidate.reason === reason);
    const label = definitions[action].label;
    if (group) group.labels.push(label);
    else groups.push({ reason, labels: [label] });
    return groups;
  }, []);

  const actionButtons = actions.map((action) => {
    const definition = definitions[action];
    const menuItem = groupedActions
      ? GROUPED_MENU_ACTIONS.includes(action)
      : secondaryMenu && isSecondaryWorkspaceAction(action);
    const variant = menuItem
      ? definition.variant === "danger"
        ? "menu-danger"
        : "menu"
      : workspaceActions && definition.variant === "primary" && action !== "edit"
        ? "secondary"
        : definition.variant;
    const unavailableReason = permissionReason(action) ?? sharedReason ?? connectionReason(action);
    const disabled = submitting || Boolean(unavailableReason);
    const reasonId = menuItem && unavailableReason ? `${menuReasonId}-${action}` : undefined;
    const withReason = (button: ReactNode) => (
      <Fragment key={action}>
        {button}
        {reasonId ? (
          <span className="ui-menu-item-description ui-menu-unavailable-reason" id={reasonId}>
            {unavailableReason}
          </span>
        ) : null}
      </Fragment>
    );
    if ((action === "edit" && !editCancelsSchedule) || action === "publish") {
      return withReason(
        <AsyncActionButton
          key={action}
          aria-describedby={reasonId}
          {...(menuItem ? { "aria-disabled": disabled || undefined } : {})}
          icon={menuItem ? ACTION_ICONS[action] : undefined}
          disabled={disabled}
          label={definitions[action].label}
          onClick={() => {
            returnFocusAction.current = null;
            setPending(null);
            setScheduleAt("");
            setResult(null);
            void submit(action);
          }}
          pending={submitting && submittingAction === action}
          pendingAnnouncement={action === "publish" ? "Publishing." : "Opening editor."}
          pendingLabel={action === "publish" ? "Publishing…" : "Opening…"}
          variant={menuItem ? "menu" : definition.variant}
        />,
      );
    }
    return withReason(
      <Button
        key={action}
        aria-describedby={action === "edit" && scheduleEditBlock ? scheduleEditReasonId : reasonId}
        {...(menuItem ? { "aria-disabled": disabled || undefined } : {})}
        disabled={disabled}
        ref={(element) => {
          if (element) actionButtonRefs.current.set(action, element);
          else actionButtonRefs.current.delete(action);
        }}
        onClick={() => {
          if (
            !(groupedActions && workspaceFeedbackAvailable) &&
            !(workspaceActions && workspaceFeedbackAvailable && action === "schedule")
          ) {
            onReveal?.();
            if (!onReveal && !(workspaceActions && action === "restore")) {
              revealHostedFeedback?.();
            }
          }
          returnFocusAction.current = null;
          setPending(action);
          setResult(null);
        }}
        variant={variant}
      >
        {menuItem ? <Icon name={ACTION_ICONS[action]} /> : null}
        <span>{definition.label}</span>
      </Button>,
    );
  });

  function cancelPending() {
    if (!pending || submitting) return;
    returnFocusAction.current = pending;
    setPending(null);
    setScheduleAt("");
    setScheduleOccurrence("");
  }

  const confirmation = pending ? (
    <div
      aria-labelledby={confirmationTitleId}
      className={`lifecycle-actions-confirmation${
        workspaceActions && pending === "restore" ? " lifecycle-actions-confirmation-workspace" : ""
      }`}
      ref={confirmationRef}
      role="group"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !submitting) {
          event.preventDefault();
          cancelPending();
        }
      }}
    >
      <strong className="lifecycle-actions-confirmation-title" id={confirmationTitleId}>
        {definitions[pending].confirmLabel}
      </strong>
      <p id={confirmationDescriptionId}>{definitions[pending].description}</p>
      {pending === "schedule" ? (
        <div className="lifecycle-actions-note">
          <label htmlFor={scheduleInputId}>Publication time (New York)</label>
          <span id={scheduleHelpId}>
            Eastern time (EST/EDT), regardless of your device time zone. Choose a future time through{" "}
            {formatPublicationTime(new Date(publicationScheduleDeadline(scheduleClock)).toISOString())}. Publication is
            checked every minute; the site update can take longer.
          </span>
          <TextInput
            aria-describedby={`${scheduleHelpId}${scheduleAt && schedule.error ? ` ${scheduleErrorId}` : ""}`}
            aria-invalid={Boolean(scheduleAt && schedule.error)}
            data-lifecycle-initial-focus
            disabled={submitting}
            id={scheduleInputId}
            min={scheduleMin}
            max={scheduleMax}
            step={60}
            onChange={(event) => {
              setScheduleAt(event.currentTarget.value);
              setScheduleOccurrence("");
              setScheduleClock(Date.now());
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.preventDefault();
            }}
            required
            type="datetime-local"
            value={scheduleAt}
          />
          {schedule.options.length > 1 ? (
            <>
              <label htmlFor={scheduleOccurrenceId}>Which occurrence?</label>
              <Select
                id={scheduleOccurrenceId}
                disabled={submitting}
                required
                aria-describedby={scheduleErrorId}
                value={scheduleOccurrence}
                onChange={(event) => setScheduleOccurrence(event.currentTarget.value)}
              >
                <option value="">Choose EDT or EST</option>
                {schedule.options.map((option) => (
                  <option key={option.instant} value={option.instant}>
                    {option.label}
                  </option>
                ))}
              </Select>
            </>
          ) : null}
          <span id={scheduleErrorId} aria-live="polite">
            {scheduleAt && schedule.error
              ? schedule.error
              : schedule.instant
                ? `Selected: ${formatPublicationTime(schedule.instant)} (New York).`
                : ""}
          </span>
        </div>
      ) : null}
      <div className="lifecycle-actions-confirmation-buttons">
        <AsyncActionButton
          aria-describedby={confirmationDescriptionId}
          data-lifecycle-initial-focus={pending === "schedule" ? undefined : true}
          disabled={
            Boolean(sharedReason || connectionReason(pending) || permissionReason(pending)) ||
            (pending === "schedule" && !schedule.instant)
          }
          label={definitions[pending].confirmLabel}
          onClick={() => void submit(pending)}
          pending={submitting}
          pendingAnnouncement="Applying lifecycle action."
          pendingLabel={pending === "publish" ? "Publishing…" : "Applying action…"}
          variant={definitions[pending].variant}
        />
        <Button disabled={submitting} onClick={cancelPending} variant="ghost">
          Cancel
        </Button>
      </div>
    </div>
  ) : null;

  const publicationDetails = cardPublication ? (
    <CardPublicationStatus receipt={cardReceipt}>
      {cardReceipt?.warning && permissionFor(cardReceipt.action) ? (
        <Button
          disabled={submitting || Boolean(sharedReason)}
          onClick={() => {
            void submit(cardReceipt.action, true);
          }}
        >
          Retry card update
        </Button>
      ) : null}
    </CardPublicationStatus>
  ) : (
    <PublishedVersionStatus
      compact
      detailsOnly={unifiedStatus}
      alertsOnly={Boolean(editorView?.kind)}
      workingStatus={unifiedStatus ? (status ?? "draft") : undefined}
      recordTitle={recordTitle}
      collection={collection}
      documentId={documentId}
      canRetry={canPublish && publicationSupported}
      canRetryWithdrawal={canUnpublish || canArchive}
      liveSourceVersion={liveSourceVersion}
      publicBuildQueueId={publicBuildQueueId}
      publicUpdatePending={publicUpdatePending}
      pendingSourceVersion={pendingSourceVersion}
      workingVersion={baseVersion}
      contentVersion={contentVersion}
    />
  );

  const publicationProgress =
    submittingAction === "publish" ? (
      <InlineMessage tone="info" title="Requesting publication">
        {progress || "The saved version is being submitted. This does not confirm it is live yet."}
      </InlineMessage>
    ) : submittingAction === "schedule" && progress ? (
      <InlineMessage tone="info" title="Scheduling publication">
        {progress}
      </InlineMessage>
    ) : null;

  const feedback = (
    <div className="lifecycle-feedback" ref={feedbackRef}>
      {(groupedActions && workspaceFeedbackAvailable) || (workspaceActions && pending === "schedule")
        ? confirmation
        : null}
      {sharedReason ? <p className={reasonClass}>{sharedReason}</p> : null}
      {scheduleEditBlock ? (
        <p className="lifecycle-actions-disabled" id={scheduleEditReasonId}>
          {scheduleEditBlock}
        </p>
      ) : null}
      {!sharedReason
        ? unavailableActionGroups.map(({ reason, labels }) => (
            <p className={reasonClass} key={reason}>
              <span className="lifecycle-actions-disabled-names">{labels.join(", ")}:</span> {reason}
            </p>
          ))
        : null}
      {unifiedStatus ? (
        <div className="lifecycle-publication-feedback lifecycle-publication-progress" aria-live="polite">
          {publicationProgress}
        </div>
      ) : (
        publicationProgress
      )}
      {result ? (
        <InlineMessage tone={result.tone} title={result.title}>
          <span>{result.message}</span>
          {(result.outdated || result.reloadPublishedVersion) && onReload ? (
            <Button onClick={onReload}>
              {result.reloadPublishedVersion ? "Reload published version" : "Reload content"}
            </Button>
          ) : null}
        </InlineMessage>
      ) : null}
      {unifiedStatus ? (
        <div className="lifecycle-publication-feedback lifecycle-publication-details" aria-live="polite">
          {liveSourceVersion !== undefined ? publicationDetails : null}
        </div>
      ) : liveSourceVersion !== undefined ? (
        <LifecycleVersionState version={baseVersion} contentVersion={contentVersion} status={status}>
          {publicationDetails}
        </LifecycleVersionState>
      ) : null}
    </div>
  );

  const groupedActionButtons = groupedActions
    ? actionButtons.map((button, index) => {
        const action = actions[index];
        const group =
          action === "archive" || action === "unpublish"
            ? "destructive"
            : action === "publish" || action === "schedule" || action === "unschedule"
              ? "publishing"
              : "workflow";
        return (
          <EditorActionSlot key={action} group={group}>
            {button}
          </EditorActionSlot>
        );
      })
    : null;

  const content = (
    <>
      <div
        className="lifecycle-actions-heading"
        aria-live={!unifiedStatus || workspaceActions || groupedActions ? undefined : "polite"}
      >
        {!headless ? (
          <div>
            <div className="editor-field-label-row">
              <h3 id="lifecycle-actions-heading">Lifecycle</h3>
              <InfoTooltip
                label="content workflow"
                content="A draft is work in progress. Publish sends the saved version through the publishing process; scheduling sets a future publication time. Election results and Spanish editions are approved before publication, and approving a library card publishes it."
              />
            </div>
            <p>Save a draft or publish the saved version.</p>
          </div>
        ) : null}
        {unifiedStatus && liveSourceVersion !== undefined ? (
          <PublishedVersionStatus
            compact
            statusOnly
            workingStatus={status ?? "draft"}
            recordTitle={recordTitle}
            collection={collection}
            documentId={documentId}
            liveSourceVersion={liveSourceVersion}
            publicBuildQueueId={publicBuildQueueId}
            publicUpdatePending={publicUpdatePending}
            pendingSourceVersion={pendingSourceVersion}
            workingVersion={baseVersion}
            contentVersion={contentVersion}
          />
        ) : (
          <StatusBadge tone={contentStatusTone(status)}>{displayContentStatus(status)}</StatusBadge>
        )}
      </div>

      {liveSourceVersion !== undefined ? (
        <>
          {unifiedStatus ? (
            <dl className="lifecycle-version-state" aria-label="Publication status">
              <div>
                <dt>Working version</dt>
                <dd>
                  {baseVersion ? (
                    <span className="lifecycle-version-label">Version {contentVersion}</span>
                  ) : (
                    "Version not recorded"
                  )}
                </dd>
              </div>
            </dl>
          ) : null}
          {status === "approved" && publicationSupported ? (
            <InlineMessage tone="info" title="Approval does not publish">
              <span>
                {canPublish ? (
                  <>
                    Select <strong>Publish</strong> to{" "}
                    {liveSourceVersion
                      ? "replace the current public snapshot with the approved working revision."
                      : "put the approved working revision on the public site."}
                  </>
                ) : (
                  <>
                    A publisher must select <strong>Publish</strong> to{" "}
                    {liveSourceVersion
                      ? "replace the current public snapshot with the approved working revision."
                      : "put the approved working revision on the public site."}
                  </>
                )}
              </span>
            </InlineMessage>
          ) : null}
        </>
      ) : null}

      {(status === "draft" || status === "approved") && scheduledPublishFailure ? (
        <InlineMessage tone="error" title="Scheduled publication failed">
          <span>{scheduledPublishFailure.reason}</span>
        </InlineMessage>
      ) : null}

      {groupedActions ? (
        <>
          {groupedActionButtons}
          {!workspaceFeedbackAvailable && pending === "restore" ? (
            <WorkspaceActions>{confirmation}</WorkspaceActions>
          ) : null}
        </>
      ) : workspaceActions ? (
        <WorkspaceActions>
          <>
            <div className="lifecycle-actions-buttons lifecycle-actions-buttons-header">
              {actionButtons.filter((_, index) => !secondaryMenu || !isSecondaryWorkspaceAction(actions[index]))}
              <WorkspaceSecondaryActions>
                {secondaryMenu ? (
                  <>
                    {actionButtons.filter((_, index) => isSecondaryWorkspaceAction(actions[index]))}
                    {actions.some((action) => isSecondaryWorkspaceAction(action)) ? (
                      <div className="ui-menu-separator" role="separator" />
                    ) : null}
                    <Tooltip content={PUBLISHING_HELP} openOnClick>
                      <Button variant="menu" data-lifecycle-help aria-describedby={publishingHelpId}>
                        <Icon name="info" />
                        <span>Lifecycle help</span>
                      </Button>
                    </Tooltip>
                    <span className="sr-only" id={publishingHelpId}>
                      {PUBLISHING_HELP}
                    </span>
                  </>
                ) : (
                  <span className="workspace-publishing-help">
                    <span className="workspace-more-label">Lifecycle</span>
                    <InfoTooltip label="publishing actions" content={PUBLISHING_HELP} />
                  </span>
                )}
              </WorkspaceSecondaryActions>
            </div>
            {pending === "restore" ? confirmation : null}
          </>
        </WorkspaceActions>
      ) : (
        <div className="lifecycle-actions-buttons">{actionButtons}</div>
      )}

      {status === "approved" && !publicationSupported && !cardPublication && !translationReview ? (
        <p className="lifecycle-actions-disabled">
          This record remains available under All content. Publishing is unavailable until it has a public route.
        </p>
      ) : null}

      {!(groupedActions && workspaceFeedbackAvailable) &&
      (!workspaceActions || (pending !== "restore" && pending !== "schedule"))
        ? confirmation
        : null}

      {workspaceActions ? <WorkspaceFeedback>{feedback}</WorkspaceFeedback> : feedback}
    </>
  );

  if (headless) {
    return (
      <section className="lifecycle-actions" aria-label="Lifecycle actions">
        {content}
      </section>
    );
  }

  return (
    <Panel className="lifecycle-actions" aria-labelledby="lifecycle-actions-heading">
      {content}
    </Panel>
  );
}
