import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
// @ts-expect-error -- CommonJS server helper has no declaration file
import serverLink from "../../functions/lib/media-alert-link.js";
import type { AssignedMediaComment, MediaAlert } from "../src/lib/media-feedback";
import { mediaAlertLink } from "../src/routes/MediaAlerts";
import { AssignedCommentsLibrary } from "../src/routes/AssignedCommentsLibrary";

const id = (n: number) => n.toString(16).padStart(64, "0");
const alert = (n: number, fields: object = {}): MediaAlert => ({
  id: id(n), kind: "mention", ref: { backend: "r2", id: `item-${n}` }, itemName: `Item ${n}`, itemKind: "image",
  itemThumbnail: null,
  commentId: id(n + 100), text: `Words ${n}`, by: { uid: "jody-e", name: "Jody Example" },
  createdAt: "2026-10-05T14:00:00.000Z", ...fields,
} as MediaAlert);

function show(alerts: MediaAlert[], more = false, assigned: AssignedMediaComment[] = []) {
  const loadAlerts = vi.fn().mockResolvedValue({ success: true, alerts, more });
  const clearAlerts = vi.fn().mockResolvedValue({ success: true });
  render(
    <MemoryRouter>
      <AssignedCommentsLibrary
        getIdToken={async () => "staff-token"}
        loadAssigned={vi.fn().mockResolvedValue({ success: true, assigned, nextCursor: null })}
        loadAlerts={loadAlerts}
        clearAlerts={clearAlerts}
      />
    </MemoryRouter>,
  );
  return { loadAlerts, clearAlerts };
}

