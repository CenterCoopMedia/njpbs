import { act, fireEvent, render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { beforeEach, describe, expect, it } from "vitest";
import { useCursorPaging } from "../src/lib/use-cursor-paging";
import { HttpError } from "../src/lib/functions";

let lost: boolean | undefined;
function List({ user, list }: { user: string; list: string }) {
  const paging = useCursorPaging(user, list);
  return <>
    <p>Page {paging.number}, {paging.cursor ?? "start"}</p>
    <button onClick={() => paging.setPage(paging.nextPage(`c${paging.number}`, 30))}>Next</button>
    <button onClick={() => paging.setPage(paging.previousPage)}>Previous</button>
    <button onClick={() => { lost = paging.leaveLostPage(new HttpError(410, "Expired")); }}>Fail</button>
    <button onClick={() => paging.leaveEmptyPage(1, null)}>Load</button>
  </>;
}
function open(user = "ana", list = "images") {
  const router = createMemoryRouter([
    { path: "/media", element: <List user={user} list={list} /> },
    { path: "/activity", element: <h1>Activity</h1> },
  ], { initialEntries: ["/media"] });
  return { router, ...render(<RouterProvider router={router} />) };
}
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

describe("useCursorPaging", () => {
  beforeEach(() => sessionStorage.clear());

  it("opens the same page after a reload and after Back, with its way to the first page", async () => {
    const first = open();
    press("Next");
    press("Next");
    first.unmount();
    const { router } = open();
    expect(screen.getByText("Page 3, c2")).toBeInTheDocument();
    await act(() => router.navigate("/activity"));
    await act(() => router.navigate(-1));
    expect(screen.getByText("Page 3, c2")).toBeInTheDocument();
    press("Previous");
    expect(screen.getByText("Page 2, c1")).toBeInTheDocument();
    press("Previous");
    expect(screen.getByText("Page 1, start")).toBeInTheDocument();
  });

  it("opens the first page from a link, for another person, and in another list", async () => {
    const first = open();
    press("Next");
    await act(() => first.router.navigate("/activity"));
    await act(() => first.router.navigate("/media"));
    expect(screen.getByText("Page 1, start")).toBeInTheDocument();
    press("Next");
    first.unmount();
    for (const [user, list] of [["ben", "images"], ["ana", "audio"]] as const) {
      const other = open(user, list);
      expect(screen.getByText("Page 1, start")).toBeInTheDocument();
      other.unmount();
    }
  });

  it("leaves a returned page that is too old, and keeps the error of a page that staff turned to", () => {
    const first = open();
    press("Next");
    press("Fail");
    expect(lost).toBe(false);
    first.unmount();
    open();
    press("Fail");
    expect(lost).toBe(true);
    expect(screen.getByText("Page 1, start")).toBeInTheDocument();
  });

  it("opens the first page when the stored value is damaged", () => {
    sessionStorage.setItem("njpbs.admin.mediaPage.images", "{");
    open();
    expect(screen.getByText("Page 1, start")).toBeInTheDocument();
  });
});
