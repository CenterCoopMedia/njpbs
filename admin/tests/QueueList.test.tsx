import { fireEvent, render as renderPage, screen, waitFor, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { publishedAt, publishedBy } from "../src/lib/publish-activity-titles";
import { QueueList } from "../src/components/QueueList";
import type { PublishedTitle, PublishedTitles } from "../src/lib/publish-activity-titles";

const render = (page: ReactElement) => renderPage(page, { wrapper: MemoryRouter });
const titles = (...entries: PublishedTitle[]): PublishedTitles => ({
  loading: new Set(),
  found: new Map(entries.map((entry) => [entry.target, entry])),
});

describe("QueueList", () => {
  it("keeps internal content IDs in details while showing available titles in the list", () => {
    render(<QueueList items={[{
      id: "job-20",
      changes: [
        { collection: "cmsPosts", id: "post-20", title: "Transit funding vote" },
        { collection: "cmsPages", id: "page-20" },
      ],
    }]} />);

    const row = screen.getByTestId("queue-item");
    expect(within(row).getByText("Transit funding vote")).toBeVisible();
    expect(within(row).getByText("Content, and 1 more")).toBeVisible();
    expect(screen.getByText("cmsPages/page-20")).not.toBeVisible();
    fireEvent.click(within(row).getByRole("button", { name: /^Details: Publication job / }));
    expect(screen.getByText("cmsPages/page-20")).toBeVisible();
  });

  it("names a setting by its section and keeps its exact address in the details", () => {
    render(
      <QueueList
        items={[
          {
            id: "settings-job",
            changes: [{ collection: "cmsSettings", id: "public-homepage-banner" }],
          },
        ]}
      />,
    );

    const row = screen.getByTestId("queue-item");
    expect(within(row).getByRole("link", { name: "Homepage banner" })).toHaveAttribute(
      "href",
      "/admin/settings?section=public-homepage-banner",
    );
    expect(within(row).getByText("Setting")).toBeVisible();
    expect(screen.getByText("cmsSettings/public-homepage-banner")).not.toBeVisible();
    fireEvent.click(within(row).getByRole("button", { name: /^Details: Publication job / }));
    expect(screen.getByText("cmsSettings/public-homepage-banner")).toBeVisible();
  });

  it("keeps exact publication evidence and requester identity in job details", () => {
    render(
      <QueueList
        items={[
          {
            id: "job-17",
            status: "public_unconfirmed",
            triggeredBy: "publisher@example.com",
            triggeredById: "publisher-17",
            timestamp: new Date("2026-07-07T17:00:00.000Z"),
            completedAt: new Date("2026-07-07T17:02:00.000Z"),
            error: "The public receipt could not be confirmed.",
            transport: "serializer",
            changes: [
              {
                collection: "cmsPosts",
                id: "transit-vote",
                title: "Transit funding vote",
                sourceVersion: 7,
                operation: "withdraw",
              },
            ],
          },
        ]}
      />,
    );

    expect(screen.getByText("Needs confirmation")).toHaveClass(
      "publication-status-public-unconfirmed",
    );
    fireEvent.click(screen.getByRole("button", { name: "Details: Publication job job-17" }));
    expect(screen.getByText("job-17")).toBeVisible();
    expect(screen.getByText("publisher-17")).toBeVisible();
    expect(screen.getByText("2026-07-07T17:00:00.000Z")).toBeVisible();
    expect(screen.getByText("2026-07-07T17:02:00.000Z")).toBeVisible();
    expect(screen.getByText("serializer")).toBeVisible();
    expect(
      screen.getByText("The public receipt could not be confirmed."),
    ).toBeVisible();
    expect(screen.getByText("cmsPosts/transit-vote")).toBeVisible();
    expect(screen.getByText("Source version 7")).toBeVisible();
    expect(screen.getByText("Operation: withdraw")).toBeVisible();
  });

  it("shows the title, the kind and a link, and says that a record is deleted", () => {
    render(
      <QueueList
        items={[
          { id: "a", changes: [{ collection: "cmsPosts", id: "p1", kind: "post" }] },
          { id: "b", changes: [{ collection: "cmsPages", id: "about" }] },
          { id: "c", changes: [{ collection: "cmsPosts", id: "p2", kind: "post" }] },
          { id: "d", changes: [{ collection: "cmsPosts", id: "p3" }] },
          { id: "e", changes: [{ kind: "site" }] },
        ]}
        titles={titles(
          { target: "cmsPosts/p1", kind: "post", title: "Volunteers clear the harbor path" },
          { target: "cmsPages/about", kind: "page", title: "About us" },
          { target: "cmsPosts/p2", kind: "post", deleted: true },
        )}
      />,
    );
    expect(screen.getByRole("link", { name: "Volunteers clear the harbor path" })).toHaveAttribute(
      "href",
      "/content/post/p1/edit",
    );
    expect(screen.getByRole("link", { name: "About us" })).toHaveAttribute("href", "/content/pages/about/edit");
    const rows = screen.getAllByTestId("queue-item");
    expect(within(rows[2]).getByText("Deleted story")).toBeVisible();
    // The server leaves out a record that the person may not read: its kind, no link and no address.
    expect(within(rows[3]).getAllByRole("cell")[0]).toHaveTextContent(/^Content$/);
    expect(within(rows[4]).getByText("Whole site")).toBeVisible();
    for (const row of rows.slice(2)) expect(within(row).queryByRole("link")).not.toBeInTheDocument();
  });

  it("keeps the kind in place while the title loads", () => {
    render(
      <QueueList
        items={[{ id: "a", changes: [{ collection: "cmsPosts", id: "p1", kind: "post" }] }]}
        titles={{ found: new Map(), loading: new Set(["cmsPosts/p1"]) }}
      />,
    );
    const cell = within(screen.getByTestId("queue-item")).getAllByRole("cell")[0];
    expect(cell).toHaveTextContent(/^Story$/);
    expect(cell.querySelector(".skeleton-text")).toBeInTheDocument();
  });
});


describe("publication recheck", () => {
  const page = { id: "A".repeat(20), status: "failed", transport: "page-no-build-v1" };
  it("shows per-item pending and failed feedback without changing other rows", async () => {
    let finish!: (result: { success: true; queueId: string; outcome: "failed"; message: string }) => void;
    const onCheckAgain = vi.fn(() => new Promise<{ success: true; queueId: string; outcome: "failed"; message: string }>(resolve => { finish = resolve; }));
    render(<QueueList items={[page, { ...page, id: "B".repeat(20) }]} onCheckAgain={onCheckAgain} />);
    fireEvent.click(screen.getAllByRole("button", { name: "Check again" })[0]);
    expect(screen.getByRole("button", { name: "Check again: Checking…" })).toHaveAttribute("aria-busy", "true");
    fireEvent.click(screen.getByRole("button", { name: "Check again: Checking…" }));
    expect(onCheckAgain).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Check again" })).not.toHaveAttribute("aria-busy");
    finish({ success: true, queueId: page.id, outcome: "failed", message: "The public copy is still unavailable. Retry publication." });
    expect(await screen.findByRole("alert")).toHaveTextContent("Retry publication.");
    expect(screen.getAllByText("Failed")).toHaveLength(2);
  });
  it("keeps network refusal feedback beside the original row", async () => {
    render(<QueueList items={[page]} onCheckAgain={async () => { throw new Error("Publish access required."); }} />);
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Publish access required.");
    expect(screen.getByText("Failed")).toBeVisible();
  });
  it.each(["confirmed_late", "superseded"] as const)("announces the %s result", async outcome => {
    const message = outcome === "confirmed_late" ? "Publication confirmed on the public site." : "A newer publication is live.";
    render(<QueueList items={[page]} onCheckAgain={async () => ({ success: true, queueId: page.id, outcome, message })} />);
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(screen.getByText(message)).toBeVisible());
  });
  it("offers the explicit exhausted Post proof state and hides other settled or unsupported actions", () => {
    render(<QueueList items={[
      { ...page, transport: "post-no-build-v1", status: "success", proofRecovery: true },
      { ...page, id: "B".repeat(20), status: "success" },
      { ...page, id: "C".repeat(20), status: "pending" },
      { ...page, id: "D".repeat(20), transport: "serializer" },
    ]} onCheckAgain={vi.fn()} />);
    expect(screen.getAllByRole("button", { name: "Check again" })).toHaveLength(1);
    expect(screen.getByText("Public check failed")).toHaveClass("status-badge-failed");
    expect(screen.getByText(/This publication cannot be checked here/)).toBeVisible();
  });
  it("offers no publication mutation without the publish callback", () => {
    render(<QueueList items={[page]} />);
    expect(screen.queryByRole("button", { name: "Check again" })).not.toBeInTheDocument();
  });
  it("offers context confirmation for an authorized site update and retains saved proof", () => {
    const context = { ...page, transport: "public-context-no-build-v1", contextRecheck: true };
    render(<QueueList items={[context, { ...context, id: "B".repeat(20), status: "success",
      recheckOutcome: "confirmed_late", recheckMessage: "Publication confirmed on the public site." }]} onCheckAgain={vi.fn()} />);
    expect(screen.getAllByRole("button", { name: "Check again" })).toHaveLength(1);
    expect(screen.getByText("Publication confirmed on the public site.")).toBeVisible();
  });
});

