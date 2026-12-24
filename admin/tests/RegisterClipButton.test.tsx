import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RegisterClipButton } from "../src/components/media/RegisterClipButton";

// Firebase identity/App Check is an external boundary. The HTTP helper is real.
vi.mock("../src/lib/firebase", () => ({ auth: { currentUser: null }, firebaseConfig: { projectId: "demo-njpbs" }, getRequiredAppCheckToken: async () => null }));

const wait = () => Response.json({ error: "Viewing-copy processing is at capacity", code: "wait_for_turn" }, { status: 503 });
const saved = () => Response.json({ success: true, asset: { id: "saved-clip", name: "County clip" } });
let answers: (() => Response)[];
let sent = 0;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  sent = 0;
  vi.stubGlobal("fetch", vi.fn(async () => answers[Math.min(sent++, answers.length - 1)]()));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
async function save() {
  render(<MemoryRouter><RegisterClipButton identity={{ sourceId: "video-library", assetId: "video" }} clipId="clip" attemptId="attempt"
    getIdToken={async () => "fixture-token"} disabled={false} /></MemoryRouter>);
  fireEvent.click(screen.getByRole("button", { name: "Save clip to video library" }));
  await pass(1_000);
}

it("waits for a free place and then saves the clip by itself", async () => {
  answers = [wait, wait, saved];
  await save();
  expect(screen.getByRole("status")).toHaveTextContent("This clip is saved by itself when a place is free");
  expect(screen.queryByText("Clip could not be saved")).toBeNull();
  await pass(30_000);
  expect(sent).toBe(3);
  expect(screen.getByRole("link", { name: "County clip" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Stop waiting" })).toBeNull();
});

it("stops waiting on request, sends nothing more and can be started again", async () => {
  answers = [wait, saved];
  await save();
  fireEvent.click(screen.getByRole("button", { name: "Stop waiting" }));
  await pass(60_000);
  expect(sent).toBe(1);
  expect(screen.queryByText("Clip could not be saved")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Save clip to video library" }));
  await pass(1_000);
  expect(screen.getByRole("link", { name: "County clip" })).toBeVisible();
});

it("shows any other refusal at once", async () => {
  answers = [() => Response.json({ error: "The selected clip changed while it was being saved" }, { status: 409 })];
  await save();
  expect(screen.getByText("The selected clip changed while it was being saved")).toBeVisible();
  await pass(60_000);
  expect(sent).toBe(1);
});
