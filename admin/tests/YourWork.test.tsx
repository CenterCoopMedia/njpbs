import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NewsroomHome } from "../src/components/NewsroomHome";
import { YourWork, type YourWorkProps } from "../src/components/YourWork";
import { DEFAULT_CONTENT_QUERY } from "../src/lib/content-query";
import { selectLibraryRecords } from "../src/lib/content-library";
import type { FileWorkRow, StoryWorkRow, YourWorkResponse } from "../src/lib/functions";

const record = vi.hoisted(() => vi.fn());
vi.mock("../src/lib/boardwalk-usage", async (original) => ({
  ...(await original<typeof import("../src/lib/boardwalk-usage")>()),
  usageActionCollector: () => record,
}));

const now = new Date(2026, 11, 23, 14, 0);
const at = (day: number, hour = 9, minute = 48) => new Date(2026, 11, day, hour, minute).toISOString();
const file = (row: Partial<FileWorkRow>) =>
  ({ id: "clip", title: "Harbor", kind: "video", sourceId: "video-library", state: "uploaded", at: at(23), ...row }) as FileWorkRow;
const story = (row: Partial<StoryWorkRow>): StoryWorkRow => ({
  id: "story", title: "Tides", kind: "post", state: "draft", at: at(23), ...row,
});
const nothing: YourWorkResponse = { files: [], drafts: [], published: [] };

function show(work: Partial<YourWorkResponse> | Error, props: Partial<YourWorkProps> = {}) {
  const loadYourWork = vi.fn(async () => {
    if (work instanceof Error) throw work;
    return { ...nothing, ...work };
  });
  const view = render(
    <MemoryRouter>
      <YourWork start userId="staff-1" canViewPublishActivity={false} loadYourWork={loadYourWork} now={() => now} {...props} />
    </MemoryRouter>,
  );
  return { ...view, loadYourWork };
}
const row = async (title: string) => (await screen.findByRole("link", { name: title })).closest("li")!;
const text = (element: HTMLElement) => element.querySelector(".your-work-state")!.textContent;

beforeEach(() => {
  localStorage.clear();
  record.mockClear();
});

describe("Your work rows", () => {
  it.each<[Partial<FileWorkRow>, string, string | null]>([
    [{ kind: "upload", state: "upload_stopped", fault: true } as Partial<FileWorkRow>, "The upload stopped at 9:48 AM.", "Choose the file again"],
    [{ kind: "upload", state: "upload_stopped", at: at(22), fault: true } as Partial<FileWorkRow>, "The upload stopped yesterday.", "Choose the file again"],
    [{ kind: "upload", state: "upload_unfinished" } as Partial<FileWorkRow>, "Upload not finished, started 9:48 AM.", "Open uploads"],
    [{ state: "uploaded" }, "Uploaded, 9:48 AM", null],
    [{ state: "uploaded", canRequestTranscript: true }, "Uploaded, 9:48 AM.", "Ask for a transcript"],
    [{ state: "transcript_started" }, "Transcript started, 9:48 AM", null],
    [{ state: "transcript_ready", at: at(18) }, "Transcript ready, requested Dec 18", null],
    [{ state: "transcript_failed", fault: true }, "The transcript did not finish.", "Open the video"],
  ])("says what happened to a file: %o", async (change, words, action) => {
    show({ files: [file(change)] });
    const item = await row("Harbor");
    expect(text(item)!.replace(/\s/g, " ")).toBe(`${words}${action ?? ""}`);
    if (action) expect(within(item).getByRole("link", { name: `${action}: Harbor` })).toHaveAttribute("href", expect.stringContaining("/media/videos"));
    // Red stands only for a fault, so an unfinished upload is not an alarm.
    expect(item.dataset.tone === "fault").toBe(change.fault === true);
  });

  it.each<[Partial<StoryWorkRow>, string, string | null]>([
    [{ state: "draft" }, "Draft, edited 9:48 AM", null],
    [{ state: "scheduled", at: at(26, 6, 0) }, "Goes live on Dec 26, 6:00 AM", null],
    [{ state: "scheduled", at: at(20, 6, 0) }, "Was set to go live on Dec 20, 6:00 AM", null],
    [{ state: "published" }, "Published, 9:48 AM", null],
    [{ state: "live", path: "/posts/tides/" }, "Live, published 9:48 AM.", "Open the page"],
    [
      { state: "draft", scheduleFailedAt: at(23, 11, 0), schedulePlannedFor: at(23) },
      "Did not go live, planned for 9:48 AM.",
      "See why",
    ],
    [
      { state: "draft", scheduleFailedAt: at(23), schedulePlannedFor: at(22) },
      "Did not go live, planned for yesterday.",
      "See why",
    ],
    [{ state: "draft", scheduleFailedAt: at(23) }, "Did not go live.", "See why"],
    [{ state: "not_live" }, "Not live yet, sent 9:48 AM", null],
    [{ state: "not_live", update: true }, "Update not live yet, sent 9:48 AM", null],
    [{ state: "not_live", fault: true }, "Not live yet, sent 9:48 AM.", "See why"],
  ])("says where a story is: %o", async (change, words, action) => {
    show({ published: [story(change)] });
    const item = await row("Tides");
    expect(text(item)!.replace(/\s/g, " ")).toBe(`${words}${action ?? ""}`);
    if (change.path) {
      const page = within(item).getByRole("link", { name: "Open the page: Tides" });
      expect(page.getAttribute("href")).toMatch(/^https:\/\/.*\/posts\/tides\/$/);
    }
  });

  it("opens the page editor for a page that did not go live", async () => {
    show({ drafts: [story({ id: "contact", title: "Contact", kind: "page", scheduleFailedAt: at(23) })] });
    expect(await screen.findByRole("link", { name: "See why: Contact" })).toHaveAttribute("href", "/content/pages/contact/edit");
  });

  it("sends the person who may see publish activity there, and everybody else to the story", async () => {
    const work = { published: [story({ state: "not_live", fault: true })] };
    const first = show(work);
    expect(await screen.findByRole("link", { name: "See why: Tides" })).toHaveAttribute("href", "/content/post/story/edit");
    first.unmount();
    show(work, { canViewPublishActivity: true });
    expect((await screen.findByRole("link", { name: "See why: Tides" })).getAttribute("href")).not.toContain("/content/post");
  });
});

