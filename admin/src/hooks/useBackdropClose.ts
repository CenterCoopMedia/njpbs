import { useEffect, useRef, type MouseEvent as ReactMouseEvent } from "react";

function isOnBackdrop(dialog: HTMLDialogElement, { target, clientX, clientY }: MouseEvent): boolean {
  if (target !== dialog) return false;
  const box = dialog.getBoundingClientRect();
  return clientX < box.left || clientX > box.right || clientY < box.top || clientY > box.bottom;
}

/**
 * A handler that closes a modal <dialog> on a click beside it. The browser sends the click of a drag
 * to the nearest element that holds both ends, so a text selection that starts in a field and ends
 * beside the dialog looks like a backdrop click. The press must have begun beside the dialog too.
 */
export function useBackdropClose(onClose: () => void) {
  const press = useRef<PointerEvent | null>(null);
  useEffect(() => {
    // The editor puts its fields into a pane through portals, and React does not send their events to the pane.
    const remember = (event: PointerEvent) => {
      press.current = event;
    };
    document.addEventListener("pointerdown", remember, true);
    return () => document.removeEventListener("pointerdown", remember, true);
  }, []);
  return {
    onClick: ({ currentTarget, nativeEvent }: ReactMouseEvent<HTMLDialogElement>) => {
      if (isOnBackdrop(currentTarget, nativeEvent) && (!press.current || isOnBackdrop(currentTarget, press.current)))
        onClose();
    },
  };
}
