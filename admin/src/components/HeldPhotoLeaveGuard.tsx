import { useCallback, useContext, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { UNSAFE_DataRouterContext, useBlocker } from "react-router";
import { LeaveGuardDialog } from "../routes/LeaveGuardDialog";
import { useRegisterExitGuard } from "../routes/ExitGuard";

// A photo that uploads, or waits while a save or conflict is open, is added
// later (#858). Leaving the profile drops it, so every exit asks first: the
// profile's own buttons through guard(), route links through the blocker, and
// sign-out through the shell's exit guard.
const TITLE = "Leave before the photo is added?";
const DESCRIPTION = "Your new photo is not added yet. If you leave now, it may not be added. Check the profile after you leave.";
const CONFIRM = "Leave without the photo";
const PROMPT = { title: TITLE, description: DESCRIPTION, confirmLabel: CONFIRM };

function HeldPhotoRouteGuard({ held, confirmed }: { held: boolean; confirmed: MutableRefObject<boolean> }) {
  // A query change can open another profile (authorId), so it counts as leaving too.
  // The exit the person just confirmed may change the URL without asking again.
  const blocker = useBlocker(({ currentLocation, nextLocation }) => held && !confirmed.current &&
    (currentLocation.pathname !== nextLocation.pathname || currentLocation.search !== nextLocation.search));
  // Once asked, the question stays open until the person answers, even if the
  // upload finishes meanwhile: the photo may only be in the unsaved form, or its
  // attachment may have failed with a message they still need to see.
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
  // True only while a confirmed exit runs. Its own URL change happens then;
  // an exit that leaves the editor open does not unlock later navigation.
  const confirmed = useRef(false);
  const hasUnsavedWork = useCallback(() => true, []);
  useRegisterExitGuard(held ? { saving: false, hasUnsavedWork, prompt: PROMPT } : null);
  const guard = useCallback((exit: () => void) => {
    if (held) setPendingExit(() => exit);
    else exit();
  }, [held]);
  const dialog = (
    <>
      {dataRouter ? <HeldPhotoRouteGuard held={held} confirmed={confirmed} /> : null}
      {pendingExit ? (
        <LeaveGuardDialog
          title={TITLE}
          description={DESCRIPTION}
          confirmLabel={CONFIRM}
          onCancel={() => setPendingExit(null)}
          onConfirm={() => {
            setPendingExit(null);
            confirmed.current = true;
            try {
              pendingExit();
            } finally {
              confirmed.current = false;
            }
          }}
        />
      ) : null}
    </>
  );
  return { onPhotoHeldChange: setHeld, guard, dialog };
}
