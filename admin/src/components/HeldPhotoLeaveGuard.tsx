import { useCallback, useContext, useEffect, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { UNSAFE_DataRouterContext, useBlocker } from "react-router";
import { LeaveGuardDialog } from "../routes/LeaveGuardDialog";

// A photo that uploads, or waits while a save or conflict is open, is added
// later (#858). Leaving the profile drops it, so every exit asks first: the
// profile's own buttons through guard(), and route links through the blocker.
const TITLE = "Leave before the photo is added?";
const DESCRIPTION = "Your new photo is not added yet. If you leave now, it is not added.";
const CONFIRM = "Leave without the photo";

function HeldPhotoRouteGuard({ confirmed }: { confirmed: MutableRefObject<boolean> }) {
  // A query change can open another profile (authorId), so it counts as leaving too.
  // An exit the person already confirmed may change the URL without asking again.
  const blocker = useBlocker(({ currentLocation, nextLocation }) => !confirmed.current &&
    (currentLocation.pathname !== nextLocation.pathname || currentLocation.search !== nextLocation.search));
  if (blocker.state !== "blocked") return null;
  return (
    <LeaveGuardDialog
      title={TITLE}
      description={DESCRIPTION}
      confirmLabel={CONFIRM}
      onCancel={() => blocker.reset()}
      onConfirm={() => blocker.proceed()}
    />
  );
}

export function useHeldPhotoGuard(): {
  onPhotoHeldChange: (held: boolean) => void;
  guard: (exit: () => void) => void;
  dialog: ReactNode;
} {
  const dataRouter = useContext(UNSAFE_DataRouterContext);
  const [held, setHeld] = useState(false);
  const [pendingExit, setPendingExit] = useState<(() => void) | null>(null);
  const confirmed = useRef(false);
  useEffect(() => {
    if (!held) confirmed.current = false;
  }, [held]);
  const guard = useCallback((exit: () => void) => {
    if (held) setPendingExit(() => exit);
    else exit();
  }, [held]);
  const dialog = (
    <>
      {held && dataRouter ? <HeldPhotoRouteGuard confirmed={confirmed} /> : null}
      {pendingExit ? (
        <LeaveGuardDialog
          title={TITLE}
          description={DESCRIPTION}
          confirmLabel={CONFIRM}
          onCancel={() => setPendingExit(null)}
          onConfirm={() => {
            confirmed.current = true;
            setPendingExit(null);
            pendingExit();
          }}
        />
      ) : null}
    </>
  );
  return { onPhotoHeldChange: setHeld, guard, dialog };
}
