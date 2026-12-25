import { confirmLoadSaved } from "./helpers/load-saved";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StoryListNote } from "../src/components/StoryListNote";
import { HttpError, type StoryListStory, type StoryListSummary } from "../src/lib/functions";
import { StoryListsPage, type StoryListsApi } from "../src/routes/StoryListsRoute";

const story = (id: string, title: string, state: StoryListStory["state"] = "live"): StoryListStory => ({
  id, title, state, ...(state === "live" ? { date: "2026-12-02" } : {}),
});
const STORIES = [story("one", "River towns"), story("two", "Old pipes"), story("three", "Lead pipe", "not_live"), story("four", "Water bills"), story("five", "School year")];
const list = (over: Partial<StoryListSummary> = {}): StoryListSummary => ({
  id: "clean-water-000001", name: "Clean water", postIds: ["one", "two", "three"], version: 4, published: true, unpublishedChanges: false, ...over,
});
const other = list({ id: "schools-0000000001", name: "Schools", postIds: ["five"], published: false });
const rows = (ids: string[]) => ids.map((id) => STORIES.find((item) => item.id === id)!);

function api(over: Partial<StoryListsApi> = {}) {
  return {
    list: vi.fn(async () => ({ lists: [list(), other] })),
    get: vi.fn(async (id: string) => {
      const found = id === other.id ? other : list();
      return { list: found, stories: rows(found.postIds) };
    }),
    search: vi.fn(async (query: string) => {
      const found = STORIES.filter((item) => item.title.toLowerCase().includes(query.toLowerCase()));
      return { stories: found, total: found.length };
    }),
    change: vi.fn(async (body) =>
      body.action === "remove" ? {} : {
        list: list({
          id: body.id,
          name: "name" in body ? body.name : "Clean water",
          postIds: "postIds" in body ? body.postIds : list().postIds,
          version: body.baseVersion + 1,
          published: body.action === "publish",
        }),
        stories: rows("postIds" in body ? body.postIds : list().postIds),
      }),
    ...over,
  } satisfies StoryListsApi;
}
function open(transport = api(), path = "/story-lists", access = { canEdit: true, canPublish: true }) {
  const router = createMemoryRouter(
    [
      { path: "/story-lists/:listId?", element: <StoryListsPage api={transport} {...access} /> },
      { path: "/elsewhere", element: <h1>Elsewhere</h1> },
    ],
    { initialEntries: [path] },
  );
  render(<RouterProvider router={router} />);
  return { transport, router };
}
const nameField = () => screen.findByRole("textbox", { name: "Name of the list" });
const order = () => within(screen.getByRole("list", { name: "Stories in this list" })).getAllByRole("listitem").map((item) => item.querySelector("a, strong")?.textContent);
const button = (name: string | RegExp) => screen.getByRole("button", { name });

