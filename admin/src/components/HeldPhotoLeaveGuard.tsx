import { useCallback, useContext, useEffect, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { UNSAFE_DataRouterContext, useBlocker } from "react-router";
import { Button, InlineMessage } from "./ui/Primitives";
import { LeaveGuardDialog } from "../routes/LeaveGuardDialog";
import { useRegisterExitGuard } from "../routes/ExitGuard";

// A photo that uploads, or waits while a save or conflict is open, is added
// later (#858). Leaving the profile drops it, so every exit asks first: the
// profile's own buttons through guard(), route links through the blocker, and
// sign-out through the shell's exit guard.
const TITLE = "Leave before the photo is added?";
const DESCRIPTION =
  "Your new photo is not added yet. If you leave now, it may not be added. Check the profile after you leave.";
const CONFIRM = "Leave without the photo";
const PROMPT = { title: TITLE, description: DESCRIPTION, confirmLabel: CONFIRM };

function HeldPhotoRouteGuard({
  held,
  busy,
  failed,
  confirmed,
}: {
  held: boolean;
  busy: boolean;
  failed: boolean;
  confirmed: MutableRefObject<boolean>;
}) {
  // A query change can open another profile (authorId), so it counts as leaving too.
  // The exit the person just confirmed may change the URL without asking again.
  // A profile action in flight holds only Back and Forward, which could open
  // another profile; the page's own moves, such as clearing a deleted draft's
  // authorId, go through.
  const blocker = useBlocker(
    ({ currentLocation, nextLocation, historyAction }) =>
      (held || (busy && historyAction === "POP")) &&
      !confirmed.current &&
      (currentLocation.pathname !== nextLocation.pathname || currentLocation.search !== nextLocation.search),
  );
  const blocked = blocker.state === "blocked";
  // Once the photo question is asked, it stays open until the person answers,
  // even if the upload finishes meanwhile: the photo may only be in the unsaved
  // form, or its attachment may have failed with a message they need to see.
  const askedAboutPhoto = useRef(false);
  // A photo pending at any point during the wait also needs the person's answer,
  // so an upload that fails meanwhile keeps its message on screen.
  if (!blocked) askedAboutPhoto.current = false;
  else if (held) askedAboutPhoto.current = true;
  // A profile action in flight holds the move until its reply lands in its own
  // editor. With no photo at stake, the move then goes ahead after a success. After
  // a failure it is dropped, so the failure stays on screen (#917).
  useEffect(() => {
    if (!blocked || busy || held || askedAboutPhoto.current) return;
    if (failed) blocker.reset();
    else blocker.proceed();
  }, [blocked, blocker, busy, failed, held]);
  if (!blocked) return null;
  if (busy) {
    return (
      <InlineMessage tone="info" role="status">
        Finishing the profile action before leaving. <Button onClick={() => blocker.reset()}>Keep editing</Button>
      </InlineMessage>
    );
  }
  if (!held && !askedAboutPhoto.current) return null;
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

export function useHeldPhotoGuard(
  busy = false,
  failed = false,
): {
  onPhotoHeldChange: (held: boolean) => void;
  guard: (exit: () => void) => void;
  /** Runs the page's own cleanup move without asking, such as after a deleted draft. */
  leaveNow: (exit: () => void) => void;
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
  const guard = useCallback(
    (exit: () => void) => {
      if (held) setPendingExit(() => exit);
      else exit();
    },
    [held],
  );
  const dialog = (
    <>
      {dataRouter ? <HeldPhotoRouteGuard held={held} busy={busy} failed={failed} confirmed={confirmed} /> : null}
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
  const leaveNow = useCallback((exit: () => void) => {
    confirmed.current = true;
    try {
      exit();
    } finally {
      confirmed.current = false;
    }
  }, []);
  return { onPhotoHeldChange: setHeld, guard, leaveNow, dialog };
}
