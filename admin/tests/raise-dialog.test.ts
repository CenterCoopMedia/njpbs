import { afterEach, expect, it, vi } from "vitest";
import { raiseDialog } from "../src/lib/raise-dialog";

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

it("hides only the closes of its own showing, also when two dialogs are raised twice at once", () => {
  // The browser sends each close event after the current work, in the order of the calls.
  const events: HTMLDialogElement[] = [];
  const show = vi.fn(function (this: HTMLDialogElement) { this.open = true; });
  const close = vi.fn(function (this: HTMLDialogElement) { this.open = false; events.push(this); });
  HTMLDialogElement.prototype.showModal = show;
  HTMLDialogElement.prototype.close = close;
  const send = () => { for (const dialog of events.splice(0)) dialog.dispatchEvent(new Event("close")); };
  document.body.innerHTML = "<dialog open><dialog open></dialog></dialog>";
  const [outer, inner] = [...document.querySelectorAll("dialog")];
  const closed: string[] = [];
  outer.addEventListener("close", (event) => { if (event.target === outer) closed.push("outer"); });
  inner.addEventListener("close", () => closed.push("inner"));

  raiseDialog(outer, [inner]);
  raiseDialog(outer, [inner]);
  send();
  expect(closed).toEqual([]);

  inner.close();
  outer.close();
  send();
  expect(closed).toEqual(["inner", "outer"]);
});
