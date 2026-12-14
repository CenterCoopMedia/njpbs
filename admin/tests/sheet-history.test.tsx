import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { describe, expect, it } from "vitest";
import { HistoryLayersContext, readLayers, useHistoryLayer, useHistoryLayersOwner } from "../src/lib/sheet-history";

function Layer({ keepOpen = false }: { keepOpen?: boolean }) {
  const [open, setOpen] = useState(false);
  useHistoryLayer("details", open, () => {
    if (keepOpen) return false;
    setOpen(false);
    return true;
  });
  return (
    <>
      <p>{open ? "sheet open" : "sheet closed"}</p>
      <button onClick={() => setOpen(true)}>Open</button>
      <button onClick={() => setOpen(false)}>Close</button>
    </>
  );
}

function Page({ keepOpen }: { keepOpen?: boolean }) {
  const layers = useHistoryLayersOwner();
  return (
    <HistoryLayersContext.Provider value={layers}>
      <Layer keepOpen={keepOpen} />
    </HistoryLayersContext.Provider>
  );
}

function setup(keepOpen = false) {
  const router = createMemoryRouter(
    [
      { path: "/list", element: <p>list</p> },
      { path: "/media", element: <Page keepOpen={keepOpen} /> },
    ],
    { initialEntries: ["/list", "/media"], initialIndex: 1 },
  );
  render(<RouterProvider router={router} />);
  return router;
}

describe("history layers", () => {
  it("reads only the layer list from an entry's state", () => {
    expect(readLayers({ mediaLayers: ["clip", 3, "details"] })).toEqual(["clip", "details"]);
    expect(readLayers({ fromVideoBin: true })).toEqual([]);
    expect(readLayers(null)).toEqual([]);
  });

  it("closes the open layer on Back and leaves the page one more Back away", async () => {
    const router = setup();
    fireEvent.click(screen.getByText("Open"));
    expect(screen.getByText("sheet open")).toBeTruthy();
    expect(readLayers(router.state.location.state)).toEqual(["details"]);
    await act(() => router.navigate(-1));
    expect(screen.getByText("sheet closed")).toBeTruthy();
    expect(router.state.location.pathname).toBe("/media");
    await act(() => router.navigate(-1));
    expect(router.state.location.pathname).toBe("/list");
  });

  it("steps back past its own entry when closed by its button", async () => {
    const router = setup();
    fireEvent.click(screen.getByText("Open"));
    await act(async () => fireEvent.click(screen.getByText("Close")));
    expect(screen.getByText("sheet closed")).toBeTruthy();
    expect(readLayers(router.state.location.state)).toEqual([]);
    await act(() => router.navigate(-1));
    expect(router.state.location.pathname).toBe("/list");
  });

  it("pushes the entry again when the layer refuses to close", async () => {
    const router = setup(true);
    fireEvent.click(screen.getByText("Open"));
    await act(() => router.navigate(-1));
    expect(screen.getByText("sheet open")).toBeTruthy();
    expect(readLayers(router.state.location.state)).toEqual(["details"]);
  });
});
