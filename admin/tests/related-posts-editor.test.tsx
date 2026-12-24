import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ContentShelfSources } from "../src/components/ContentShelfPicker";
import type { LoadedRecord } from "../src/components/EditorWorkspace";
import { RecordForm } from "../src/components/RecordForm";
import { RelatedPostsEditor } from "../src/components/RelatedPostsEditor";
import type { LibrarySelection } from "../src/lib/content-library";

afterEach(cleanup);

const TITLES: Record<string, string> = { "post-a": "Storm recovery", "post-b": "Shore budget", own: "This story" };

const WITHDRAWN: Record<string, Record<string, unknown>> = {
  withdrawn: { status: "draft", publiclyVisible: false },
  archived: { status: "archived", publiclyVisible: false },
  deleted: { deleted: true },
};

function record(id: string): LoadedRecord {
  if (id === "gone") return { status: "missing" };
  return {
    status: "ready",
    record: {
      id,
      status: "published",
      publishAt: "2026-01-01T00:00:00.000Z",
      deleted: false,
      publiclyVisible: true,
      publicSourceVersion: 2,
      published: { sourceVersion: 2, metadata: { title: TITLES[id] ?? `Retained ${id}`, slug: id } },
      ...WITHDRAWN[id],
    },
  };
}

function selection(): LibrarySelection {
  return {
    records: Object.entries(TITLES).map(([id, title]) => ({
      id,
      kind: "post",
      liveSourceVersion: 2,
      status: "published",
      title,
    })),
    total: 3,
    allCount: 3,
    mineCount: 0,
    assignedCount: 0,
    page: 1,
    pageCount: 1,
    statusCounts: { draft: 0, approved: 0, scheduled: 0, published: 3, archived: 0 },
  };
}

function Harness({ initial, onChange }: { initial: string[]; onChange: (ids: string[]) => void }) {
  const [ids, setIds] = useState(initial);
  return (
    <ContentShelfSources.Provider
      value={{
        loadRecord: async (_kind, id) => record(id),
        loadLibrarySelection: async () => selection(),
      }}
    >
      <RelatedPostsEditor
        ids={ids}
        ownId="own"
        disabled={false}
        onChange={(next) => {
          setIds(next);
          onChange(next);
        }}
      />
    </ContentShelfSources.Provider>
  );
}

async function search() {
  fireEvent.click(screen.getByText("Add a published Post"));
  fireEvent.click(screen.getByRole("button", { name: "Search posts" }));
  await screen.findByRole("button", { name: "Add Storm recovery" });
}

describe("related links editor", () => {
  it.each(Object.keys(WITHDRAWN))("does not show the retained title when the Post is %s", async (id) => {
    render(<Harness initial={[id]} onChange={vi.fn()} />);
    expect(await screen.findByText(/Post that is not published/)).toBeInTheDocument();
    expect(screen.queryByText(new RegExp(`Retained ${id}`))).not.toBeInTheDocument();
  });

  it("shows live titles for saved ids and marks a Post that is no longer published", async () => {
    render(<Harness initial={["post-a", "gone"]} onChange={vi.fn()} />);
    expect(await screen.findByText(/Storm recovery/)).toBeInTheDocument();
    expect(await screen.findByText(/Post that is not published/)).toBeInTheDocument();
    expect(screen.getByText("2 of 5 Posts selected.")).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Content type" })).not.toBeInTheDocument();
  });

  it("shows the titles of NJ Spotlight stories with one read, and a number only without an answer", async () => {
    const [seen, removed] = ["wp-njspotlight-news-62", "wp-njspotlight-news-63"];
    const loadArchiveTitles = vi.fn(async () => ({ [seen]: "Riders get a new line", [removed]: null }));
    const open = (load: (ids: string[]) => Promise<Record<string, string | null>>) =>
      render(
        <ContentShelfSources.Provider value={{ loadArchiveTitles: load }}>
          <RelatedPostsEditor ids={[seen, removed]} ownId="wp-njspotlight-news-1" onChange={vi.fn()} disabled={false} />
        </ContentShelfSources.Provider>,
      );
    open(loadArchiveTitles);
    expect(await screen.findByText("Riders get a new line")).toBeInTheDocument();
    expect(screen.getByText("Post that is not published")).toBeInTheDocument();
    expect(loadArchiveTitles.mock.calls).toEqual([[[seen, removed]]]);
    expect(screen.getByRole("group", { name: "Related stories" })).toBeInTheDocument();
    cleanup();
    open(async () => Promise.reject(new Error("unavailable")));
    expect(await screen.findByText("NJ Spotlight story 62")).toBeInTheDocument();
  });

  it("lets staff change the list of an NJ Spotlight story in the standard layout", async () => {
    const save = vi.fn(async (value: Record<string, unknown>) => ({
      kind: "record-save-receipt" as const,
      document: { ...value, version: 2 },
      mintedIds: {},
    }));
    const open = (id: string) =>
      render(
        <RecordForm
          kind="post"
          canSave
          allowIncomplete
          initial={{ id, title: "County vote", blocks: [], relatedPostIds: ["wp-njspotlight-news-62"] }}
          onSave={save}
        />,
      );
    open("post-a");
    expect(screen.queryByRole("button", { name: /^Related (links|stories)$/ })).not.toBeInTheDocument();
    cleanup();
    open("wp-njspotlight-news-1");
    fireEvent.click(screen.getByRole("button", { name: /^Remove .* from related stories$/ }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0]![0].relatedPostIds).toEqual([]);
  });

  it("adds published Posts once, refuses the Post itself, and removes by id", async () => {
    const onChange = vi.fn();
    render(<Harness initial={[]} onChange={onChange} />);
    await search();
    fireEvent.click(screen.getByRole("button", { name: "Add Storm recovery" }));
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith(["post-a"]));
    fireEvent.click(screen.getByRole("button", { name: "Add Storm recovery" }));
    await screen.findByText("Storm recovery is already a related link.");
    fireEvent.click(screen.getByRole("button", { name: "Add This story" }));
    await screen.findByText("A Post cannot link to itself.");
    fireEvent.click(screen.getByRole("button", { name: "Add Shore budget" }));
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith(["post-a", "post-b"]));
    expect(onChange).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: "Remove Storm recovery from related links" }));
    expect(onChange).toHaveBeenLastCalledWith(["post-b"]);
  });

  it("stops offering Posts at the limit", async () => {
    render(<Harness initial={["post-a", "post-b", "p3", "p4", "p5"]} onChange={vi.fn()} />);
    expect(screen.getByText("5 of 5 Posts selected.")).toBeInTheDocument();
    expect(screen.queryByText("Add a published Post")).not.toBeInTheDocument();
  });
});
