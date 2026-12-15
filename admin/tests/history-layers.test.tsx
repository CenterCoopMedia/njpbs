import { act, fireEvent, render, screen } from "@testing-library/react";
import { StrictMode, useState } from "react";
import { createMemoryRouter, Link, Outlet, RouterProvider, useLocation } from "react-router";
import { describe, expect, it } from "vitest";
import { HistoryLayersProvider, useBaseLocationKey, useHistoryLayer } from "../src/lib/history-layers";

function Viewer({ keepOpen, onClose }: { keepOpen: boolean; onClose: () => void }) {
  useHistoryLayer("viewer", true, () => {
    if (keepOpen) return false;
    onClose();
    return true;
  });
  return <button onClick={onClose}>Close</button>;
}

function Page({ keepOpen = false }: { keepOpen?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <p>{open ? "viewer open" : "viewer closed"}</p>
      <button onClick={() => setOpen(true)}>Open</button>
      <Link to="/other">Other page</Link>
      {open ? <Viewer keepOpen={keepOpen} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function Shell() {
  const location = useLocation();
  const base = useBaseLocationKey();
  return (
    <>
      <output aria-label="notice scope">{base === location.key ? "page entry" : `under ${base}`}</output>
      <output aria-label="page key">{base}</output>
      <HistoryLayersProvider>
        <Outlet />
      </HistoryLayersProvider>
    </>
  );
}

function setup(keepOpen = false, strict = false) {
  const router = createMemoryRouter(
    [
      {
        element: <Shell />,
        children: [
          { path: "/list", element: <p>list</p> },
          { path: "/media", element: <Page keepOpen={keepOpen} /> },
          { path: "/other", element: <p>other</p> },
        ],
      },
    ],
    { initialEntries: ["/list", "/media"], initialIndex: 1 },
  );
  render(
    strict ? (
      <StrictMode>
        <RouterProvider router={router} />
      </StrictMode>
    ) : (
      <RouterProvider router={router} />
    ),
  );
  return router;
}

const layersOf = (router: ReturnType<typeof setup>) =>
  (router.state.location.state as { historyLayers?: string[] } | null)?.historyLayers ?? [];

describe("history layers", () => {
  it("closes the open layer on Back and leaves the page one more Back away", async () => {
    const router = setup();
    fireEvent.click(screen.getByText("Open"));
    expect(layersOf(router)).toEqual(["viewer"]);
    await act(() => router.navigate(-1));
    expect(screen.getByText("viewer closed")).toBeTruthy();
    expect(router.state.location.pathname).toBe("/media");
    await act(() => router.navigate(-1));
    expect(router.state.location.pathname).toBe("/list");
  });

  it("steps back past its own entry when closed by its button", async () => {
    const router = setup();
    fireEvent.click(screen.getByText("Open"));
    await act(async () => fireEvent.click(screen.getByText("Close")));
    expect(screen.getByText("viewer closed")).toBeTruthy();
    expect(layersOf(router)).toEqual([]);
    await act(() => router.navigate(-1));
    expect(router.state.location.pathname).toBe("/list");
  });

  it("pushes the entry again when the layer refuses to close", async () => {
    const router = setup(true);
    fireEvent.click(screen.getByText("Open"));
    await act(() => router.navigate(-1));
    expect(screen.getByText("viewer open")).toBeTruthy();
    expect(layersOf(router)).toEqual(["viewer"]);
  });

  it("keeps the page's notice scope while a layer is open", async () => {
    setup();
    const pageKey = screen.getByLabelText("page key").textContent;
    fireEvent.click(screen.getByText("Open"));
    expect(screen.getByLabelText("page key").textContent).toBe(pageKey);
    expect(screen.getByLabelText("notice scope").textContent).toBe(`under ${pageKey}`);
    // Closing returns to the same page entry, so notices and their Undo actions stay valid.
    await act(async () => fireEvent.click(screen.getByText("Close")));
    expect(screen.getByLabelText("page key").textContent).toBe(pageKey);
    expect(screen.getByLabelText("notice scope").textContent).toBe("page entry");
  });

  it("does not step back when the route leaves with a layer open, and Back skips the stale entry", async () => {
    const router = setup();
    fireEvent.click(screen.getByText("Open"));
    await act(async () => fireEvent.click(screen.getByText("Other page")));
    expect(router.state.location.pathname).toBe("/other");
    // Back lands on the viewer's old entry; the viewer is gone, so the page under it shows.
    await act(() => router.navigate(-1));
    expect(router.state.location.pathname).toBe("/media");
    expect(layersOf(router)).toEqual([]);
    expect(screen.getByText("viewer closed")).toBeTruthy();
    // Forward skips the stale entry the same way and reaches the later page.
    await act(() => router.navigate(1));
    expect(router.state.location.pathname).toBe("/other");
    await act(() => router.navigate(-1));
    expect(router.state.location.pathname).toBe("/media");
    await act(() => router.navigate(-1));
    expect(router.state.location.pathname).toBe("/list");
  });

  it("pushes one entry under StrictMode's effect replay", async () => {
    const router = setup(false, true);
    fireEvent.click(screen.getByText("Open"));
    expect(layersOf(router)).toEqual(["viewer"]);
    await act(() => router.navigate(-1));
    expect(screen.getByText("viewer closed")).toBeTruthy();
    await act(() => router.navigate(-1));
    expect(router.state.location.pathname).toBe("/list");
  });
});
