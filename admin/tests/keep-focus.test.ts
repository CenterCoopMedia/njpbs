import { fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installPointerFocusTracking } from "../src/lib/input-modality";
import { installKeepFocus } from "../src/lib/keep-focus";

const frames = async (count = 4) => {
  for (let i = 0; i < count; i += 1) await new Promise(requestAnimationFrame);
};

describe("keep focus", () => {
  let button: HTMLButtonElement;
  let stops: Array<() => void>;

  beforeEach(() => {
    document.body.innerHTML =
      '<section><div id="host"><button id="refresh">Refresh</button></div></section><button id="other">Other</button>';
    button = document.querySelector("#refresh")!;
    stops = [installPointerFocusTracking(), installKeepFocus()];
  });

  afterEach(() => {
    stops.forEach((stop) => stop());
    document.body.replaceChildren();
  });

  // Chrome drops the focus of a control that is disabled and reports it afterwards. jsdom keeps
  // the focus, so this drops it without a report and then sends the report that Chrome sends.
  const disable = () => {
    const silence = (event: Event) => event.stopImmediatePropagation();
    window.addEventListener("focusout", silence, true);
    button.blur();
    window.removeEventListener("focusout", silence, true);
    button.disabled = true;
    fireEvent.focusOut(button);
  };

  it("gives the focus back when the control is enabled again", async () => {
    button.focus();
    disable();
    await frames();
    expect(document.body).toHaveFocus();
    button.disabled = false;
    await frames();
    expect(button).toHaveFocus();
  });

  it("gives the focus to a new control with the same name in the same place", async () => {
    const host = document.querySelector("#host")!;
    button.focus();
    fireEvent.focusOut(button);
    host.innerHTML = "<p>Loading</p>";
    await frames();
    expect(document.body).toHaveFocus();
    host.innerHTML = "<button>Cancel</button><button>Refresh</button>";
    await frames();
    expect(host.lastElementChild).toHaveFocus();
  });

  it("does not take a control with the same name from another part of the screen", async () => {
    button.focus();
    fireEvent.focusOut(button);
    document.querySelector("section")!.remove();
    document.querySelector("#other")!.textContent = "Refresh";
    await frames();
    expect(document.body).toHaveFocus();
  });

  it("uses the wrapper that explains a control that stays disabled", async () => {
    document.querySelector<HTMLElement>("#host")!.tabIndex = 0;
    button.focus();
    disable();
    await frames();
    expect(document.querySelector("#host")).toHaveFocus();
  });

  it("does nothing when the screen or the person has moved the focus", async () => {
    button.focus();
    disable();
    await frames();
    const other = document.querySelector<HTMLElement>("#other")!;
    other.focus();
    button.disabled = false;
    await frames();
    expect(other).toHaveFocus();
  });

  it("does not take the focus out of an embed, which sends no event to the page", async () => {
    const embed = document.createElement("iframe");
    document.body.append(embed);
    button.focus();
    disable();
    await frames();
    const silence = (event: Event) => event.stopImmediatePropagation();
    window.addEventListener("focusin", silence, true);
    embed.focus();
    window.removeEventListener("focusin", silence, true);
    button.disabled = false;
    await frames();
    expect(embed).toHaveFocus();
  });

  it("does not bring back the focus after an intentional blur", async () => {
    button.focus();
    button.blur();
    button.title = "Changed";
    document.body.append(document.createElement("p"));
    await frames();
    expect(document.body).toHaveFocus();
  });

  it("does nothing after a tap", async () => {
    fireEvent.pointerDown(button);
    button.focus();
    disable();
    button.disabled = false;
    await frames();
    expect(document.body).toHaveFocus();
  });
});
