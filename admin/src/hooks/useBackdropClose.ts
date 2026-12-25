import { useRef, type MouseEvent } from "react";

function isOnBackdrop({ target, currentTarget, clientX, clientY }: MouseEvent<HTMLDialogElement>): boolean {
  if (target !== currentTarget) return false;
  const box = currentTarget.getBoundingClientRect();
  return clientX < box.left || clientX > box.right || clientY < box.top || clientY > box.bottom;
}

/**
 * Handlers that close a modal <dialog> on a click beside it. The browser sends the click of a drag
 * to the nearest element that holds both ends, so a text selection that starts in a field and ends
 * beside the dialog looks like a backdrop click. The press must have begun beside the dialog too.
 */
export function useBackdropClose(onClose: () => void) {
  const pressedInside = useRef(false);
  return {
    onPointerDownCapture: (event: MouseEvent<HTMLDialogElement>) => {
      pressedInside.current = !isOnBackdrop(event);
    },
    onClick: (event: MouseEvent<HTMLDialogElement>) => {
      if (!pressedInside.current && isOnBackdrop(event)) onClose();
    },
  };
}