describe("the Your work section", () => {
  it("opens the other stories that are not live in the card", async () => {
    const stuck = (id: string) => story({ id, title: `Stuck ${id}`, state: "not_live", fault: true });
    show({ published: [stuck("a"), stuck("b")], moreNotLive: [stuck("c")] });
    const more = await screen.findByRole("button", { name: "1 more not live" });
    expect(more).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("link", { name: "Stuck c" })).toBeNull();
    fireEvent.click(more);
    expect(screen.getByRole("link", { name: "Stuck c" })).toBeVisible();
    expect(more).toHaveAttribute("aria-expanded", "true");
    expect(more).toHaveTextContent("Show fewer");
    fireEvent.click(more);
    expect(screen.queryByRole("link", { name: "Stuck c" })).toBeNull();
  });

  it("notes the height of the closed card only, also when Home reads again while it is open", async () => {
    const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
      return 100 * this.querySelectorAll("li").length;
    });
    const stuck = (id: string) => story({ id, title: `Stuck ${id}`, state: "not_live", fault: true });
    const loadYourWork = vi.fn(async () => ({ ...nothing, published: [stuck("a"), stuck("b")], moreNotLive: [stuck("c")] }));
    const section = (refresh: number) => (
      <MemoryRouter>
        <YourWork start refresh={refresh} userId="staff-1" canViewPublishActivity={false} loadYourWork={loadYourWork} now={() => now} />
      </MemoryRouter>
    );
    const noted = () => JSON.parse(localStorage.getItem("njpbs-admin-your-work-shape:staff-1")!).height;
    const { container, rerender } = render(section(0));
    fireEvent.click(await screen.findByRole("button", { name: "1 more not live" }));
    expect(noted()).toBe(200);
    rerender(section(1));
    await waitFor(() => expect(loadYourWork).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(noted()).toBe(200);
    fireEvent.click(screen.getByRole("button", { name: "Show fewer" }));
    expect(noted()).toBe(200);
    expect(container.querySelector<HTMLElement>(".your-work > div")!.style.minHeight).toBe("");
    height.mockRestore();
  });

  it("closes the card when a later read finds no other story", async () => {
    const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(500);
    const stuck = (id: string) => story({ id, title: `Stuck ${id}`, state: "not_live", fault: true });
    const loadYourWork = vi
      .fn<() => Promise<YourWorkResponse>>()
      .mockResolvedValueOnce({ ...nothing, published: [stuck("a")], moreNotLive: [stuck("b")] })
      .mockResolvedValueOnce({ ...nothing, published: [stuck("a")] })
      .mockResolvedValue({ ...nothing, published: [stuck("a")], moreNotLive: [stuck("b")] });
    const section = (refresh: number) => (
      <MemoryRouter>
        <YourWork start refresh={refresh} userId="staff-1" canViewPublishActivity={false} loadYourWork={loadYourWork} now={() => now} />
      </MemoryRouter>
    );
    const { container, rerender } = render(section(0));
    fireEvent.click(await screen.findByRole("button", { name: "1 more not live" }));
    rerender(section(1));
    await waitFor(() => expect(screen.queryByRole("button")).toBeNull());
    expect(container.querySelector<HTMLElement>(".your-work > div")!.style.minHeight).toBe("");
    rerender(section(2));
    expect(await screen.findByRole("button", { name: "1 more not live" })).toHaveAttribute("aria-expanded", "false");
    height.mockRestore();
  });

  it("offers nothing more when every story that is not live has a row", async () => {
    show({ published: [story({ state: "not_live", fault: true })] });
    await row("Tides");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows one line and no cards to a person with nothing", async () => {
    const { container } = show({});
    expect(await screen.findByText("Your uploads, drafts and published stories will show here.")).toBeVisible();
    expect(container.querySelectorAll(".your-work-group")).toHaveLength(0);
    expect(record).not.toHaveBeenCalled();
  });

  it("leaves out a group without rows", async () => {
    show({ drafts: [story({})] });
    expect(await screen.findByRole("group", { name: "Drafts and scheduled" })).toBeVisible();
    expect(screen.queryByRole("group", { name: "Uploads and transcripts" })).toBeNull();
  });

  it("keeps the stories when the files could not be read", async () => {
    const { loadYourWork } = show({ files: null, drafts: [story({})] });
    const files = await screen.findByRole("group", { name: "Uploads and transcripts" });
    expect(files).toHaveTextContent("This list could not be loaded.");
    await row("Tides");
    fireEvent.click(within(files).getByRole("button", { name: "Try again" }));
    expect(screen.getByRole("heading", { name: "Your work" })).toHaveFocus();
    await waitFor(() => expect(loadYourWork).toHaveBeenCalledTimes(2));
  });

  it("offers a retry when nothing could be read", async () => {
    show(new Error("offline"));
    expect(await screen.findByRole("button", { name: "Try loading your work again" })).toBeVisible();
    expect(screen.getByText("Your work could not be loaded")).toBeVisible();
  });

  it("draws the groups from last time while it waits, for that person only", async () => {
    const first = show({ drafts: [story({})] });
    await row("Tides");
    first.unmount();
    const waiting = () => {
      const view = show({}, { start: false });
      const names = [...view.container.querySelectorAll("h4")].map((heading) => heading.textContent);
      view.unmount();
      return names;
    };
    expect(waiting()).toEqual(["Drafts and scheduled"]);
    const other = show({}, { start: false, userId: "staff-2" });
    expect(other.container.querySelectorAll("h4")).toHaveLength(3);
  });

  it("counts a view once, each followed link, and one return on a later day", async () => {
    let today = now;
    show({ drafts: [story({})] }, { now: () => today });
    const link = await screen.findByRole("link", { name: "Tides" });
    expect(record.mock.calls).toEqual([["home.work.view"]]);
    record.mockClear();
    fireEvent.click(link);
    fireEvent.click(link);
    expect(record.mock.calls).toEqual([["home.work.open"], ["home.work.open"]]);
    record.mockClear();
    today = new Date(2026, 11, 24, 9, 0);
    fireEvent.click(link);
    fireEvent.click(link);
    // Only names are sent. No title and no record id leave the page.
    expect(record.mock.calls).toEqual([["home.work.open"], ["home.work.return"], ["home.work.open"]]);
  });
});

