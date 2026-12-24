import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MediaFeedbackSections } from "../src/components/media/MediaFeedbackSections";
import { LinkedCommentContext } from "../src/lib/linked-comment";
import type { MediaComment } from "../src/lib/media-feedback";
import { linkedMediaComment } from "../src/lib/media-permalink";
import { useMediaFeedback } from "../src/lib/use-media-feedback";
import { AssignedCommentsLibrary } from "../src/routes/AssignedCommentsLibrary";

const ref = { backend: "r2" as const, id: "image-1" };
const getIdToken = async () => "staff-token";
const VERSION = "a".repeat(64);
const id = (n: number) => n.toString(16).padStart(64, "0");
const JODY = { uid: "jody-e", name: "Jody Example" };
const WALTER = { uid: "walter-c", name: "Walter Casey" };
const comment = (n: number, fields: Partial<MediaComment> = {}): MediaComment => ({
  id: id(n), authorUid: "jody-e", authorName: "Jody Example", text: `Comment ${n}`, version: 1,
  createdAt: `2026-10-05T14:0${n}:00.000Z`, updatedAt: `2026-10-05T14:0${n}:00.000Z`,
  canEdit: false, canResolve: true, parentId: null, resolvedAt: null, assignee: null, file: null, ...fields,
});

type Body = Record<string, unknown>;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
function install(comments: MediaComment[], mutate: (body: Body) => Response = () => json({}, 500), pages?: MediaComment[][]) {
  const mutations: Body[] = [];
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (input, init) => {
    const name = new URL(String(input)).pathname.split("/").at(-1);
    const body = JSON.parse(String(init?.body ?? "{}")) as Body;
    if (name === "cmsGetMediaReview") return json({ success: true, review: null });
    if (name === "cmsMutateMediaComment") {
      mutations.push(body);
      return mutate(body);
    }
    if (body.staff) return json({ success: true, staff: [JODY, WALTER] });
    const page = Number(body.cursor ?? 0);
    return json({
      success: true, comments: pages ? pages[page] : comments,
      nextCursor: pages && page + 1 < pages.length ? String(page + 1) : null,
    });
  }));
  return mutations;
}
function Harness({ linked = null }: { linked?: string | null }) {
  const feedback = useMediaFeedback(ref, getIdToken, VERSION, VERSION);
  return (
    <LinkedCommentContext.Provider value={linked}>
      <MediaFeedbackSections feedback={feedback} onCommentDirtyChange={() => undefined} reviewSaveMode="separate" />
    </LinkedCommentContext.Provider>
  );
}
const row = (n: number) => document.getElementById(`media-comment-${id(n)}`)!;

beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("comment file and assignment", () => {
  it("names the file of each thread, and of a reply about another file", async () => {
    install([
      comment(1, { file: { name: "council-old.jpg", current: false, key: "file-101" } }),
      comment(2, { parentId: id(1), file: { name: "council.jpg", current: true, key: "file-102" } }),
      comment(3, { parentId: id(1), file: { name: "council-old.jpg", current: false, key: "file-101" } }),
      comment(4),
      comment(5, { parentId: id(1), file: { name: "council-second.jpg", current: false, key: "file-103" } }),
      comment(6, { parentId: id(1), file: { name: "council-old.jpg", current: false, key: "file-104" } }),
    ]);
    render(<Harness />);
    await screen.findByText("Comment 1");
    expect(row(1)).toHaveTextContent("Earlier file: council-old.jpg");
    expect(row(2)).toHaveTextContent("Current file: council.jpg");
    expect(row(3)).not.toHaveTextContent(/earlier file/i);
    // Two replacements: this reply is about a different earlier file.
    expect(row(5)).toHaveTextContent("Earlier file: council-second.jpg");
    // Two earlier files with one name.
    expect(row(6)).toHaveTextContent("Another earlier file: council-old.jpg");
    expect(row(4)).toHaveTextContent("File version not recorded");
  });

  it("sends the open file with a new comment", async () => {
    const mutations = install([], () => json({ success: true, comment: comment(1) }));
    render(<Harness />);
    fireEvent.change(await screen.findByLabelText("New comment"), { target: { value: "Crop it" } });
    fireEvent.click(screen.getByRole("button", { name: "Add comment" }));
    await screen.findByText("Comment 1");
    expect(mutations).toMatchObject([{ action: "create", originalVersion: VERSION }]);
  });

  it("assigns a thread, reuses the request on a retry, and returns focus", async () => {
    let fail = true;
    const mutations = install([comment(1)], () => {
      if (fail) {
        fail = false;
        return json({ error: "This person cannot open this file. Choose someone else" }, 400);
      }
      return json({ success: true, comment: comment(1, { version: 2, assignee: WALTER, assignedBy: JODY }) });
    });
    render(<Harness />);
    fireEvent.click(await screen.findByRole("button", { name: /^More actions for the comment by/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Assign" }));
    const select = screen.getByLabelText("Assign to");
    expect(select).toHaveFocus();
    await screen.findByRole("option", { name: "Walter Casey" });
    const save = screen.getByRole("button", { name: "Save assignee" });
    expect(save).toBeDisabled();
    fireEvent.change(select, { target: { value: WALTER.uid } });
    fireEvent.click(save);
    expect(await screen.findByText("Thread was not assigned")).toBeVisible();
    expect(select).toHaveValue(WALTER.uid);
    fireEvent.click(screen.getByRole("button", { name: "Save assignee" }));
    await waitFor(() => expect(row(1)).toHaveTextContent("Assigned to Walter Casey by Jody Example"));
    expect(mutations[0]).toMatchObject({ action: "assign", assignee: WALTER.uid, baseVersion: 1 });
    expect(mutations[1].requestId).toBe(mutations[0].requestId);
    expect(screen.getByText("Thread assigned to Walter Casey.")).toBeVisible();
    await waitFor(() => expect(screen.getByRole("button", { name: /^More actions for the comment by/ })).toHaveFocus());
  });

  it("moves focus to the thread when an assignee hands on a thread they did not write", async () => {
    // Their own reply keeps its menu, and does not take the focus.
    install([comment(1, { assignee: JODY, assignedBy: WALTER }), comment(2, { parentId: id(1), canEdit: true })], () => json({
      success: true, comment: comment(1, { version: 2, assignee: WALTER, assignedBy: JODY, canResolve: false }),
    }));
    render(<Harness />);
    fireEvent.click((await screen.findAllByRole("button", { name: /^More actions for the/ }))[0]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Change assignee" }));
    await screen.findByRole("option", { name: "Walter Casey" });
    fireEvent.change(screen.getByLabelText("Assign to"), { target: { value: WALTER.uid } });
    fireEvent.click(screen.getByRole("button", { name: "Save assignee" }));
    await waitFor(() => expect(row(1)).toHaveFocus());
    expect(screen.getAllByRole("button", { name: /^More actions for the/ })).toHaveLength(1);
  });

  it("asks for the staff list once and offers a retry when it fails", async () => {
    install([comment(1)]);
    const answer = vi.mocked(fetch).getMockImplementation()!;
    let staffReads = 0;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (!String(init?.body).includes('"staff":true')) return answer(input, init);
      staffReads += 1;
      return staffReads === 1 ? json({ error: "The staff list is not available" }, 400) : answer(input, init);
    });
    render(<Harness />);
    fireEvent.click(await screen.findByRole("button", { name: /^More actions for the comment by/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Assign" }));
    const retry = await screen.findByRole("button", { name: "Load the staff list again" });
    expect(screen.getByText("The staff list is not available")).toBeVisible();
    await new Promise((done) => setTimeout(done, 50));
    expect(staffReads).toBe(1);
    fireEvent.click(retry);
    await screen.findByRole("option", { name: "Walter Casey" });
    expect(staffReads).toBe(2);
  });

  it("offers no assignment to a reader who may not change the thread", async () => {
    install([comment(1, { canResolve: false }), comment(2, { resolvedAt: "2026-10-05T15:00:00.000Z" })]);
    render(<Harness />);
    await screen.findByText("Comment 1");
    fireEvent.change(screen.getByLabelText("Show"), { target: { value: "all" } });
    await screen.findByText("Comment 2");
    expect(screen.queryByRole("button", { name: /^More actions for the comment by/ })).toBeNull();
  });

  it("finds a linked comment on a later page and behind the filter, and focuses it", async () => {
    install([], undefined, [[comment(1)], [comment(2, { resolvedAt: "2026-10-05T15:00:00.000Z" })]]);
    render(<Harness linked={id(2)} />);
    await waitFor(() => expect(row(2)).toHaveFocus());
    expect(screen.getByLabelText("Show")).toHaveValue("all");
  });

  it("finds a linked reply behind the filter, and focuses it", async () => {
    install([], undefined, [
      [comment(1, { resolvedAt: "2026-10-05T15:00:00.000Z" })], [comment(2, { parentId: id(1) })],
    ]);
    render(<Harness linked={id(2)} />);
    await waitFor(() => expect(row(2)).toHaveFocus());
    expect(row(1)).toContainElement(row(2));
    expect(screen.queryByText("The comment in this link is no longer here.")).toBeNull();
  });

  it("says when a linked comment is gone, and ignores a malformed link", async () => {
    install([comment(1)]);
    render(<Harness linked={id(9)} />);
    expect(await screen.findByText("The comment in this link is no longer here.")).toBeVisible();
    expect(linkedMediaComment(new URLSearchParams("comment=nope"))).toBeNull();
  });
});

describe("assigned comments list", () => {
  const assigned = (n: number, itemKind: "audio" | "image" | "video") => ({
    ref: itemKind === "video" ? { backend: "s3" as const, sourceId: "video-library", id: `item-${n}` }
      : { backend: "r2" as const, id: `item-${n}` },
    itemName: `Item ${n}`, itemKind, itemThumbnail: null,
    comment: comment(n, { assignee: WALTER, assignedBy: n === 1 ? WALTER : JODY, file: { name: "old.jpg", current: false, key: "file-101" } }),
  });
  const show = (loadAssigned: never) => render(
    <MemoryRouter><AssignedCommentsLibrary getIdToken={getIdToken} loadAssigned={loadAssigned}
      loadAlerts={async () => ({ success: true, alerts: [], more: false })} /></MemoryRouter>,
  );

  it("links each row to its comment and loads more", async () => {
    const load = vi.fn()
      .mockResolvedValueOnce({ success: true, assigned: [assigned(1, "video"), assigned(2, "image")], nextCursor: "next" })
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ success: true, assigned: [assigned(3, "audio")], nextCursor: null });
    show(load as never);
    const first = (await screen.findByText("Comment 1")).closest("li")!;
    expect(first).toHaveTextContent("Video · Earlier file: old.jpg");
    expect(first).toHaveTextContent("Assigned by Walter Casey");
    // The author assigned the second one, so the row names them once.
    expect(screen.getByText("Comment 2").closest("li")).not.toHaveTextContent("Assigned by");
    expect(within(first).getByRole("link")).toHaveAttribute("href",
      `/media/videos/video-library?asset=item-1&comment=${id(1)}`);
    fireEvent.click(screen.getByRole("button", { name: "Load more comments" }));
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await screen.findByText("Comment 3");
    expect(load.mock.calls.map((call) => call[1])).toEqual([undefined, "next", "next"]);
    expect(screen.getAllByRole("link").map((link) => link.getAttribute("href")!.split("?")[0])).toEqual([
      "/media/videos/video-library", "/media/images", "/media/voiceovers",
    ]);
  });

  it("retries the page that failed, also after a page with no rows", async () => {
    const load = vi.fn()
      .mockResolvedValueOnce({ success: true, assigned: [], nextCursor: "next" })
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ success: true, assigned: [assigned(3, "audio")], nextCursor: null });
    show(load as never);
    fireEvent.click(await screen.findByRole("button", { name: "Load more comments" }));
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await screen.findByText("Comment 3");
    expect(load.mock.calls.map((call) => call[1])).toEqual([undefined, "next", "next"]);
  });

  it("shows the transcript passage of a comment and says when the transcript changed", async () => {
    const time = { startMs: 1000, endMs: null, startFrame: null, endFrame: null, rateNum: null, rateDen: null, currentVersion: true };
    const withPassage = (n: number, current: boolean) => {
      const row = assigned(n, "video");
      return { ...row, comment: { ...row.comment, time, passage: { transcriptId: VERSION, index: 4, quote: `Words ${n}.`, current } } };
    };
    show(vi.fn().mockResolvedValue({
      success: true, assigned: [withPassage(1, false), withPassage(2, true)], nextCursor: null,
    }) as never);
    const item = async (n: number) => (await screen.findByText(`Words ${n}.`)).closest("li")!;
    expect(await item(1)).toHaveTextContent("The transcript changed after this comment.");
    expect(await item(2)).not.toHaveTextContent("The transcript changed");
  });

  it("explains an empty list", async () => {
    show(vi.fn().mockResolvedValue({ success: true, assigned: [], nextCursor: null }) as never);
    expect(await screen.findByText("No comments are assigned to you")).toBeVisible();
  });
});
