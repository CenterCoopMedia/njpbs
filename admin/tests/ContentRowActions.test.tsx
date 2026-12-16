import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Principal } from "../../packages/content-core/src/rbac";
import { ContentRowActions, type ContentRowTarget } from "../src/components/ContentRowActions";
import { SuccessNoticeProvider } from "../src/components/ui/SuccessNoticeRegion";
import {
  ContentQuickActionsBoundary,
  useRegisterContentQuickEditGuard,
  type ContentQuickActionsApi,
} from "../src/context/ContentQuickActionsContext";
import { HttpError } from "../src/lib/functions";

const admin: Principal = { id: "a1", grants: [{ role: "admin" }] };
const editor: Principal = { id: "e1", grants: [{ role: "editor" }] };

function setRowHidesInline(hidden: boolean) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (query: string) => ({
      matches: query.includes("max-width: 1100px") ? hidden : false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  });
}

function api(overrides: Partial<ContentQuickActionsApi> = {}): ContentQuickActionsApi {
  return {
    principal: admin,
    loadPage: vi.fn(async () => null),
    savePageMetadata: vi.fn(async () => ({})),
    loadRecord: vi.fn(async () => null),
    saveRecordMetadata: vi.fn(async () => ({})),
    transition: vi.fn(async (request) => ({
      id: request.id,
      status: request.action === "archive" ? "archived" : "draft",
      version: request.baseVersion + 1,
    })),
    duplicatePost: vi.fn(async () => ({ id: "copy-1", version: 1 })),
    ...overrides,
  };
}

const post: ContentRowTarget = {
  collection: "cmsPosts",
  id: "post-1",
  kind: "post",
  title: "Transit funding explained",
  status: "published",
  version: 7,
  liveSourceVersion: 7,
  editorPath: "/content/post/post-1/edit",
  liveUrl: "https://example.org/news/transit-funding",
  resource: {},
};

function Where() {
  const location = useLocation();
  return <p data-testid="where">{`${location.pathname}${location.search}${location.hash}`}</p>;
}

function RoutedNotices({ children }: { children: ReactNode }) {
  const location = useLocation();
  return <SuccessNoticeProvider routeKey={`${location.pathname}${location.search}`}>{children}</SuccessNoticeProvider>;
}

function MoveOn() {
  const navigate = useNavigate();
  return (
    <>
      <button type="button" onClick={() => navigate("/content?page=2")}>
        Next page
      </button>
      <button type="button" onClick={() => navigate("/settings")}>
        Leave the list
      </button>
    </>
  );
}

function DirtyQuickEdit() {
  useRegisterContentQuickEditGuard({
    label: "Quick edit",
    dirty: true,
    saving: false,
    save: async () => ({ status: "saved" }),
  });
  return null;
}

function renderRow({
  quick = api(),
  target = post,
  details,
  onChanged = vi.fn(),
  persistentEditorDirty,
  quickEditDirty = false,
}: {
  quick?: ContentQuickActionsApi | null;
  target?: ContentRowTarget;
  details?: { expanded: boolean; toggle: () => void };
  onChanged?: () => void;
  persistentEditorDirty?: boolean;
  quickEditDirty?: boolean;
} = {}) {
  render(
    <MemoryRouter initialEntries={["/content"]}>
      <RoutedNotices>
        <ContentQuickActionsBoundary value={quick}>
          <Routes>
            <Route
              path="/content"
              element={
                <>
                  {quickEditDirty ? <DirtyQuickEdit /> : null}
                  <MoveOn />
                  <ContentRowActions
                    target={target}
                    details={details}
                    persistentEditorDirty={persistentEditorDirty}
                    onChanged={onChanged}
                    primaryAction={<a href={target.editorPath}>Edit</a>}
                  />
                </>
              }
            />
            <Route path="*" element={<Where />} />
          </Routes>
        </ContentQuickActionsBoundary>
      </RoutedNotices>
    </MemoryRouter>,
  );
  return { quick, onChanged };
}

function openMenu(title = post.title) {
  fireEvent.click(screen.getByRole("button", { name: `${title} actions` }));
  return screen.getByRole("menu", { name: `${title} actions` });
}

async function expectNotice(text: string | RegExp) {
  await waitFor(() => expect(document.querySelector(".success-notice")).toHaveTextContent(text));
}

function itemNames(menu: HTMLElement) {
  return within(menu)
    .getAllByRole("menuitem")
    .map((item) => item.textContent);
}