describe("media alerts", () => {
  it("says what happened, opens the comment and clears the alert it opens", async () => {
    const { clearAlerts } = show([
      alert(1, { kind: "assignment" }), alert(2, { kind: "reply" }), alert(3, { kind: "resolved" }), alert(4, { kind: "reopened" }),
    ]);
    const link = await screen.findByRole("link", { name: "Jody Example assigned you this" });
    expect(link).toHaveAttribute("href", `/media/images?asset=item-1&comment=${id(101)}`);
    expect(screen.getByRole("link", { name: "Jody Example replied" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Jody Example resolved your thread" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Jody Example reopened your thread" })).toBeVisible();
    fireEvent.click(link);
    await waitFor(() => expect(clearAlerts).toHaveBeenCalledWith("staff-token", [id(1)]));
  });

  it("clears one alert, then the rest, and keeps focus on the page", async () => {
    const { clearAlerts } = show([alert(1), alert(2), alert(3)]);
    fireEvent.click(await screen.findByRole("button", { name: "Clear: Jody Example mentioned you, Item 1" }));
    await waitFor(() => expect(screen.queryByText("Words 1")).toBeNull());
    expect(screen.getByRole("heading", { name: "New for you" })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "New for you" })).toBeNull());
    expect(clearAlerts).toHaveBeenLastCalledWith("staff-token", [id(2), id(3)]);
    expect(screen.getByRole("region", { name: "Assigned to you" })).toHaveFocus();
  });

  it("keeps an alert that could not be cleared", async () => {
    const { clearAlerts } = show([alert(1)]);
    clearAlerts.mockRejectedValueOnce(new Error("offline"));
    fireEvent.click(await screen.findByRole("button", { name: "Clear all" }));
    expect(await screen.findByText("The alerts could not be cleared. Try again.")).toBeVisible();
    expect(screen.getByText("Words 1")).toBeVisible();
  });

  it("reads older alerts after the newest are cleared", async () => {
    const { loadAlerts } = show([alert(1)], true);
    await screen.findByText("Older alerts appear here after you clear these.");
    loadAlerts.mockResolvedValueOnce({ success: true, alerts: [alert(2)], more: false });
    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
    expect(await screen.findByText("Words 2")).toBeVisible();
    expect(loadAlerts).toHaveBeenCalledTimes(2);
  });

  it("offers another try after a failed load", async () => {
    const loadAlerts = vi.fn().mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ success: true, alerts: [alert(1)], more: false });
    render(
      <MemoryRouter>
        <AssignedCommentsLibrary getIdToken={async () => "staff-token"} loadAlerts={loadAlerts}
          loadAssigned={vi.fn().mockResolvedValue({ success: true, assigned: [], nextCursor: null })} />
      </MemoryRouter>,
    );
    const again = await screen.findByRole("button", { name: "Load alerts again" });
    expect(await screen.findByText("No comments are assigned to you")).toBeVisible();
    await act(async () => fireEvent.click(again));
    expect(within(await screen.findByRole("region", { name: "New for you" })).getByText("Words 1")).toBeVisible();
  });

  it("shows the alerts when the assigned comments fail, with another try for that list", async () => {
    const loadAssigned = vi.fn().mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ success: true, assigned: [], nextCursor: null });
    render(
      <MemoryRouter>
        <AssignedCommentsLibrary getIdToken={async () => "staff-token"} loadAssigned={loadAssigned}
          loadAlerts={vi.fn().mockResolvedValue({ success: true, alerts: [alert(1)], more: false })} />
      </MemoryRouter>,
    );
    expect(await screen.findByText("Words 1")).toBeVisible();
    const assigned = screen.getByRole("region", { name: "Assigned to you" });
    expect(assigned).toHaveTextContent("Assigned comments could not be loaded");
    fireEvent.click(within(assigned).getByRole("button", { name: "Try again" }));
    expect(await within(assigned).findByText("No comments are assigned to you")).toBeVisible();
    expect(screen.getByText("Words 1")).toBeVisible();
  });

  it("names a shared collection and opens it", async () => {
    show([{ id: id(1), kind: "collection_shared", collectionId: "pinelands", itemName: "Pinelands fire",
      by: { uid: "sam-o", name: "Sam Ortiz" }, createdAt: "2026-10-05T14:00:00.000Z" }]);
    const link = await screen.findByRole("link", { name: "Sam Ortiz shared a collection" });
    expect(link).toHaveAttribute("href", "/media/collections/pinelands");
    expect(link.closest("li")).toHaveTextContent("Pinelands fire");
  });

  it.each([
    [{ outcome: "in_use", scope: "file" }, "The new file is in use", null],
    [{ outcome: "in_use", scope: "viewing_copy" }, "The new viewing copy is in use", null],
    [{ outcome: "review", scope: "file" }, "The new file is ready to watch", /^Readers still get the current video\./],
    [{ outcome: "in_use", scope: "file", restores: true }, "The previous file is in use again", null],
    [{ outcome: "failed", scope: "file", errorCode: "processing_failed" }, "The new file did not go into use",
      "The replacement could not be processed. The previous file is still live. Choose Replace file to try again."],
    [{ outcome: "failed", scope: "viewing_copy", errorCode: "original_archived" }, "The new viewing copy did not go into use",
      "A new viewing copy needs the original file, which is archived. Restore the original, then try again. The current viewing copy stays in use."],
    [{ outcome: "failed", scope: "viewing_copy", restores: true, errorCode: "replacement_video_changed" },
      "The previous viewing copy was not restored", /stopped because the video changed/],
  ])("says how a video's new version ended: %j", async (fields, title, reason) => {
    const { clearAlerts } = show([alert(1, { kind: "video_version", ref: { backend: "s3", sourceId: "video-library", id: "clip-1" },
      itemKind: "video", itemName: "Shore b-roll", restores: false, errorCode: null, text: undefined, commentId: undefined, ...fields })]);
    const link = await screen.findByRole("link", { name: title });
    expect(link).toHaveAttribute("href", "/media/videos/video-library?asset=clip-1");
    const row = link.closest("li")!;
    expect(row).toHaveTextContent("Shore b-roll");
    // The clamp of a comment would hide the next step.
    expect(row.querySelector(".media-comment-text")).toBeNull();
    if (reason) expect(within(row).getByText(reason)).toBeVisible();
    else expect(row.querySelectorAll("p")).toHaveLength(1);
    fireEvent.click(link);
    await waitFor(() => expect(clearAlerts).toHaveBeenCalledWith("staff-token", [id(1)]));
  });

  it("shows a new comment that is also assigned once, as a row marked New", async () => {
    const assigned: AssignedMediaComment = {
      ref: { backend: "r2", id: "item-1" }, itemName: "Item 1", itemKind: "image", itemThumbnail: "https://example.org/small.jpg",
      comment: { id: id(101), authorUid: "jody-e", authorName: "Jody Example", text: "Words 1", version: 1,
        createdAt: "2026-10-05T14:00:00.000Z", updatedAt: "2026-10-05T14:00:00.000Z", canEdit: false, canResolve: true,
        parentId: null, resolvedAt: null, assignee: null, file: null },
    };
    const { clearAlerts } = show([alert(1, { kind: "reopened" }), alert(2), alert(3, { kind: "assignment", commentId: id(101) })], false, [assigned]);
    const list = await screen.findByRole("region", { name: "Assigned to you" });
    const row = within(list).getByRole("listitem");
    expect(within(row).getByText("New").querySelector("svg")).toBeNull();
    expect(row).toHaveTextContent("Jody Example reopened your thread");
    expect(row.querySelector("img")).toHaveAttribute("src", "https://example.org/small.jpg");
    expect(screen.getAllByText("Words 1")).toHaveLength(1);
    expect(within(screen.getByRole("region", { name: "New for you" })).getAllByRole("listitem")).toHaveLength(1);
    const button = within(row).getByRole("button", { name: "Clear the New mark: Jody Example reopened your thread. Jody Example assigned you this, Item 1" });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(within(row).queryByRole("button")).toBeNull());
    expect(clearAlerts).toHaveBeenCalledTimes(1);
    expect(clearAlerts).toHaveBeenCalledWith("staff-token", [id(1), id(3)]);
    expect(row).not.toHaveTextContent("New");
    expect(within(row).getByRole("link")).toHaveFocus();
  });

  it("says that older alerts wait when every new one is a mark in the assigned list", async () => {
    const assigned = { ref: { backend: "r2", id: "item-1" }, itemName: "Item 1", itemKind: "image", itemThumbnail: null,
      comment: { id: id(101), authorUid: "jody-e", authorName: "Jody Example", text: "Words 1", version: 1,
        createdAt: "2026-10-05T14:00:00.000Z", updatedAt: "2026-10-05T14:00:00.000Z", canEdit: false, canResolve: true,
        parentId: null, resolvedAt: null, assignee: null, file: null } } as AssignedMediaComment;
    const { clearAlerts, loadAlerts } = show([alert(1)], true, [assigned]);
    const section = await screen.findByRole("region", { name: "New for you" });
    expect(section).toHaveTextContent("Older alerts appear here after you clear these.");
    expect(within(section).queryByRole("list")).toBeNull();
    loadAlerts.mockResolvedValueOnce({ success: true, alerts: [alert(2)], more: false });
    fireEvent.click(within(section).getByRole("button", { name: "Clear all" }));
    expect(await screen.findByText("Words 2")).toBeVisible();
    expect(clearAlerts).toHaveBeenCalledWith("staff-token", [id(1)]);
  });

  it("clears every New mark from the assigned heading when no other alert is left", async () => {
    const assigned = [1, 2].map((n) => ({ ref: { backend: "r2", id: `item-${n}` }, itemName: `Item ${n}`, itemKind: "image", itemThumbnail: null,
      comment: { id: id(n + 100), authorUid: "jody-e", authorName: "Jody Example", text: `Words ${n}`, version: 1,
        createdAt: "2026-10-05T14:00:00.000Z", updatedAt: "2026-10-05T14:00:00.000Z", canEdit: false, canResolve: true,
        parentId: null, resolvedAt: null, assignee: null, file: null } }) as AssignedMediaComment);
    const { clearAlerts } = show([alert(1), alert(2)], false, assigned);
    const section = await screen.findByRole("region", { name: "Assigned to you" });
    expect(screen.queryByRole("region", { name: "New for you" })).toBeNull();
    fireEvent.click(within(section).getByRole("button", { name: "Clear all" }));
    await waitFor(() => expect(within(section).queryByText("New")).toBeNull());
    expect(clearAlerts).toHaveBeenCalledWith("staff-token", [id(1), id(2)]);
    expect(within(section).queryByRole("button")).toBeNull();
    expect(within(section).getAllByRole("listitem")).toHaveLength(2);
    expect(section).toHaveFocus();
  });

  it("gives email the same address as the admin link", () => {
    const alerts = [
      alert(1, { ref: { backend: "s3", sourceId: "video-library", id: "video-1" }, itemKind: "video" }),
      alert(2, { itemKind: "audio" }),
      alert(3),
      alert(4, { itemKind: "document" }),
      { id: id(5), kind: "collection_shared", collectionId: "pinelands" } as MediaAlert,
    ];
    for (const row of alerts) expect(serverLink.mediaAlertPath(row)).toBe(mediaAlertLink(row));
  });
});
