import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthorProfileRoute } from "../src/routes/AuthorProfileRoute";
import { AuthorProfilesRoute } from "../src/routes/AuthorProfilesRoute";
import { HttpError, type SelfAuthorProfile } from "../src/lib/functions";
import type { RoleGrant } from "../../packages/content-core/src/rbac";

const mocks = vi.hoisted(() => {
  vi.stubEnv("VITE_AUTHOR_PAGES_LIVE", "true");
  return { getIdToken: vi.fn(), get: vi.fn(), update: vi.fn(), visibility: vi.fn(), posts: vi.fn(), listProfiles: vi.fn(), categories: vi.fn(), grants: [] as RoleGrant[] };
});
vi.mock("../src/context/AuthContext", () => ({ useAuth: () => ({
  getIdToken: mocks.getIdToken,
  state: { status: "signed-in", principal: { id: "staff-writer", grants: mocks.grants },
    user: { uid: "staff-writer", displayName: "Staff writer", email: "writer@example.test" } },
}) }));
vi.mock("../src/routes/ShellContext", () => ({ useShell: () => ({
  principal: { id: "admin", grants: [{ role: "admin" }] }, user: { uid: "admin" }, userDoc: { role: "admin" },
}) }));
vi.mock("../src/lib/functions", async (original) => ({
  ...(await original<typeof import("../src/lib/functions")>()),
  cmsGetAuthorProfile: mocks.get,
  cmsUpdateAuthorProfile: mocks.update,
  cmsSetAuthorProfileVisibility: mocks.visibility,
  cmsListAuthorPagePosts: mocks.posts,
  cmsListAuthorProfiles: mocks.listProfiles,
  cmsListMediaCategories: mocks.categories,
}));

const profile: SelfAuthorProfile = {
  authorId: "au_release", displayName: "Staff writer", jobTitle: "Reporter", bio: "Local news.",
  photo: null, links: {}, pinnedPostId: null, hiddenPostIds: [], visibility: "private", slug: null,
  previousSlugs: [], publishedAt: null, withdrawnAt: null, withdrawnReason: null, version: 4,
  updatedAt: "2026-10-17T12:00:00.000Z", staffStatus: "active", publicPath: null,
};
const published: SelfAuthorProfile = {
  ...profile, visibility: "published", version: 5, slug: "staff-writer",
  publicPath: "/authors/staff-writer/", publishedAt: "2026-10-17T12:01:00.000Z",
};

async function open(value = profile) {
  mocks.get.mockResolvedValue({ apiVersion: 1, success: true, profile: value });
  render(<MemoryRouter><AuthorProfileRoute /></MemoryRouter>);
  await screen.findByRole("heading", { name: "Your public profile" });
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.grants = [{ role: "editor" }];
  mocks.getIdToken.mockResolvedValue("id-token");
  mocks.posts.mockResolvedValue({ apiVersion: 1, success: true, posts: [], nextCursor: null });
  mocks.categories.mockResolvedValue({ categories: [] });
});
afterAll(() => vi.unstubAllEnvs());