describe("ContentRowActions", () => {
  beforeEach(() => setRowHidesInline(false));
  afterEach(() => vi.restoreAllMocks());

  it("offers actions the row does not show, with the destructive one last", () => {
    renderRow({ details: { expanded: false, toggle: vi.fn() } });
    expect(itemNames(openMenu())).toEqual([
      "View live",
      "Version history",
      "Copy live link",
      "Copy Boardwalk link",
      "Duplicate Opens a new draft copy",
      "Revert to draft Takes it off the public site",
      "Move to recycle bin",
    ]);
  });

  it.each([
    [{ quickEditDirty: true }, "Save or discard your quick edits first."],
    [{ persistentEditorDirty: true }, "Save or discard the full editor draft first."],
  ])("holds status changes while unsaved work is open (%o)", (options, reason) => {
    const { quick } = renderRow(options);
    const menu = openMenu();
    const recycle = within(menu).getByRole("menuitem", { name: new RegExp(`^Move to recycle bin ${reason}`) });
    expect(recycle).toHaveAttribute("aria-disabled", "true");
    expect(within(menu).getByRole("menuitem", { name: /^Revert to draft/ })).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(recycle);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(quick!.transition).not.toHaveBeenCalled();
  });

  it("adds the row's Details toggle only where the row hides it", () => {
    const toggle = vi.fn();
    setRowHidesInline(true);
    renderRow({ details: { expanded: false, toggle } });
    fireEvent.click(within(openMenu()).getByRole("menuitem", { name: "Show details" }));
    expect(toggle).toHaveBeenCalledTimes(1);
  });

  it("hides actions the user has no rights for and actions the row cannot take", () => {
    renderRow({ quick: api({ principal: editor }), target: { ...post, kind: "event" } });
    const names = itemNames(openMenu());
    expect(names).toContain("Revert to draft Takes it off the public site");
    expect(names).not.toContain("Move to recycle bin");
    expect(names.some((name) => name?.startsWith("Duplicate"))).toBe(false);
  });

  it("shows only links and history without a signed-in session or a saved version", () => {
    renderRow({ quick: null, target: { ...post, status: "draft", liveSourceVersion: undefined, liveUrl: null } });
    expect(itemNames(openMenu())).toEqual(["Version history", "Copy Boardwalk link"]);
  });

  it("opens the editor at its version history", () => {
    renderRow();
    fireEvent.click(within(openMenu()).getByRole("menuitem", { name: "Version history" }));
    expect(screen.getByTestId("where")).toHaveTextContent("/content/post/post-1/edit#history");
  });

  it("keeps the editor query when it opens version history", () => {
    renderRow({ target: { ...post, editorPath: "/content/post/post-1/edit?figure=f2" } });
    fireEvent.click(within(openMenu()).getByRole("menuitem", { name: "Version history" }));
    expect(screen.getByTestId("where")).toHaveTextContent("/content/post/post-1/edit?figure=f2#history");
  });

  it("copies the Boardwalk link of the row", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    renderRow();
    fireEvent.click(within(openMenu()).getByRole("menuitem", { name: "Copy Boardwalk link" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("http://localhost:3000/content/post/post-1/edit"));
    await expectNotice("Boardwalk link copied.");
  });

  it("moves to the recycle bin once, however often Confirm is pressed, and Undo restores it", async () => {
    const { quick, onChanged } = renderRow();
    fireEvent.click(within(openMenu()).getByRole("menuitem", { name: "Move to recycle bin" }));
    const dialog = screen.getByRole("dialog", { name: `Move “${post.title}” to recycle bin?` });
    const confirm = within(dialog).getByRole("button", { name: "Move to recycle bin" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(quick!.transition).toHaveBeenCalledTimes(1);
    expect(quick!.transition).toHaveBeenCalledWith({
      collection: "cmsPosts",
      id: "post-1",
      action: "archive",
      baseVersion: 7,
    });
    expect(onChanged).toHaveBeenCalledTimes(1);
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(quick!.transition).toHaveBeenLastCalledWith({
        collection: "cmsPosts",
        id: "post-1",
        action: "restore",
        baseVersion: 8,
      }),
    );
    await expectNotice(`“${post.title}” is back as a draft.`);
  });

  it("keeps Undo when the list moves back a page after the move", async () => {
    renderRow();
    fireEvent.click(within(openMenu()).getByRole("menuitem", { name: "Move to recycle bin" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Move to recycle bin" }));
    await screen.findByRole("button", { name: "Undo" });
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await expectNotice(`“${post.title}” is back as a draft.`);
    expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
  });

  it("reports a failed Undo after the list moves back a page", async () => {
    const transition = vi
      .fn<ContentQuickActionsApi["transition"]>()
      .mockResolvedValueOnce({ id: "post-1", status: "archived", version: 8 })
      .mockRejectedValueOnce(new Error("Network error"));
    renderRow({ quick: api({ transition }) });
    fireEvent.click(within(openMenu()).getByRole("menuitem", { name: "Move to recycle bin" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Move to recycle bin" }));
    await screen.findByRole("button", { name: "Undo" });
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await expectNotice("Network error");
  });

  it("says Undo brings a live item back as a draft", async () => {
    renderRow();
    fireEvent.click(within(openMenu()).getByRole("menuitem", { name: "Move to recycle bin" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Move to recycle bin" }));
    await expectNotice(`“${post.title}” moved to recycle bin. Undo brings it back as a draft.`);
  });

  it("closes, reloads and keeps the server's reason when Revert to draft is refused", async () => {
    const transition = vi.fn(async () => {
      throw new HttpError(409, "This document changed since you opened it. Reload before changing its lifecycle.");
    });
    const { onChanged } = renderRow({ quick: api({ transition }) });
    fireEvent.click(within(openMenu()).getByRole("menuitem", { name: /^Revert to draft/ }));
    fireEvent.click(
      within(screen.getByRole("dialog", { name: `Revert “${post.title}” to draft?` })).getByRole("button", {
        name: "Revert to draft",
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(onChanged).toHaveBeenCalledTimes(1);
    await expectNotice("This document changed since you opened it. Reload before changing its lifecycle.");
  });

  it("keeps the dialog open with the reason when the server refuses for another cause", async () => {
    const transition = vi.fn(async () => {
      throw new Error("Unpublish access is required.");
    });
    renderRow({ quick: api({ transition }) });
    fireEvent.click(within(openMenu()).getByRole("menuitem", { name: /^Revert to draft/ }));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Revert to draft" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Unpublish access is required.");
  });

  it("duplicates once per saved version and opens the copy", async () => {
    let finish!: (value: Record<string, unknown>) => void;
    const duplicatePost = vi.fn(
      () =>
        new Promise<Record<string, unknown>>((resolve) => {
          finish = resolve;
        }),
    );
    renderRow({ quick: api({ duplicatePost }) });
    fireEvent.click(within(openMenu()).getByRole("menuitem", { name: /^Duplicate/ }));
    fireEvent.click(within(openMenu()).getByRole("menuitem", { name: /^Duplicate/ }));
    expect(duplicatePost).toHaveBeenCalledTimes(1);
    const [, version, key] = duplicatePost.mock.calls[0] as unknown as [string, number, string];
    expect(version).toBe(7);
    expect(key).toMatch(/^[0-9a-f-]{36}$/);
    await act(async () => finish({ id: "copy-1", version: 1 }));
    expect(screen.getByTestId("where")).toHaveTextContent("/content/post/copy-1/edit");
  });

  it("reuses the duplicate key when a lost response is retried", async () => {
    const duplicatePost = vi
      .fn<ContentQuickActionsApi["duplicatePost"]>()
      .mockRejectedValueOnce(new Error("Network error"))
      .mockResolvedValueOnce({ id: "copy-1", version: 1 });
    renderRow({ quick: api({ duplicatePost }) });
    fireEvent.click(within(openMenu()).getByRole("menuitem", { name: /^Duplicate/ }));
    await expectNotice(/was not duplicated. Network error/);
    fireEvent.click(within(openMenu()).getByRole("menuitem", { name: /^Duplicate/ }));
    await waitFor(() => expect(duplicatePost).toHaveBeenCalledTimes(2));
    expect(duplicatePost.mock.calls[1][2]).toBe(duplicatePost.mock.calls[0][2]);
  });

  it("does not open a late copy after staff leave the list", async () => {
    let finish!: (value: Record<string, unknown>) => void;
    const duplicatePost = vi.fn(
      () =>
        new Promise<Record<string, unknown>>((resolve) => {
          finish = resolve;
        }),
    );
    renderRow({ quick: api({ duplicatePost }) });
    fireEvent.click(within(openMenu()).getByRole("menuitem", { name: /^Duplicate/ }));
    fireEvent.click(screen.getByRole("button", { name: "Leave the list" }));
    await act(async () => finish({ id: "copy-1", version: 1 }));
    expect(screen.getByTestId("where")).toHaveTextContent("/settings");
  });

  it("stays on the page staff moved to when a copy finishes late", async () => {
    let finish!: (value: Record<string, unknown>) => void;
    const duplicatePost = vi.fn(
      () =>
        new Promise<Record<string, unknown>>((resolve) => {
          finish = resolve;
        }),
    );
    const { onChanged } = renderRow({ quick: api({ duplicatePost }) });
    fireEvent.click(within(openMenu()).getByRole("menuitem", { name: /^Duplicate/ }));
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    await act(async () => finish({ id: "copy-1", version: 1 }));
    expect(screen.getByRole("button", { name: `${post.title} actions` })).toBeInTheDocument();
    expect(screen.queryByTestId("where")).not.toBeInTheDocument();
    expect(onChanged).toHaveBeenCalledTimes(1);
  });
});
