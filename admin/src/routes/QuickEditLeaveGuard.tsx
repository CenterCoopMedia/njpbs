import { useCallback, useEffect, useRef } from "react";
import { useBlocker, type BlockerFunction } from "react-router";
import { useContentQuickEditGuard } from "../context/ContentQuickActionsContext";
import { isSavedDatasetAddress } from "../lib/routes";
import { useRegisterExitGuard } from "./ExitGuard";
import { LeaveGuardDialog } from "./LeaveGuardDialog";

/**
 * Holds every exit while a dialog on this route has unsaved work. ContentLayout does this for its own
 * routes; a route outside it that opens a dialog such as DatasetLibraryDialog mounts this beside it.
 */
export function QuickEditLeaveGuard() {
  const { dirty, saving, hasUnsavedWork, save } = useContentQuickEditGuard();
  useRegisterExitGuard({ saving, hasUnsavedWork, save });
  const heldBySave = useRef(false);
  const blocker = useBlocker(
    useCallback<BlockerFunction>(
      (change) => {
        if (isSavedDatasetAddress(change)) return false;
        heldBySave.current = saving;
        return saving || dirty;
      },
      [dirty, saving],
    ),
  );
  useEffect(() => {
    // As in ContentLayout, a click made during a save does nothing once the save settles.
    if (blocker.state === "blocked" && heldBySave.current && !saving) blocker.reset();
  }, [blocker, saving]);
  if (blocker.state !== "blocked" || heldBySave.current) return null;
  return (
    <LeaveGuardDialog
      onSave={save}
      onConfirm={() => blocker.proceed()}
      onDiscard={() => blocker.proceed()}
      onCancel={() => blocker.reset()}
    />
  );
}