describe("enabled author release", () => {
  it("keeps contributor save available while refusing self publication", async () => {
    mocks.grants = [{ role: "contributor" }];
    mocks.update.mockResolvedValueOnce({ apiVersion: 1, success: true, profile: { ...profile, jobTitle: "Writer", version: 5 } });
    await open();
    expect(screen.getByRole("heading", { name: "Your author page is off" })).toBeVisible();
    expect(screen.getByText("Ask an admin to turn it on in Staff profiles.")).toBeVisible();
    expect(screen.queryByRole("button", { name: /my page/ })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Job title"), { target: { value: "Writer" } });
    fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalled());
    expect(mocks.visibility).not.toHaveBeenCalled();
  });

  it("asks about an old NJ Spotlight author before an own profile takes the address", async () => {
    await open();
    mocks.visibility.mockRejectedValueOnce(new HttpError(409, "One old story.", { code: "archive_author" }));
    fireEvent.click(screen.getByRole("button", { name: "Turn on my page" }));
    mocks.visibility.mockResolvedValueOnce({ apiVersion: 1, success: true, profile: published });
    fireEvent.click(await screen.findByRole("button", { name: "No, another person" }));
    expect(await screen.findByText("Your author page is now on.")).toBeInTheDocument();
    expect(mocks.visibility).toHaveBeenLastCalledWith("id-token", { visibility: "published", expectedVersion: 4, archiveAuthor: "other" });
  });

  it("answers the question that comes after a retry against the stored version", async () => {
    await open();
    mocks.visibility.mockRejectedValueOnce(new HttpError(409, "Profile was changed by someone else"));
    fireEvent.click(screen.getByRole("button", { name: "Turn on my page" }));
    const retry = await screen.findByRole("button", { name: "Try to turn it on again" });
    mocks.get.mockResolvedValue({ apiVersion: 1, success: true, profile: { ...profile, version: 11 } });
    mocks.visibility.mockRejectedValueOnce(new HttpError(409, "One old story.", { code: "archive_author" }));
    fireEvent.click(retry);
    mocks.visibility.mockResolvedValueOnce({ apiVersion: 1, success: true, profile: published });
    const same = await screen.findByRole("button", { name: "Yes, the same person" });
    same.focus();
    fireEvent.click(same);
    await screen.findByText("Your author page is now on.");
    expect(screen.getByRole("heading", { name: "Your author page is on" })).toHaveFocus();
    expect(mocks.visibility).toHaveBeenLastCalledWith("id-token", { visibility: "published", expectedVersion: 11, archiveAuthor: "same" });
  });

  it("drops the question about an old author when the name changes", async () => {
    mocks.update.mockResolvedValueOnce({ apiVersion: 1, success: true, profile: { ...profile, displayName: "Lee Park", version: 5 } });
    await open();
    mocks.visibility.mockRejectedValueOnce(new HttpError(409, "One old story.", { code: "archive_author" }));
    fireEvent.click(screen.getByRole("button", { name: "Turn on my page" }));
    await screen.findByRole("button", { name: "No, another person" });
    fireEvent.change(screen.getByLabelText(/^Public name/), { target: { value: "Lee Park" } });
    fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "No, another person" })).toBeNull());
  });

  it("allows a contributor to unpublish an existing profile", async () => {
    mocks.grants = [{ role: "contributor" }];
    mocks.visibility.mockResolvedValueOnce({ apiVersion: 1, success: true, profile });
    await open(published);
    expect(screen.getByText("You can turn it off. Only an admin can turn it on again.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Turn off my page" })).toBeEnabled();
    const turnOff = screen.getByRole("button", { name: "Turn off my page" });
    turnOff.focus();
    fireEvent.click(turnOff);
    await waitFor(() => expect(mocks.visibility).toHaveBeenCalledWith("id-token", { visibility: "private", expectedVersion: 5 }));
    // The button is gone, so the keyboard goes to the new state.
    expect(await screen.findByRole("region", { name: "How your author page will look" })).toBeVisible();
    const off = await screen.findByRole("heading", { name: "Your author page is off" });
    expect(screen.queryByRole("button", { name: /my page/ })).not.toBeInTheDocument();
    await waitFor(() => expect(off).toHaveFocus());
  });

  it("keeps viewers in the read-only profile view", async () => {
    mocks.grants = [{ role: "staff", tier: "viewer" }];
    render(<MemoryRouter><AuthorProfileRoute /></MemoryRouter>);
    expect(screen.getByText("Profile is view only")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Turn on my page" })).not.toBeInTheDocument();
    expect(mocks.get).not.toHaveBeenCalled();
  });

  it("discloses the other person's public fields beside an enabled administrator Publish control", async () => {
    mocks.listProfiles.mockResolvedValue({ apiVersion: 1, success: true,
      profiles: [{ ...profile, uid: "staff-writer", lifecycle: "active", archivedAt: null }], linkableUsers: [], nextCursor: null });
    render(<MemoryRouter><AuthorProfilesRoute /></MemoryRouter>);
    fireEvent.click(await screen.findByRole("button", { name: "Open profile for Staff writer" }));
    expect(within(screen.getByRole("region", { name: "How the author page will look" })).getByText("Local news.")).toBeVisible();
    const publish = screen.getByRole("button", { name: "Publish profile in CMS" });
    expect(publish).toBeEnabled();
    expect(publish.closest(".author-profile-publish")).toHaveTextContent("the person's name, job title, bio, photo and links on a public page anyone can read");
    expect(publish.closest(".author-profile-publish")).toHaveTextContent("Withdrawing takes that page down.");
    expect(publish.closest(".author-profile-publish")).not.toHaveTextContent(/your name|your published work|Unpublishing/);
  });

  it.each([
    { role: "editor" as const, sections: ["news"] },
    { role: "editor" as const, tier: "publisher" as const },
    { role: "admin" as const },
    { role: "super_admin" as const },
  ])("enables $role self publication and keeps withdrawal available", async (grant) => {
    mocks.grants = [grant];
    await open();
    expect(screen.queryByText(/not possible to turn pages on/)).not.toBeInTheDocument();
    expect(screen.getByText("You and the admins can turn it on.")).toBeVisible();
    const consent = screen.getByText(/anyone can read your name, job title, bio, photo and links/);
    expect(consent).toBeVisible();
    expect(consent).not.toHaveTextContent(/the person's|Withdraw/);
    mocks.visibility.mockResolvedValueOnce({ apiVersion: 1, success: true, profile: published });
    const publish = screen.getByRole("button", { name: "Turn on my page" });
    expect(publish).toBeEnabled();
    fireEvent.click(publish);
    await waitFor(() => expect(mocks.visibility).toHaveBeenCalledWith("id-token", { visibility: "published", expectedVersion: 4 }));
    expect(await screen.findByRole("heading", { name: "Your author page is on" })).toBeVisible();
    expect(screen.getByRole("link", { name: /authors\/staff-writer\/ \(opens in a new tab\)/ })).toHaveAttribute("href", expect.stringMatching(/^https:\/\/.*\/authors\/staff-writer\/$/));
    expect(screen.getByText(/If you turn it off, your stories stay online and the address stays the same/)).toBeVisible();
    mocks.visibility.mockResolvedValueOnce({ apiVersion: 1, success: true, profile: { ...profile, version: 6 } });
    fireEvent.click(screen.getByRole("button", { name: "Turn off my page" }));
    await waitFor(() => expect(mocks.visibility).toHaveBeenLastCalledWith("id-token", { visibility: "private", expectedVersion: 5 }));
    expect(await screen.findByText("Your author page is now off.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Your author page is off" })).toBeVisible();
  });

  it("retains the unsaved-edit guard when publication is enabled", async () => {
    await open();
    const turnOn = screen.getByRole("button", { name: "Turn on my page" });
    expect(turnOn).toBeEnabled();
    fireEvent.change(screen.getByLabelText("Job title"), { target: { value: "Editor" } });
    expect(turnOn).toBeDisabled();
    expect(turnOn).toHaveAccessibleDescription("Save your changes first. Then you can turn the page on.");
    expect(mocks.visibility).not.toHaveBeenCalled();
  });

  it("shows the author page as it will look while a person types", async () => {
    const post = (id: string, day: string, extra = {}) => ({ id, headline: `Story ${id}`, publishDate: `2026-12-${day}`, ...extra });
    // The server sends the Posts by id, not by date.
    mocks.posts.mockResolvedValue({ apiVersion: 1, success: true, nextCursor: null, posts: [
      post("a", "02"), post("b", "20", { noindex: true }), post("c", "19"), post("d", "10"), post("e", "15"), post("f", "01")] });
    await open({ ...published, pinnedPostId: "f", hiddenPostIds: ["c"] });
    const preview = screen.getByRole("region", { name: "How your author page looks" });
    await within(preview).findByText("Story e");
    // The pinned Post comes first, then the newest. The hidden one and the one that search engines may not list stay out.
    expect(within(preview).getAllByText(/^Story /).map((item) => item.textContent)).toEqual(["Story f", "Story e", "Story d"]);
    expect(within(preview).getAllByText("Featured Post")).toHaveLength(1);
    fireEvent.change(screen.getByLabelText(/^Public name/), { target: { value: "Lee Park" } });
    fireEvent.change(screen.getByLabelText("Short bio"), { target: { value: "Covers the shore." } });
    fireEvent.change(screen.getByLabelText("Bluesky profile link"), { target: { value: "https://bsky.app/profile/lee.example.org" } });
    expect(within(preview).getByRole("heading", { name: "Posts by Lee Park" })).toBeVisible();
    expect(within(preview).getByText("Covers the shore.")).toBeVisible();
    expect(within(preview).getByRole("link", { name: /^Bluesky/ })).toHaveAttribute("href", "https://bsky.app/profile/lee.example.org");
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("does not call a Post the newest while more Posts wait on the server", async () => {
    mocks.posts.mockResolvedValue({ apiVersion: 1, success: true, nextCursor: "b", posts: [
      { id: "a", headline: "Story a", publishDate: "2026-12-02" }, { id: "b", headline: "Story b", publishDate: "2026-12-01" }] });
    await open({ ...published, pinnedPostId: "b" });
    const preview = screen.getByRole("region", { name: "How your author page looks" });
    expect(await within(preview).findByText("The other Posts follow, newest first.")).toBeVisible();
    expect(within(preview).getAllByText(/^Story /).map((item) => item.textContent)).toEqual(["Story b"]);
    fireEvent.change(await screen.findByLabelText("Pinned post"), { target: { value: "" } });
    expect(within(preview).getByText("The Posts stand here, newest first.")).toBeVisible();
    expect(within(preview).queryByText(/^Story /)).not.toBeInTheDocument();
  });

  it("holds the form while the page changes, so typed text cannot be lost", async () => {
    let answer: (value: unknown) => void = () => {};
    mocks.visibility.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    await open(published);
    fireEvent.click(screen.getByRole("button", { name: "Turn off my page" }));
    await waitFor(() => expect(screen.getByLabelText("Short bio")).toBeDisabled());
    answer({ apiVersion: 1, success: true, profile: { ...profile, version: 6 } });
    await waitFor(() => expect(screen.getByLabelText("Short bio")).toBeEnabled());
  });

  it("does not offer the retry of a change while there are unsaved edits", async () => {
    await open(published);
    mocks.visibility.mockRejectedValueOnce(new HttpError(409, "Profile was changed by someone else"));
    fireEvent.click(screen.getByRole("button", { name: "Turn off my page" }));
    const retry = await screen.findByRole("button", { name: "Try to turn it off again" });
    expect(retry).toBeEnabled();
    fireEvent.change(screen.getByLabelText("Job title"), { target: { value: "Editor" } });
    expect(retry).toBeDisabled();
  });
});