describe("Story lists page", () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView ??= () => {};
  });
  afterEach(() => vi.useRealTimers());

  it("opens the first published list and shows only live stories to readers", async () => {
    open();
    expect(await nameField()).toHaveValue("Clean water");
    expect(order()).toEqual(["River towns", "Old pipes", "Lead pipe"]);
    expect(screen.getByText("Not live. Readers see it here after you publish the story.")).toBeInTheDocument();
    const preview = screen.getByRole("region", { name: "What readers see" });
    expect(preview).toHaveTextContent("Part 1 of 2: Clean water");
    expect(within(preview).getAllByRole("listitem").map((item) => item.querySelector("span")?.textContent)).toEqual(["River towns", "Old pipes"]);
    expect(button("Save draft")).toBeDisabled();
    expect(button("Publish")).toBeDisabled();
  });

  it("changes the order, removes a story, and publishes the exact content on the version it opened", async () => {
    const { transport } = open(api({ list: vi.fn(async () => ({ lists: [list(), { ...other, published: true }] })) }));
    await nameField();
    fireEvent.click(button("Move down, River towns"));
    expect(order()).toEqual(["Old pipes", "River towns", "Lead pipe"]);
    fireEvent.click(button("Remove Old pipes from this list"));
    expect(order()).toEqual(["River towns", "Lead pipe"]);
    await waitFor(() => expect(button("Remove River towns from this list")).toHaveFocus());
    fireEvent.change(await nameField(), { target: { value: "Zinc pipes" } });
    fireEvent.click(button("Publish"));
    await screen.findByText("Published. Readers see this list on its live stories.");
    expect(transport.change).toHaveBeenCalledExactlyOnceWith({ action: "publish", id: list().id, baseVersion: 4, name: "Zinc pipes", postIds: ["one", "three"] });
    // The new name sorts after "Schools", and the open list stays open.
    expect(await nameField()).toHaveValue("Zinc pipes");
    expect(button("Publish")).toBeDisabled();
  });

  it("adds a found story once and explains a story that is in another list", async () => {
    open();
    await nameField();
    const search = screen.getByRole("searchbox", { name: "Add a story" });
    fireEvent.change(search, { target: { value: "water" } });
    fireEvent.click(await screen.findByRole("button", { name: "Add Water bills" }));
    expect(order()).toEqual(["River towns", "Old pipes", "Lead pipe", "Water bills"]);
    const added = button("Water bills is in this list");
    fireEvent.click(added);
    expect(order()).toHaveLength(4);
    fireEvent.change(search, { target: { value: "school" } });
    expect(await screen.findByText("In the list “Schools”. A story can be in one list.")).toBeInTheDocument();
    expect(button("Add School year")).toBeDisabled();
  });

  it("tells the number of all matches when it shows only a part of them", async () => {
    open(api({ search: vi.fn(async () => ({ stories: STORIES, total: 60 })) }));
    await nameField();
    fireEvent.change(screen.getByRole("searchbox", { name: "Add a story" }), { target: { value: "water" } });
    expect(await screen.findByText("60 stories found. The 5 changed last are shown.")).toBeInTheDocument();
  });

  it("creates a list and keeps the form open at its own address", async () => {
    const { transport, router } = open(api({ list: vi.fn(async () => ({ lists: [] })) }));
    expect(await screen.findByText("No story lists yet")).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("link", { name: "New list" })[0]);
    fireEvent.change(await nameField(), { target: { value: "New series" } });
    fireEvent.click(button("Save draft"));
    await screen.findByText("Draft saved. The public site did not change.");
    const sent = vi.mocked(transport.change).mock.calls[0][0];
    expect(sent).toMatchObject({ action: "save", baseVersion: 0, name: "New series", postIds: [] });
    expect(sent.id).toMatch(/^[a-z0-9-]{16,64}$/);
    await waitFor(() => expect(router.state.location.pathname).toBe(`/story-lists/${sent.id}`));
    expect(transport.get).not.toHaveBeenCalled();
    expect(await nameField()).toHaveValue("New series");
  });

  it("saves a new list and then opens the page the person chose", async () => {
    const { transport, router } = open(api(), "/story-lists/new");
    fireEvent.change(await nameField(), { target: { value: "New series" } });
    void router.navigate("/elsewhere");
    fireEvent.click(await screen.findByRole("button", { name: "Save and leave" }));
    expect(await screen.findByRole("heading", { name: "Elsewhere" })).toBeInTheDocument();
    expect(transport.change).toHaveBeenCalledOnce();
  });

  it.each([["a first save", "/story-lists/new"], ["a delete", `/story-lists/${list().id}`]])("keeps the page a person chose during %s", async (_, path) => {
    let finish = () => {};
    const base = api();
    const { router, transport } = open(api({ change: vi.fn(async (body) => {
      await new Promise<void>((resolve) => { finish = resolve; });
      return base.change(body);
    }) }), path);
    if (path.endsWith("/new")) {
      fireEvent.change(await nameField(), { target: { value: "New series" } });
      fireEvent.click(button("Save draft"));
    } else {
      await nameField();
      fireEvent.click(button("Delete list"));
      fireEvent.click(within(await screen.findByRole("dialog", { name: "Delete this list?" })).getByRole("button", { name: "Delete list" }));
    }
    await waitFor(() => expect(transport.change).toHaveBeenCalledOnce());
    act(() => void router.navigate("/elsewhere"));
    expect(router.state.location.pathname).toBe(path);
    finish();
    expect(await screen.findByRole("heading", { name: "Elsewhere" })).toBeInTheDocument();
  });

  it("keeps a new list open when the other lists cannot be loaded", async () => {
    const lists = vi.fn(async () => ({ lists: [other] })).mockRejectedValueOnce(new HttpError(403, "Not now."));
    open(api({ list: lists }), "/story-lists/new");
    fireEvent.change(await nameField(), { target: { value: "New series" } });
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByText("Story lists are not available")).toBeNull());
    expect(await nameField()).toHaveValue("New series");
  });

  it("keeps the work after a refusal and reloads only when asked", async () => {
    const { transport } = open(api({
      change: vi.fn(async () => {
        throw new HttpError(409, "Someone else changed this list. Reload it before you change it.", { code: "story_list_conflict" });
      }),
    }));
    fireEvent.change(await nameField(), { target: { value: "My name" } });
    fireEvent.click(button("Save draft"));
    expect(await screen.findByText("Someone else changed this list. Reload it before you change it.")).toBeInTheDocument();
    expect(await nameField()).toHaveValue("My name");
    fireEvent.click(button("Reload the list"));
    confirmLoadSaved("My name");
    expect(screen.queryByRole("textbox", { name: "Name of the list" })).toBeNull();
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Name of the list" })).toHaveValue("Clean water"));
    expect(transport.get).toHaveBeenCalledTimes(2);
  });

  it("asks before it leaves unsaved work or deletes a list", async () => {
    const { transport, router } = open();
    fireEvent.change(await nameField(), { target: { value: "My name" } });
    void router.navigate("/elsewhere");
    fireEvent.click(await screen.findByRole("button", { name: "Keep editing" }));
    expect(router.state.location.pathname).toBe(`/story-lists/${list().id}`);
    fireEvent.change(await nameField(), { target: { value: "Clean water" } });
    fireEvent.click(button("Delete list"));
    const dialog = await screen.findByRole("dialog", { name: "Delete this list?" });
    expect(transport.change).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete list" }));
    await waitFor(() => expect(transport.change).toHaveBeenCalledExactlyOnceWith({ action: "remove", id: list().id, baseVersion: 4 }));
    await waitFor(() => expect(screen.queryByRole("link", { name: /Clean water/ })).toBeNull());
  });

  it("repeats a failed read by itself", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const lists = vi.fn(async () => ({ lists: [list()] })).mockRejectedValueOnce(new Error("network"));
    open(api({ list: lists }));
    await vi.advanceTimersByTimeAsync(1_100);
    expect(await nameField()).toHaveValue("Clean water");
    expect(lists).toHaveBeenCalledTimes(2);
  });

  it("shows a list without change controls to people who only read", async () => {
    open(api(), "/story-lists", { canEdit: false, canPublish: false });
    expect(await nameField()).toHaveAttribute("readonly");
    for (const name of ["Save draft", "Publish", "Delete list", /^Remove/, /^Move/])
      expect(screen.queryByRole("button", { name })).toBeNull();
    expect(screen.queryByRole("link", { name: "New list" })).toBeNull();
  });

  it("links from a story to its list", () => {
    const router = createMemoryRouter([{ path: "/", element: <StoryListNote list={list()} /> }]);
    render(<RouterProvider router={router} />);
    expect(screen.getByRole("link", { name: "Clean water" })).toHaveAttribute("href", `/story-lists/${list().id}`);
  });
});
