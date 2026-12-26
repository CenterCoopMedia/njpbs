import { useCallback, useContext, useEffect, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { UNSAFE_DataRouterContext, useBeforeUnload, useBlocker } from "react-router";
import { Button, InlineMessage } from "./ui/Primitives";
import { LeaveGuardDialog } from "../routes/LeaveGuardDialog";
import { useRegisterExitGuard } from "../routes/ExitGuard";

// A photo that uploads, or waits while a save or conflict is open, is added
// later (#858). Leaving the profile drops it, so every exit asks first: the
// profile's own buttons through guard(), route links through the blocker, and
// sign-out through the shell's exit guard. Unsaved text in the profile form is
// lost on the same exits, so the same guard asks about it (#2452).
const TITLE = "Leave before the photo is added?";
const DESCRIPTION =
  "Your new photo is not added yet. If you leave now, it may not be added. Check the profile after you leave.";
const CONFIRM = "Leave without the photo";
const PHOTO_PROMPT = { title: TITLE, description: DESCRIPTION, confirmLabel: CONFIRM };
const PHOTO_AND_TEXT_PROMPT = {
  ...PHOTO_PROMPT,
  description: `${DESCRIPTION} Your other unsaved changes to the profile are lost too.`,
  confirmLabel: "Leave without the photo and changes",
};
const TEXT_PROMPT = {
  title: "Leave with unsaved changes?",
  description: "You have unsaved changes to this profile. If you leave now, they will be discarded.",
  confirmLabel: "Discard and leave",
};
type LeavePrompt = typeof PHOTO_PROMPT;

function HeldPhotoRouteGuard({
  held,
  dirty,
  prompt,
  busy,
  failed,
  confirmed,
}: {
  held: boolean;
  dirty: boolean;
  prompt: LeavePrompt;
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
      (held || dirty || (busy && historyAction === "POP")) &&
      !confirmed.current &&
      (currentLocation.pathname !== nextLocation.pathname || currentLocation.search !== nextLocation.search),
  );
  const blocked = blocker.state === "blocked";
  // Once the photo question is asked, it stays open until the person answers,
  // even if the upload finishes meanwhile: the photo may only be in the unsaved
  // form, or its attachment may have failed with a message they need to see.
  const asked = useRef<LeavePrompt | null>(null);
  // This move waited for a profile action.
  const waited = useRef(false);
  // A photo pending at any point during the wait also needs the person's answer,
  // so an upload that fails meanwhile keeps its message on screen.
  // Unsaved text waits for the request first: a save that succeeds leaves nothing to ask about.
  // After a failure the move is dropped instead, so no question covers the message.
  waited.current = blocked && (waited.current || busy);
  if (!blocked) asked.current = null;
  else if (held || (dirty && !busy && !(waited.current && failed))) asked.current = prompt;
  // A profile action in flight holds the move until its reply lands in its own
  // editor. With no photo at stake, the move then goes ahead after a success. After
  // a failure it is dropped, so the failure stays on screen (#917).
  useEffect(() => {
    if (!blocked || busy || held || asked.current) return;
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
  if (!asked.current) return null;
  return <LeaveGuardDialog {...asked.current} onCancel={() => blocker.reset()} onConfirm={() => blocker.proceed()} />;
}

export function useHeldPhotoGuard(
  busy = false,
  failed = false,
  /** The profile form has unsaved changes. */
  dirty = false,
): {
  onPhotoHeldChange: (held: boolean) => void;
  /** Asks before an exit that loses a held photo or unsaved changes. */
  guard: (exit: () => void) => void;
  /** Asks about a held photo only, for an exit that already asked about the text. */
  guardPhoto: (exit: () => void) => void;
  /** Runs the page's own cleanup move without asking, such as after a deleted draft. */
  leaveNow: (exit: () => void) => void;
  dialog: ReactNode;
} {
  const dataRouter = useContext(UNSAFE_DataRouterContext);
  const [held, setHeld] = useState(false);
  const [pendingExit, setPendingExit] = useState<{ exit: () => void; prompt: LeavePrompt } | null>(null);
  const prompt = held ? (dirty ? PHOTO_AND_TEXT_PROMPT : PHOTO_PROMPT) : TEXT_PROMPT;
  // True only while a confirmed exit runs. Its own URL change happens then;
  // an exit that leaves the editor open does not unlock later navigation.
  const confirmed = useRef(false);
  const hasUnsavedWork = useCallback(() => true, []);
  // Sign-out waits for a running save of the text, as a link does.
  useRegisterExitGuard(held || dirty ? { saving: busy && !held, hasUnsavedWork, prompt } : null);
  useBeforeUnload(
    useCallback(
      (event) => {
        // The photo field holds the page for its own photo.
        if (!dirty) return;
        event.preventDefault();
        event.returnValue = "";
      },
      [dirty],
    ),
  );
  const guard = useCallback(
    (exit: () => void) => {
      if (held || dirty) setPendingExit({ exit, prompt });
      else exit();
    },
    [dirty, held, prompt],
  );
  const guardPhoto = useCallback(
    (exit: () => void) => {
      if (held) setPendingExit({ exit, prompt: PHOTO_PROMPT });
      else exit();
    },
    [held],
  );
  const dialog = (
    <>
      {dataRouter ? (
        <HeldPhotoRouteGuard
          held={held}
          dirty={dirty}
          prompt={prompt}
          busy={busy}
          failed={failed}
          confirmed={confirmed}
        />
      ) : null}
      {pendingExit ? (
        <LeaveGuardDialog
          {...pendingExit.prompt}
          onCancel={() => setPendingExit(null)}
          onConfirm={() => {
            setPendingExit(null);
            confirmed.current = true;
            try {
              pendingExit.exit();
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
  return { onPhotoHeldChange: setHeld, guard, guardPhoto, leaveNow, dialog };
}
