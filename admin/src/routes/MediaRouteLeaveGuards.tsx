import { useCallback, useRef } from "react";
import { useBeforeUnload, useBlocker } from "react-router";
import { parseMediaWorkspacePath } from "../lib/routes";
import { finishVideoUpload } from "../lib/upload-router";
import { useRegisterExitGuard } from "./ExitGuard";
import { LeaveGuardDialog } from "./LeaveGuardDialog";

export function DeferredMediaTransferGuard({
  videoActive,
  onDiscardVideo,
}: {
  videoActive: boolean;
  onDiscardVideo: () => void;
}) {
  const videoActiveRef = useRef(videoActive);
  videoActiveRef.current = videoActive;
  const hasUnsavedWork = useCallback(() => videoActiveRef.current, []);
  useRegisterExitGuard(videoActive ? { saving: false, hasUnsavedWork } : null);
  useBeforeUnload((event) => {
    if (!videoActive) return;
    event.preventDefault();
    event.returnValue = "";
  });
  const blocker = useBlocker(
    ({ nextLocation }) => videoActive && parseMediaWorkspacePath(nextLocation.pathname).kind === "not-found",
  );
  if (blocker.state !== "blocked") return null;
  return (
    <LeaveGuardDialog
      onConfirm={() => {
        onDiscardVideo();
        blocker.proceed();
      }}
      onCancel={() => blocker.reset()}
    />
  );
}

export function RoutedVideoLeaveGuard() {
  const blocker = useBlocker(({ nextLocation }) => {
    const kind = parseMediaWorkspacePath(nextLocation.pathname).kind;
    return kind === "not-found";
  });
  useBeforeUnload((event) => {
    event.preventDefault();
    event.returnValue = "";
  });
  const hasUnsavedWork = useCallback(() => true, []);
  useRegisterExitGuard({ saving: false, hasUnsavedWork });
  if (blocker.state !== "blocked") return null;
  return (
    <LeaveGuardDialog
      onConfirm={() => {
        finishVideoUpload();
        blocker.proceed();
      }}
      onCancel={() => blocker.reset()}
    />
  );
}
