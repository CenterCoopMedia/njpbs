import { act, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { expect, it, vi } from "vitest";

const loadPublishActivitySummary = vi.hoisted(() => vi.fn(async () => ({ activeCount: 0, recoveryCount: 0 })));
const getIdToken = vi.hoisted(() => async () => "token");
vi.mock("../src/context/AuthContext", async (original) => ({
  ...(await original<object>()),
  useAuth: () => ({ getIdToken }),
}));
vi.mock("../src/lib/publish-activity", async (original) => ({
  ...(await original<object>()),
  loadPublishActivitySummary,
}));
vi.mock("../src/lib/functions", async (original) => ({
  ...(await original<object>()),
  cmsListContent: async () => ({
    records: [],
    total: 0,
    allCount: 0,
    mineCount: 0,
    assignedCount: 0,
    page: 1,
    pageCount: 1,
    statusCounts: { draft: 0, approved: 0, scheduled: 0, published: 0, archived: 0 },
  }),
  cmsGetNewsroomBanner: async () => ({}),
  cmsYourWork: async () => {
    throw new Error("Not part of this test");
  },
}));
import { DashboardRoute } from "../src/routes/DashboardRoute";
import { ShellProvider } from "../src/routes/ShellContext";

const user = { uid: "admin-1" };
const principal = { id: user.uid, grants: [{ role: "admin" }] };
const home = (changed: number) => (
  <ShellProvider value={{ principal, user, userDoc: { preferences: { changed } }, signOut: () => {} } as never}>
    <MemoryRouter>
      <DashboardRoute />
    </MemoryRouter>
  </ShellProvider>
);

it("reads the publish activity once while Home is open, also when the profile refreshes (#2446)", async () => {
  const view = render(home(0));
  await screen.findByRole("heading", { name: "Home" });
  for (const change of [1, 2, 3]) await act(async () => view.rerender(home(change)));
  expect(loadPublishActivitySummary).toHaveBeenCalledTimes(1);
});
