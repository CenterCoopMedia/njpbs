/**
 * A validation or summary link can point at a control inside a closed container: a <details>
 * section or a modal <dialog> whose owner keeps its state in React. Details open directly. A
 * dialog receives REVEAL_EVENT, which bubbles to its owner; the owner opens it synchronously
 * (flushSync) so the caller can focus the control right after.
 */
export const REVEAL_EVENT = "editor-reveal-control";

export function revealControl(target: HTMLElement): void {
  for (let parent = target.parentElement; parent; parent = parent.parentElement) {
    if (parent instanceof HTMLDetailsElement) parent.open = true;
    if (parent instanceof HTMLDialogElement && !parent.open)
      parent.dispatchEvent(new Event(REVEAL_EVENT, { bubbles: true }));
  }
}