describe("the person of a row", () => {
  const people = {
    found: new Map([["users/u1", { target: "users/u1", kind: null, title: "Jordan Avery" }]]),
    loading: new Set(["users/u3"]),
  };
  it.each([
    ["the name", { triggeredBy: "jordan@example.org", triggeredById: "u1" }, "Jordan Avery"],
    ["the address when there is no name", { triggeredBy: "sam@example.org", triggeredById: "u2" }, "sam@example.org"],
    ["nothing yet while the name loads", { triggeredBy: "blair@example.org", triggeredById: "u3" }, ""],
    ["plain words for an automatic account", { triggeredBy: "system:x", triggeredById: "system:x" }, "Automatic update"],
    ["a clear word when nobody is known", {}, "Unresolved account"],
  ])("shows %s", (_case, item, name) => {
    expect(publishedBy(item, people).name).toBe(name);
  });
});

describe("the time of a row", () => {
  const now = new Date(2026, 11, 24, 9, 0);
  it.each([
    ["today", new Date(2026, 11, 24, 3, 17), "3:17 AM"],
    ["yesterday, also less than a day ago", new Date(2026, 11, 23, 23, 59), "Yesterday, 11:59 PM"],
    ["this year", new Date(2026, 11, 21, 3, 17), "Dec 21, 3:17 AM"],
    ["another year", new Date(2025, 11, 24, 15, 5), "Dec 24, 2025, 3:05 PM"],
    ["no date", null, "Time unavailable"],
  ])("shows %s", (_case, date, expected) => {
    expect(publishedAt(date, now).replace(/\s/g, " ")).toBe(expected);
  });
});
