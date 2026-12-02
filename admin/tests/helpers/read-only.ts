import { expect } from "vitest";

const TEXT_FIELD = ["text", "search", "url", "email", "tel", "number", "date", "time", "datetime-local", "month", "week"]
  .map(type => `input[type="${type}"]`).concat("input:not([type])", "textarea").join(", ");

// A control in a read-only document cannot change it. A text field is readonly and stays
// enabled, so keyboard users can reach and copy its value; any other control is disabled
// or aria-disabled.
export function expectReadOnlyControl(element: HTMLElement) {
  if (element.matches(TEXT_FIELD)) {
    expect(element).toHaveAttribute("readonly");
    expect(element).toBeEnabled();
  } else if (element.getAttribute("aria-disabled") !== "true") {
    expect(element).toBeDisabled();
  }
}
