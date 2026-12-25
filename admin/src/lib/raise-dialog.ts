const canReadModality = () => typeof CSS !== "undefined" && !!CSS.supports?.("selector(:modal)");

export function isModalDialog(dialog: HTMLDialogElement): boolean {
  return canReadModality() && dialog.matches(":modal");
}

/** An open dialog whose element moved in the page: it keeps `open` and leaves the top layer. */
export function lostModality(dialog: HTMLDialogElement): boolean {
  return dialog.open && canReadModality() && !dialog.matches(":modal");
}

/** The dialog opens again at once, so its own close handler, which can erase a draft, must not run. */
function showAgain(dialog: HTMLDialogElement): void {
  if (dialog.open) {
    const skip = (event: Event) => {
      // The close of a dialog inside this one passes here too.
      if (event.target !== dialog) return;
      dialog.removeEventListener("close", skip, true);
      event.stopImmediatePropagation();
    };
    dialog.addEventListener("close", skip, true);
    dialog.close();
  }
  dialog.showModal();
}

/**
 * Shows an open dialog as modal again. The browser puts a dialog on top each time it is shown, so the
 * dialogs that were over it are shown again after it: first `nested`, the ones inside it, then the ones
 * of the shell, such as the upload window. The shell opens those over the page and never inside it.
 */
export function raiseDialog(dialog: HTMLDialogElement, nested: readonly HTMLDialogElement[]): void {
  const over = [...document.querySelectorAll<HTMLDialogElement>("dialog[open]")].filter(
    (other) => other !== dialog && !other.contains(dialog) && !dialog.contains(other) && isModalDialog(other),
  );
  const focused = document.activeElement;
  for (const each of [dialog, ...nested, ...over]) showAgain(each);
  // Only the top dialog can hold the focus, and showing it again moved the focus to its first control.
  if (focused instanceof HTMLElement && (over.at(-1) ?? nested.at(-1))?.contains(focused))
    focused.focus({ preventScroll: true });
}
