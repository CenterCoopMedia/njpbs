import { useCallback, useState, type ReactNode } from "react";
import { LeaveGuardDialog } from "../routes/LeaveGuardDialog";

// A finished photo waits while a save or conflict is open (#858). Closing the
// profile or loading the saved version would drop it, so those exits ask first.
export function useHeldPhotoGuard(): {
  onPhotoHeldChange: (held: boolean) => void;
  guard: (exit: () => void) => void;
  dialog: ReactNode;
} {
  const [held, setHeld] = useState(false);
  const [pendingExit, setPendingExit] = useState<(() => void) | null>(null);
  const guard = useCallback((exit: () => void) => {
    if (held) setPendingExit(() => exit);
    else exit();
  }, [held]);
  const dialog = pendingExit ? (
    <LeaveGuardDialog
      title="Leave before the photo is added?"
      description="Your new photo is added when the save finishes. If you leave now, it is not added."
      confirmLabel="Leave without the photo"
      onCancel={() => setPendingExit(null)}
      onConfirm={() => {
        setPendingExit(null);
        pendingExit();
      }}
    />
  ) : null;
  return { onPhotoHeldChange: setHeld, guard, dialog };
}
