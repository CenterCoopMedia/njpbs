// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { focusAfterReply } from "../src/lib/focus-after-reply";

const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
/** Lets the observer report, then lets its frame run. */
const settle = async () => { await Promise.resolve(); await frame(); await frame(); };
const get = (id: string) => document.getElementById(id) as HTMLButtonElement;

beforeEach(() => {
  document.body.innerHTML = '<button id="save">Save</button><button id="edit" disabled>Edit</button><button id="other">Other</button>';
  get("save").focus();
});
// A press ends the wait of the last test.
afterEach(() => { document.dispatchEvent(new Event("pointerdown")); vi.restoreAllMocks(); });

it("moves the focus in the next frame when the place is ready", async () => {
  get("edit").disabled = false;
  focusAfterReply(() => get("edit"));
  expect(get("save")).toBe(document.activeElement);
  await frame();
  expect(document.activeElement).toBe(get("edit"));
});

it("waits for a control that is still disabled", async () => {
  focusAfterReply(() => get("edit"));
  await settle();
  expect(document.activeElement).toBe(get("save"));
  get("edit").disabled = false;
  await settle();
  expect(document.activeElement).toBe(get("edit"));
});

it("waits for a place that is not on the page yet", async () => {
  focusAfterReply(() => document.getElementById("heading"));
  await settle();
  document.body.insertAdjacentHTML("beforeend", '<h2 id="heading" tabindex="-1">Rundown</h2>');
  await settle();
  expect(document.activeElement?.id).toBe("heading");
});

it("moves again when the render that follows takes the focus away", async () => {
  get("edit").disabled = false;
  focusAfterReply(() => document.getElementById("edit"));
  await frame();
  get("edit").outerHTML = '<button id="edit" data-new>Edit</button>';
  await settle();
  expect(document.activeElement).toBe(get("edit"));
  expect(get("edit").dataset.new).toBeDefined();
});

it("leaves the focus where other code puts it after the move", async () => {
  get("edit").disabled = false;
  focusAfterReply(() => get("edit"));
  await frame();
  get("other").focus();
  document.body.append(document.createElement("p"));
  await settle();
  expect(document.activeElement).toBe(get("other"));
});

it("leaves the focus where other code puts it when the place already had the focus", async () => {
  focusAfterReply(() => get("save"));
  await settle();
  get("other").focus();
  document.body.append(document.createElement("p"));
  await settle();
  expect(document.activeElement).toBe(get("other"));
});

it.each(["pointerdown", "keydown", "click"])("stops at the first %s", async name => {
  const move = vi.fn(() => get("edit"));
  focusAfterReply(move);
  await settle();
  get("other").dispatchEvent(new Event(name, { bubbles: true }));
  move.mockClear();
  get("edit").disabled = false;
  await settle();
  expect(move).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(get("save"));
});

it("knows a move that the callback makes itself", async () => {
  get("edit").disabled = false;
  const move = vi.fn(() => { get("edit").focus(); });
  focusAfterReply(move);
  await frame();
  document.body.append(document.createElement("p"));
  await settle();
  expect(document.activeElement).toBe(get("edit"));
  expect(move).toHaveBeenCalledOnce();
});

it("replaces an earlier move", async () => {
  focusAfterReply(() => get("edit"));
  focusAfterReply(() => get("other"));
  get("edit").disabled = false;
  await settle();
  expect(document.activeElement).toBe(get("other"));
});