describe("Your work on Home", () => {
  const selection = selectLibraryRecords([], DEFAULT_CONTENT_QUERY, "staff-1");
  const home = (props: Partial<Parameters<typeof NewsroomHome>[0]>) =>
    render(
      <MemoryRouter>
        <NewsroomHome
          canBrowsePages canBrowseRecords canCreate={false} canViewPublishActivity={false} currentUserId="staff-1"
          loadRecords={async () => selection}
          loadAdminStatus={() => new Promise(() => {})}
          {...props}
        />
      </MemoryRouter>,
    );

  it("leaves Home as it was where the section is off", async () => {
    home({});
    expect(await screen.findByRole("heading", { name: "Your work" })).toBeVisible();
    expect(screen.queryByText("Uploads and transcripts")).toBeNull();
    expect(screen.queryByRole("heading", { name: "The whole newsroom" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "My links" })).toBeNull();
  });

  it("starts only after the rest of Home has loaded, and never delays it", async () => {
    let finishRecords!: () => void;
    const loadYourWork = vi.fn(() => new Promise<YourWorkResponse>(() => {}));
    home({
      loadYourWork,
      loadRecords: () => new Promise((resolve) => { finishRecords = () => resolve(selection); }),
    });
    await act(async () => {});
    expect(loadYourWork).not.toHaveBeenCalled();
    await act(async () => finishRecords());
    expect(loadYourWork).toHaveBeenCalledOnce();
    // Your work still waits, and the rest of Home is on screen.
    expect(screen.getByTestId("draft-count")).toHaveTextContent("0");
  });

  it("still loads when the rest of Home failed, and hides nothing when it fails itself", async () => {
    home({
      loadRecords: async () => { throw new Error("no records"); },
      loadYourWork: async () => { throw new Error("no work"); },
    });
    expect(await screen.findByText("Your work could not be loaded")).toBeVisible();
    expect(screen.getByText("Newsroom work could not be loaded")).toBeVisible();
    expect(screen.getByRole("heading", { name: "Recent work" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "The whole newsroom" })).toBeVisible();
  });

  it("shows files to a person who cannot open stories", async () => {
    home({ canBrowseRecords: false, loadYourWork: async () => ({ ...nothing, files: [file({})] }) });
    await row("Harbor");
    expect(screen.queryByRole("heading", { name: "The whole newsroom" })).toBeNull();
  });
});
