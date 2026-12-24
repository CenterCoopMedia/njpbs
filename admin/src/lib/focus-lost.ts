/**
 * True when no control has the focus, or when the control that has it is disabled and is about to lose it.
 *
 * A browser takes the focus from a disabled control late, and Chrome 160 does it later than Chrome 158. Code that runs
 * right after a save starts or ends can then still find the old button. `button.disabled` does not say it either: it is
 * false for a button inside a disabled fieldset. `:disabled` is true for both.
 */
export function focusIsLost(): boolean {
  const active = document.activeElement;
  return !active || active === document.body || active.matches(":disabled");
}
