import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import { ContentQuickActionsBoundary, useRegisterContentQuickEditGuard } from "../src/context/ContentQuickActionsContext";
import type { ExitSaveOutcome } from "../src/lib/exit-save";
import { QuickEditLeaveGuard } from "../src/routes/QuickEditLeaveGuard";

afterEach(cleanup);

function Work({ dirty, saving, save }: { dirty: boolean; saving: boolean; save: () => Promise<ExitSaveOutcome> }) {
  useRegisterContentQuickEditGuard({ label: "Dataset", dirty, saving, save });
  return <p>Dataset entries</p>;
}

function open(work: { dirty: boolean; saving?: boolean; save?: () => Promise<ExitSaveOutcome> }) {
  const save = work.save ?? vi.fn(async (): Promise<ExitSaveOutcome> => ({ status: "saved" }));
  const router = createMemoryRouter([
    { path: "/", element: <p>Home</p> },
    { path: "/plugins/prices/editor", element: <><QuickEditLeaveGuard /><Work dirty={work.dirty} saving={work.saving ?? false} save={save} /></> },
  ], { initialEntries: ["/", "/plugins/prices/editor"], initialIndex: 1 });
  render(<ContentQuickActionsBoundary value={null}><RouterProvider router={router} /></ContentQuickActionsBoundary>);
  return { router, save };
}

it("holds Back while a dialog has unsaved work, and keeps the work or saves it", async () => {
  const { router, save } = open({ dirty: true });
  await waitFor(() => screen.getByText("Dataset entries"));
  await router.navigate(-1);
  fireEvent.click(await screen.findByRole("button", { name: "Keep editing" }));
  expect(screen.getByText("Dataset entries")).toBeTruthy();
  expect(save).not.toHaveBeenCalled();
  await router.navigate(-1);
  fireEvent.click(await screen.findByRole("button", { name: /save and leave/i }));
  expect(await screen.findByText("Home")).toBeTruthy();
  expect(save).toHaveBeenCalledOnce();
});

it("holds the page during a save without asking, and lets clean work go", async () => {
  const held = open({ dirty: true, saving: true });
  await waitFor(() => screen.getByText("Dataset entries"));
  await held.router.navigate(-1);
  expect(screen.getByText("Dataset entries")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Keep editing" })).toBeNull();
  cleanup();
  const clean = open({ dirty: false });
  await clean.router.navigate(-1);
  expect(await screen.findByText("Home")).toBeTruthy();
});
