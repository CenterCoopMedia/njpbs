import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { beforeEach, expect, it, vi } from "vitest";
import { ShellProvider, type ShellData } from "../src/routes/ShellContext";
import { SpotlightArchiveRoute } from "../src/routes/SpotlightArchiveRoute";

const mocks = vi.hoisted(() => ({
  search: vi.fn(),
  edit: vi.fn(),
  getIdToken: async () => "token",
}));

vi.mock("../src/context/AuthContext", () => ({ useAuth: () => ({ getIdToken: mocks.getIdToken }) }));
vi.mock("../src/lib/functions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/functions")>()),
  searchSpotlightArchive: mocks.search,
  editSpotlightArchiveStory: mocks.edit,
}));

const story = {
  id: "wp-example-news-62",
  title: "Riders get a new line",
  date: "2019-03-01",
  byline: "Example Writer",
  slug: "riders-get-a-new-line",
  inPosts: false,
};

function open(role: "admin" | "contributor") {
  const shell: ShellData = {
    principal: { id: "one", grants: [{ role }] },
    user: { uid: "one", email: "one@example.org", displayName: "One" } as ShellData["user"],
    userDoc: { accessTier: role },
    signOut: vi.fn(),
  };
  const router = createMemoryRouter(
    [
      {
        path: "/spotlight-archive",
        element: (
          <ShellProvider value={shell}>
            <SpotlightArchiveRoute />
          </ShellProvider>
        ),
      },
      { path: "*", element: <p>Post editor</p> },
    ],
    { initialEntries: ["/spotlight-archive"] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

beforeEach(() => {
  mocks.search.mockReset().mockResolvedValue({ total: 60, page: 1, pageSize: 50, stories: [story] });
  mocks.edit.mockReset().mockResolvedValue({ id: story.id, created: true });
});

it("searches by words and dates, and turns pages within that search", async () => {
  open("admin");
  await screen.findByText("March 1, 2019 · Example Writer");
  fireEvent.change(screen.getByLabelText("Title or byline"), { target: { value: "riders" } });
  fireEvent.change(screen.getByLabelText("From"), { target: { value: "2019-01-01" } });
  fireEvent.click(screen.getByRole("button", { name: "Search" }));
  const search = { query: "riders", from: "2019-01-01", to: "" };
  await waitFor(() => expect(mocks.search).toHaveBeenLastCalledWith("token", { ...search, page: 1 }));
  fireEvent.click(await screen.findByRole("button", { name: "Next" }));
  await waitFor(() => expect(mocks.search).toHaveBeenLastCalledWith("token", { ...search, page: 2 }));
});

it("moves a story into Posts and opens the editor in one action", async () => {
  mocks.edit.mockRejectedValueOnce(new Error("Another Post has this address."));
  const router = open("admin");
  fireEvent.click(await screen.findByRole("button", { name: `Edit ${story.title}` }));
  await screen.findByText("Another Post has this address.");
  fireEvent.click(screen.getByRole("button", { name: `Edit ${story.title}` }));
  await screen.findByText("Post editor");
  expect(router.state.location.pathname).toBe(`/content/post/${story.id}/edit`);
});

it("shows a contributor the stories without the edit action", async () => {
  open("contributor");
  await screen.findByText(story.title);
  expect(screen.queryByRole("button", { name: /^Edit/ })).toBeNull();
});
