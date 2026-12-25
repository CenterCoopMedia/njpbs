import { createRoot } from "react-dom/client";
import { createBrowserRouter, RouterProvider } from "react-router";
import { ControlPresentationProvider } from "../context/ControlPresentationContext";
import type { StoryListStory, StoryListSummary } from "../lib/functions";
import { ShellProvider, type ShellData } from "../routes/ShellContext";
import { ShellLayout } from "../routes/ShellLayout";
import { StoryListsPage, type StoryListsApi } from "../routes/StoryListsRoute";
import "../styles.css";
import "../cms-workspace.css";
import "../design-system/editorial.css";

/** Synthetic network boundary only; the page, its checks and its actions are the production ones. */
const live = (id: string, title: string, date: string): StoryListStory => ({ id, title, state: "live", date });
const stories: StoryListStory[] = [
  live("prices", "River towns weigh a new price for clean water", "2026-12-02"),
  live("pipes", "Why old pipes cost more every year", "2026-12-07"),
  live("bills", "One street, three water bills", "2026-12-11"),
  live("rates", "Who decides when a rate goes up", "2026-12-16"),
  live("fair", "What a fair bill could look like", "2026-12-21"),
  { id: "lead", title: "How one town replaced every lead pipe", state: "not_live" },
  live("class", "A year in one classroom", "2026-11-03"),
  live("farm", "Small farms, long winters", "2026-11-19"),
  { id: "wells", title: "Who tests the private wells", state: "not_live" },
];
const list = (id: string, name: string, postIds: string[], published: boolean): StoryListSummary => ({
  id,
  name,
  postIds,
  version: 1,
  published,
  unpublishedChanges: false,
});
let lists = [
  list("clean-water-000001", "The cost of clean water", ["prices", "pipes", "bills", "rates", "fair", "lead"], true),
  list("one-school-0000001", "A year in one school", ["class", "wells"], true),
  list("small-farms-000001", "Small farms, long winters", ["farm"], false),
];
const delay = Number(new URLSearchParams(location.search).get("delay") ?? 0);
const wait = () => new Promise((resolve) => setTimeout(resolve, delay));
const detail = (id: string) => {
  const found = lists.find((entry) => entry.id === id)!;
  return { list: found, stories: found.postIds.map((postId) => stories.find((story) => story.id === postId)!) };
};
const api: StoryListsApi = {
  list: async () => (await wait(), { lists }),
  get: async (id) => (await wait(), detail(id)),
  search: async (query) => {
    await wait();
    const found = stories.filter((story) => story.title.toLowerCase().includes(query.toLowerCase()));
    return { stories: found, total: found.length };
  },
  change: async (body) => {
    await wait();
    const before = lists.find((entry) => entry.id === body.id);
    lists = lists.filter((entry) => entry.id !== body.id);
    if (body.action === "remove") return {};
    const content = "name" in body ? { name: body.name, postIds: body.postIds } : before!;
    const published = body.action === "publish" || (body.action === "save" && Boolean(before?.published));
    lists = [
      ...lists,
      {
        id: body.id,
        name: content.name,
        postIds: content.postIds,
        version: body.baseVersion + 1,
        published,
        unpublishedChanges: published && body.action === "save",
      },
    ];
    return detail(body.id);
  },
};
const principal = { id: "story-lists-fixture", grants: [{ role: "super_admin" as const }] };
const shell: ShellData = {
  principal,
  user: { uid: principal.id, email: "editor@example.org", displayName: "Sample editor" },
  userDoc: { accessTier: "owner", displayName: "Sample editor", email: "editor@example.org" },
  signOut: () => {},
  navigationShares: [],
};
const page = <StoryListsPage api={api} canEdit canPublish />;
const handle = { title: "Story lists", description: "Lists that readers see on each story in them." };
// The shell chooses its header by address, so the specimen opens at the production address.
history.replaceState(null, "", "/story-lists");
const router = createBrowserRouter([
  {
    path: "/",
    element: <ShellLayout />,
    children: [{ path: "story-lists/:listId?", element: page, handle }],
  },
]);
createRoot(document.getElementById("root")!).render(
  <ControlPresentationProvider value="icons">
    <ShellProvider value={shell}>
      <RouterProvider router={router} />
    </ShellProvider>
  </ControlPresentationProvider>,
);
