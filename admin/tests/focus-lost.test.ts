import { afterEach, describe, expect, it } from "vitest";
import { focusIsLost } from "../src/lib/focus-lost";

describe("lost focus", () => {
  afterEach(() => document.body.replaceChildren());

  // jsdom keeps the focus on a disabled control, as Chrome 160 does until its next frame.
  it("counts a disabled control and a control in a disabled fieldset as lost", () => {
    document.body.innerHTML = '<fieldset><button>Save</button></fieldset><h2 tabindex="-1">Hardware</h2>';
    const [button, fieldset, heading] = ["button", "fieldset", "h2"].map((name) => document.querySelector(name)!) as [
      HTMLButtonElement, HTMLFieldSetElement, HTMLElement,
    ];
    expect(focusIsLost()).toBe(true);
    button.focus();
    expect(focusIsLost()).toBe(false);
    button.disabled = true;
    expect(focusIsLost()).toBe(true);
    button.disabled = false;
    fieldset.disabled = true;
    expect(document.activeElement).toBe(button);
    expect(button.disabled).toBe(false);
    expect(focusIsLost()).toBe(true);
    heading.focus();
    expect(focusIsLost()).toBe(false);
  });
});
