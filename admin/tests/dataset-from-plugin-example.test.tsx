import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { beforeEach, expect, it, vi } from "vitest";
import ConnectedDatasetLibrary, { DatasetLibraryDialog } from "../src/components/DatasetLibraryDialog";
import { ContentQuickActionsBoundary, useContentQuickEditGuard } from "../src/context/ContentQuickActionsContext";
import { datasetApi } from "../src/lib/datasets";
import { emptyDatasetTableRelease } from "../../packages/content-core/src/datasets";
import type { Principal } from "../../packages/content-core/src/rbac";
import templateFeed from "../../tests/fixtures/plugins/electricity-feed.json";
// @ts-expect-error The shared fixture is plain JavaScript.
import { datasetTable, TOWN_CSV } from "../../tests/fixtures/dataset-table.js";

const publisher: Principal = { id: "pu", grants: [{ role: "editor", tier: "publisher" }] };
const mocks = vi.hoisted(() => ({ post: vi.fn(), getIdToken: async () => "token" }));
vi.mock("../src/lib/functions", async (original) => ({ ...(await original<object>()), postFunction: mocks.post }));
vi.mock("../src/context/AuthContext", () => ({ useAuth: () => ({ getIdToken: mocks.getIdToken }) }));

const api = datasetApi(mocks.getIdToken);
const actions = () => mocks.post.mock.calls.map(([, , body]) => body.action);
function open() {
  const router = createMemoryRouter([{ path: "*", element: <ConnectedDatasetLibrary principal={publisher} /> }], {
    initialEntries: ["/content/library?panel=datasets&samplePlugin=data-hub&sampleDataset=rates"],
  });
  render(<RouterProvider router={router} />);
  return router;
}
beforeEach(() => {
  mocks.post.mockReset();
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
});

it("fills in a new dataset from the plugin's example and stores nothing until staff save it", async () => {
  mocks.post.mockImplementation(async (_name, _token, body) => body.action === "datasetSample"
    ? { sample: { title: "Electricity rates", release: templateFeed.data } }
    : { dataset: { id: "new-dataset", title: body.title, workingRelease: body.release, version: 1, state: "draft", archived: false, canEdit: true } });
  const router = open();
  expect(await screen.findByDisplayValue("Electricity rates")).toBeVisible();
  expect(screen.getByText(/Nothing is saved yet\. Check every value against its source/)).toBeVisible();
  expect(mocks.post.mock.calls[0][2]).toEqual({ action: "datasetSample", pluginId: "data-hub", datasetKey: "rates" });
  expect(actions()).toEqual(["datasetSample"]);
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(router.state.location.search).toBe("?panel=datasets&dataset=new-dataset"));
  expect(mocks.post.mock.calls[1][2]).toMatchObject({ action: "save", title: "Electricity rates", release: templateFeed.data });
  expect(actions()).toEqual(["datasetSample", "save"]);
});

it("shows why an example cannot be used and reads it again on request", async () => {
  mocks.post.mockImplementation(async () => { throw new Error("The plugin's example could not be used."); });
  open();
  expect(await screen.findByText("The plugin's example could not be used.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Save draft" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(actions()).toEqual(["datasetSample", "datasetSample"]));
});

it("discards a draft after a confirmation and returns to the approved release", async () => {
  const draft = { id: "rates", title: "Electricity rates", workingRelease: { ...templateFeed.data, label: "Started by mistake" },
    workingReleaseId: "release-2", approvedReleaseId: "release-1", version: 5, state: "draft", archived: false, canEdit: true, canApprove: false };
  mocks.post.mockImplementation(async (_name, _token, body) => body.action === "discard"
    ? { dataset: { ...draft, workingRelease: templateFeed.data, workingReleaseId: "release-1", version: 6, state: "approved" } }
    : { dataset: draft, useCount: 2, affectedUseCount: 2, uses: [] });
  render(<RouterProvider router={createMemoryRouter([{ path: "*", element: <ConnectedDatasetLibrary principal={publisher} /> }], {
    initialEntries: ["/content/library?panel=datasets&dataset=rates"] })} />);
  const discard = await screen.findByRole("button", { name: "Discard draft" });
  fireEvent.click(discard);
  expect(screen.getByRole("region", { name: "Discard draft confirmation" })).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(discard).toHaveFocus();
  expect(actions()).not.toContain("discard");
  fireEvent.click(discard);
  const confirm = screen.getByRole("button", { name: "Confirm discard" });
  expect(confirm).toBeDisabled();
  fireEvent.change(screen.getByRole("textbox", { name: "Reason" }), { target: { value: " Wrong month. " } });
  // Text inside the warning is announced, so the typed reason must not become part of it.
  expect(document.querySelector(".inline-message-warning")).not.toHaveTextContent("Wrong month");
  fireEvent.click(confirm);
  expect(await screen.findByText("Draft discarded. The dataset shows its approved release again.")).toBeVisible();
  expect(mocks.post.mock.calls.find(([, , body]) => body.action === "discard")![2])
    .toMatchObject({ id: "rates", baseVersion: 5, requestId: expect.any(String), reason: "Wrong month." });
  expect(screen.queryByRole("button", { name: "Discard draft" })).toBeNull();
});

it.each(["approved", "draft"])("shows a discarded draft to read only while the dataset is %s, then the current version again", async (state) => {
  const dataset = { id: "rates", title: "Electricity rates", workingRelease: templateFeed.data, workingReleaseId: "release-1",
    approvedReleaseId: "release-1", discardedDraftCount: 1, version: 6, state, archived: false, canEdit: true, canApprove: false };
  mocks.post.mockImplementation(async (_name, _token, body) => body.action === "discardedDrafts"
    ? { drafts: [{ version: 5, label: "Residential rate", period: "November 2026", discardedAt: "2026-12-22T15:00:00.000Z", discardedByName: "Sam Editor", reason: "Wrong month." }], nextBefore: null }
    : body.action === "discardedDraft"
      ? { title: "Old title", release: { ...templateFeed.data, label: "Started by mistake" } }
      : { dataset, useCount: 0, affectedUseCount: 0, uses: [] });
  render(<RouterProvider router={createMemoryRouter([{ path: "*", element: <ConnectedDatasetLibrary principal={publisher} /> }], {
    initialEntries: ["/content/library?panel=datasets&dataset=rates"] })} />);
  fireEvent.click(await screen.findByRole("button", { name: "Discarded drafts" }));
  expect(await screen.findByText("Discarded Dec 22, 2026 by Sam Editor")).toBeVisible();
  expect(screen.getByText("Reason: Wrong month.")).toBeVisible();
  expect(screen.getByText("November 2026")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "View this draft" }));
  expect(await screen.findByDisplayValue("Started by mistake")).toBeDisabled();
  expect(screen.getByLabelText("Dataset title")).toHaveValue("Old title");
  const back = await screen.findByRole("button", { name: "Back to the current version" });
  expect(document.activeElement).toContainElement(back);
  expect(mocks.post.mock.calls.find(([, , body]) => body.action === "discardedDraft")![2]).toEqual({ action: "discardedDraft", id: "rates", draftVersion: 5 });
  expect(screen.getByText("Reason: Wrong month.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Save draft" })).toBeNull();
  fireEvent.click(back);
  expect(screen.queryByDisplayValue("Started by mistake")).toBeNull();
  expect(screen.getByLabelText("Dataset title")).toHaveValue("Electricity rates");
  expect(screen.getByRole("button", { name: "Discarded drafts" })).toHaveFocus();
  expect(actions()).toEqual(["get", "discardedDrafts", "discardedDraft"]);
});

it("starts a new dataset with an open form after a discarded draft was shown", async () => {
  const dataset = { id: "rates", title: "Electricity rates", workingRelease: templateFeed.data, workingReleaseId: "release-1",
    approvedReleaseId: "release-1", discardedDraftCount: 1, version: 6, state: "approved", archived: false, canEdit: true, canApprove: false };
  mocks.post.mockImplementation(async (_name, _token, body) => body.action === "list" ? { datasets: [dataset], nextCursor: null }
    : body.action === "discardedDrafts"
      ? { drafts: [{ version: 5, label: "Rate", period: "November 2026", discardedAt: "2026-12-22T15:00:00.000Z", discardedByName: "Sam Editor" }], nextBefore: null }
      : body.action === "discardedDraft" ? { title: "Old title", release: templateFeed.data }
        : { dataset, useCount: 0, affectedUseCount: 0, uses: [] });
  render(<RouterProvider router={createMemoryRouter([{ path: "*", element: <DatasetLibraryDialog api={api} principal={publisher} onClose={() => {}} /> }])} />);
  fireEvent.click(await screen.findByRole("button", { name: "Edit dataset" }));
  fireEvent.click(await screen.findByRole("button", { name: "Discarded drafts" }));
  fireEvent.click(await screen.findByRole("button", { name: "View this draft" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Back to datasets" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Back to datasets" }));
  fireEvent.click(await screen.findByRole("button", { name: "New dataset" }));
  expect(await screen.findByLabelText("Dataset title")).toBeEnabled();
  expect(screen.getByRole("button", { name: "Save draft" })).toBeInTheDocument();
  expect(screen.queryByText(/The fields below show a discarded draft/)).toBeNull();
});

it("discards a dataset that was never approved, and lets an approver bring it back", async () => {
  const draft = { id: "rates", title: "Electricity rates", workingRelease: templateFeed.data, workingReleaseId: "release-1",
    approvedReleaseId: null, version: 1, state: "draft", archived: false, canEdit: true, canApprove: false, canDiscard: true };
  const archived = { ...draft, version: 2, archived: true, canEdit: false, canDiscard: false, canRestore: true };
  mocks.post.mockImplementation(async (_name, _token, body) => body.action === "discard" ? { dataset: archived }
    : body.action === "restore" ? { dataset: { ...draft, version: 3, canDiscard: false } }
      : { dataset: draft, useCount: 0, affectedUseCount: 0, uses: [] });
  render(<RouterProvider router={createMemoryRouter([{ path: "*", element: <ConnectedDatasetLibrary principal={publisher} /> }], {
    initialEntries: ["/content/library?panel=datasets&dataset=rates"] })} />);
  fireEvent.click(await screen.findByRole("button", { name: "Discard dataset" }));
  expect(screen.getByRole("region", { name: "Discard dataset confirmation" })).toHaveTextContent("It was never approved, so no public figure changes.");
  fireEvent.click(screen.getByRole("button", { name: "Confirm discard" }));
  expect(await screen.findByText("Dataset discarded. A publisher or an admin can bring it back.")).toBeVisible();
  fireEvent.click(await screen.findByRole("button", { name: "Bring back this dataset" }));
  expect(await screen.findByText("The dataset is back as a draft.")).toBeVisible();
  // The person who brought it back did not create it.
  expect(screen.queryByRole("button", { name: "Discard dataset" })).toBeNull();
});

it("saves the categories staff add, and no categories after they remove the last one", async () => {
  const dataset = { id: "rates", title: "Electricity rates", workingRelease: templateFeed.data, workingReleaseId: "release-1",
    approvedReleaseId: null, version: 5, state: "draft", archived: false, canEdit: true, canApprove: true };
  mocks.post.mockImplementation(async (_name, _token, body) => ({ dataset: { ...dataset, workingRelease: body.release ?? templateFeed.data },
    useCount: 0, affectedUseCount: 0, uses: [] }));
  render(<RouterProvider router={createMemoryRouter([{ path: "*", element: <ConnectedDatasetLibrary principal={publisher} /> }], {
    initialEntries: ["/content/library?panel=datasets&dataset=rates"] })} />);
  const saved = () => mocks.post.mock.calls.filter(([, , body]) => body.action === "save").map(([, , body]) => JSON.parse(JSON.stringify(body.release)));
  fireEvent.click(await screen.findByText("Categories (0 of 4 lists)"));
  fireEvent.click(screen.getByRole("button", { name: "Add category list" }));
  fireEvent.click(screen.getByRole("button", { name: "Add category" }));
  fireEvent.change(screen.getByLabelText("Category table title"), { target: { value: "By use" } });
  fireEvent.change(screen.getByLabelText("Category 1 name"), { target: { value: "Homes" } });
  fireEvent.change(screen.getByLabelText("Category 1 value"), { target: { value: "24.5" } });
  fireEvent.change(screen.getByLabelText("Category 2 name"), { target: { value: "Shops" } });
  // A new list starts with the highest value. Staff can keep the listed order, name the column and mark the release value.
  expect(screen.getByLabelText("Order of the bars")).toHaveValue("highest");
  fireEvent.change(screen.getByLabelText("Column title, such as County (optional)"), { target: { value: "Use" } });
  fireEvent.change(screen.getByLabelText("Line on the chart"), { target: { value: "marked" } });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(saved()).toHaveLength(1));
  expect(saved()[0]).toEqual({ ...templateFeed.data, breakdowns: [{ title: "By use", rowLabel: "Use", order: "highest", markValue: true, rows: [{ label: "Homes", value: 24.5 }, { label: "Shops", value: null }] }] });
  fireEvent.change(await screen.findByLabelText("Order of the bars"), { target: { value: "listed" } });
  fireEvent.change(screen.getByLabelText("Line on the chart"), { target: { value: "none" } });
  fireEvent.change(screen.getByLabelText("Column title, such as County (optional)"), { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(saved()).toHaveLength(2));
  expect(Object.keys(saved()[1].breakdowns[0]).sort()).toEqual(["rows", "title"]);
  fireEvent.click(await screen.findByRole("button", { name: "Remove category 1" }));
  expect(screen.getByRole("button", { name: "Remove category 1" })).toHaveFocus();
  expect(screen.getByLabelText("Category 1 name")).toHaveValue("Shops");
  fireEvent.click(screen.getByRole("button", { name: "Remove category 1" }));
  expect(screen.getByRole("button", { name: "Add category list" })).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(saved()).toHaveLength(3));
  expect(saved()[2]).toEqual(templateFeed.data);
});

it("edits each category list by itself, up to 4 lists", async () => {
  const dataset = { id: "rates", title: "Electricity rates", workingReleaseId: "release-1", approvedReleaseId: null, version: 5, state: "draft", archived: false,
    canEdit: true, canApprove: true, workingRelease: { ...templateFeed.data, breakdowns: ["By use", "By county"].map((title) => ({ title, rows: [{ label: "One", value: 1 }, { label: "Two", value: 2 }] })) } };
  mocks.post.mockImplementation(async (_name, _token, body) => ({ dataset: { ...dataset, workingRelease: body.release ?? dataset.workingRelease },
    useCount: 0, affectedUseCount: 0, uses: [] }));
  render(<RouterProvider router={createMemoryRouter([{ path: "*", element: <ConnectedDatasetLibrary principal={publisher} /> }], {
    initialEntries: ["/content/library?panel=datasets&dataset=rates"] })} />);
  fireEvent.click(await screen.findByText("Categories (2 of 4 lists)"));
  const list = (number: number) => within(screen.getByRole("group", { name: new RegExp(`^Category list ${number} `) }));
  fireEvent.change(list(2).getByLabelText("Category 2 name"), { target: { value: "Essex" } });
  fireEvent.click(list(2).getByRole("button", { name: "Remove category 1" }));
  expect(list(2).getByRole("button", { name: "Remove category 1" })).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "Add category list" }));
  fireEvent.click(screen.getByRole("button", { name: "Add category list" }));
  expect(screen.getByRole("button", { name: "Add category list" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Remove category list 4" }));
  expect(screen.getByRole("button", { name: "Remove category list 3" })).toHaveFocus();
  // The last category takes its list with it.
  fireEvent.click(list(3).getByRole("button", { name: "Remove category 1" }));
  expect(screen.getByRole("button", { name: "Remove category list 2" })).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(actions()).toContain("save"));
  expect(mocks.post.mock.calls.find(([, , body]) => body.action === "save")![2].release.breakdowns).toEqual([
    { title: "By use", rows: [{ label: "One", value: 1 }, { label: "Two", value: 2 }] }, { title: "By county", rows: [{ label: "Essex", value: 2 }] }]);
});

it("saves a margin of error beside each value, and no margin after staff clear it", async () => {
  const release = { ...templateFeed.data, breakdowns: [{ title: "By use", rows: [{ label: "Homes", value: 1, marginOfError: 2 }] }] };
  const dataset = { id: "rates", title: "Electricity rates", workingRelease: release, workingReleaseId: "release-1",
    approvedReleaseId: null, version: 5, state: "draft", archived: false, canEdit: true, canApprove: true };
  mocks.post.mockImplementation(async (_name, _token, body) => ({ dataset: { ...dataset, workingRelease: body.release ?? release },
    useCount: 0, affectedUseCount: 0, uses: [] }));
  render(<RouterProvider router={createMemoryRouter([{ path: "*", element: <ConnectedDatasetLibrary principal={publisher} /> }], {
    initialEntries: ["/content/library?panel=datasets&dataset=rates"] })} />);
  const [headline, comparison] = await screen.findAllByLabelText("Margin of error (optional)");
  fireEvent.change(headline, { target: { value: "0" } });
  fireEvent.change(comparison, { target: { value: "0.1" } });
  fireEvent.change(screen.getByLabelText("Observation 1 margin of error"), { target: { value: "0.3" } });
  fireEvent.change(screen.getByLabelText("Category 1 margin of error"), { target: { value: "" } });
  // A missing observation has no margin.
  fireEvent.change(screen.getByLabelText("Observation 2 margin of error"), { target: { value: "0.4" } });
  fireEvent.change(screen.getByLabelText("Observation 2 status"), { target: { value: "missing" } });
  expect(screen.queryByLabelText("Observation 2 margin of error")).toBeNull();
  fireEvent.change(screen.getByLabelText("Observation 2 missing-data reason"), { target: { value: "Late" } });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(actions()).toContain("save"));
  const saved = JSON.parse(JSON.stringify(mocks.post.mock.calls.find(([, , body]) => body.action === "save")![2].release));
  expect(saved.marginOfError).toBe(0);
  expect(saved.comparators[0].marginOfError).toBe(0.1);
  expect(saved.points[0].marginOfError).toBe(0.3);
  expect(saved.points[1]).toEqual({ period: release.points[1].period, value: null, missingReason: "Late" });
  expect(saved.breakdowns).toEqual([{ title: "By use", rows: [{ label: "Homes", value: 1 }] }]);
});

it("marks the category that Boardwalk refuses", async () => {
  const dataset = { id: "rates", title: "Electricity rates", workingRelease: { ...templateFeed.data, breakdowns: [{ title: "By county", rows: [{ label: "Essex", value: 3 }] }, { title: "By use", rows: [{ label: "Homes", value: 1 }, { label: "Homes", value: 2 }] }] },
    workingReleaseId: "release-1", approvedReleaseId: null, version: 5, state: "draft", archived: false, canEdit: true, canApprove: true };
  mocks.post.mockImplementation(async (_name, _token, body) => {
    if (body.action === "save") throw new Error("breakdowns.1.rows.1.label: Use each category once.");
    return { dataset, useCount: 0, affectedUseCount: 0, uses: [] };
  });
  render(<RouterProvider router={createMemoryRouter([{ path: "*", element: <ConnectedDatasetLibrary principal={publisher} /> }], {
    initialEntries: ["/content/library?panel=datasets&dataset=rates"] })} />);
  fireEvent.change(await screen.findByLabelText("Measure label"), { target: { value: "Rates" } });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(screen.getByLabelText("Category 2 name")).toHaveFocus());
  expect(screen.getByLabelText("Category 2 name")).toBeInvalid();
});

it("starts the next release without the last release's planned date", async () => {
  const last = { ...templateFeed.data, nextReleaseOn: "2027-01-26" };
  const dataset = { id: "rates", title: "Electricity rates", workingRelease: last, workingReleaseId: "release-1",
    approvedReleaseId: "release-1", version: 5, state: "approved", archived: false, canEdit: true, canApprove: true };
  mocks.post.mockImplementation(async (_name, _token, body) => body.action === "release" ? { release: last }
    : { dataset, useCount: 0, affectedUseCount: 0, uses: [] });
  render(<RouterProvider router={createMemoryRouter([{ path: "*", element: <ConnectedDatasetLibrary principal={publisher} /> }], {
    initialEntries: ["/content/library?panel=datasets&dataset=rates"] })} />);
  expect(await screen.findByLabelText("Next release date (optional)")).toHaveValue("2027-01-26");
  fireEvent.click(screen.getByRole("button", { name: "Start next reporting release" }));
  await waitFor(() => expect(screen.getByLabelText("Next release date (optional)")).toHaveValue(""));
  fireEvent.change(screen.getByLabelText("Next release date (optional)"), { target: { value: "2027-02-24" } });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(actions()).toContain("save"));
  expect(mocks.post.mock.calls.find(([, , body]) => body.action === "save")![2].release).toMatchObject({ nextReleaseOn: "2027-02-24" });
});

it("opens a dataset from the list when its public update status cannot be read", async () => {
  const dataset = { id: "rates", title: "Electricity rates", workingRelease: templateFeed.data, workingReleaseId: "release-1",
    approvedReleaseId: "release-1", refreshJobId: "job-1", version: 6, state: "approved", archived: false, canEdit: true, canApprove: false };
  mocks.post.mockImplementation(async (_name, _token, body) => {
    if (body.action === "list") return { datasets: [dataset], nextCursor: null };
    if (body.action === "get") return { dataset, useCount: 2, affectedUseCount: 2, uses: [] };
    throw new Error("The update status could not be read.");
  });
  render(<RouterProvider router={createMemoryRouter([{ path: "*", element: <DatasetLibraryDialog api={api} principal={publisher} onClose={() => {}} /> }])} />);
  fireEvent.click(await screen.findByRole("button", { name: "Edit dataset" }));
  expect(await screen.findByText("The update status could not be read.")).toBeVisible();
  expect(screen.getByLabelText("Dataset title")).toHaveValue("Electricity rates");
  expect(screen.getByText(/This dataset has 2 published figures/)).toBeVisible();
});

it.each(["save", "count"])("counts the figures of a correction again after its draft is saved (%s)", async (changed) => {
  // One figure is pinned to this release, so a new release updates none and a correction updates it.
  let dataset = { id: "rates", title: "Electricity rates", workingRelease: { ...templateFeed.data, changeKind: "new_release" }, workingReleaseId: "release-1",
    approvedReleaseId: "release-1", version: 5, state: "approved", archived: false, canEdit: true, canApprove: true };
  let pinned = 1;
  mocks.post.mockImplementation(async (_name, _token, body) => {
    if (body.action === "releases") return { releases: [{ id: "release-1", label: "Price", period: templateFeed.data.period, releasedOn: "2026-10-15", approvedRevision: 1 }], hasMore: false };
    if (body.action === "release") return { release: templateFeed.data };
    if (body.action === "save") dataset = { ...dataset, workingRelease: body.release, version: 6, state: "draft" };
    if (body.action === "approve") dataset = { ...dataset, state: "approved" };
    return { dataset, useCount: pinned, affectedUseCount: dataset.workingRelease.changeKind === "correction" ? pinned : 0, uses: [] };
  });
  render(<RouterProvider router={createMemoryRouter([{ path: "*", element: <ConnectedDatasetLibrary principal={publisher} /> }], {
    initialEntries: ["/content/library?panel=datasets&dataset=rates"] })} />);
  expect(await screen.findByText("This dataset has 1 published figure.")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Correct a reporting release" }));
  fireEvent.click(await screen.findByRole("button", { name: "Correct this release" }));
  fireEvent.change(await screen.findByLabelText(/Change note/), { target: { value: "Fixed value" } });
  expect(screen.getByText("This dataset has 1 published figure.")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  const approve = await screen.findByRole("button", { name: "Approve correction and update 1 use" });
  expect(screen.getByText("This dataset has 1 published figure. Approval updates 1 of them.")).toBeVisible();
  await waitFor(() => expect(approve).toBeEnabled());
  if (changed === "count") pinned = 2;
  fireEvent.click(approve);
  if (changed === "count")
    expect(await screen.findByText(/changed from 1 to 2\. Check it, then approve again\./)).toBeVisible();
  else await waitFor(() => expect(actions()).toContain("approve"));
  expect(actions().filter((action) => action === "approve")).toHaveLength(changed === "count" ? 0 : 1);
});

it("closes at once after changes are discarded, while the list loads", async () => {
  const dataset = { id: "rates", title: "Electricity rates", workingRelease: templateFeed.data, workingReleaseId: "release-1",
    approvedReleaseId: null, version: 1, state: "draft", archived: false, canEdit: true, canApprove: false };
  let lists = 0;
  mocks.post.mockImplementation(async (_name, _token, body) => {
    if (body.action !== "list") return { dataset, useCount: 0, affectedUseCount: 0, uses: [] };
    lists += 1;
    return lists === 1 ? { datasets: [dataset], nextCursor: null } : new Promise(() => {});
  });
  const onClose = vi.fn();
  render(<RouterProvider router={createMemoryRouter([{ path: "*", element: <DatasetLibraryDialog api={api} principal={publisher} onClose={onClose} /> }])} />);
  fireEvent.click(await screen.findByRole("button", { name: "Edit dataset" }));
  const title = await screen.findByLabelText("Dataset title");
  await waitFor(() => expect(title).toBeEnabled());
  fireEvent.change(title, { target: { value: "Changed" } });
  fireEvent.click(screen.getByRole("button", { name: "Back to datasets" }));
  fireEvent.click(screen.getByRole("button", { name: /^Discard/ }));
  await waitFor(() => expect(lists).toBe(2));
  expect(screen.queryByLabelText("Dataset title")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(onClose).toHaveBeenCalledOnce();
});

it.each([true, false])("says that search, lists and feeds follow only while they do (%s)", async (siteWideRunning) => {
  const dataset = { id: "rates", title: "Electricity rates", workingRelease: templateFeed.data, workingReleaseId: "b",
    approvedReleaseId: "b", refreshJobId: "job", version: 6, state: "approved", archived: false, canEdit: true, canApprove: true };
  mocks.post.mockImplementation(async (_name, _token, body) => body.action === "refresh"
    ? { refresh: { id: "job", status: "success", siteWideRunning, owners: [], expectedUseCount: 1, expectedOwnerCount: 1, verifiedOwnerCount: 1, supersededOwnerCount: 0, failedOwnerCount: 0, receipt: null } }
    : { dataset, useCount: 1, affectedUseCount: 1, uses: [] });
  render(<RouterProvider router={createMemoryRouter([{ path: "*", element: <ConnectedDatasetLibrary principal={publisher} /> }], {
    initialEntries: ["/content/library?panel=datasets&dataset=rates"] })} />);
  expect(await screen.findByText("Public update verified for all 1 content records.")).toBeVisible();
  expect(screen.queryAllByText("Search, lists and feeds follow in a few minutes.")).toHaveLength(siteWideRunning ? 1 : 0);
});

it.each(["draft", "approved"])("says why approval of a draft waits, and marks the latest release first in the list to correct (%s)", async (state) => {
  const dataset = { id: "rates", title: "Electricity rates", workingRelease: { ...templateFeed.data, changeKind: "correction" }, workingReleaseId: "b",
    approvedReleaseId: "b", refreshJobId: "job", version: 6, state, archived: false, canEdit: true, canApprove: true };
  const head = (id: string, period: string, releasedOn: string) => ({ id, label: "Rate", period: { start: "", end: "", label: period }, releasedOn, approvedRevision: 1 });
  mocks.post.mockImplementation(async (_name, _token, body) => body.action === "releases"
    ? { releases: [head("a", "October 2026", "2026-12-01"), head("b", "November 2026", "2026-12-01"), head("c", "September 2026", "2026-11-01")], hasMore: false }
    : body.action === "refresh"
      ? { refresh: { id: "job", status: "pending", owners: [], expectedUseCount: 1, expectedOwnerCount: 1, verifiedOwnerCount: 0, supersededOwnerCount: 0, failedOwnerCount: 0, receipt: null } }
      : { dataset, useCount: 1, affectedUseCount: 1, uses: [] });
  render(<RouterProvider router={createMemoryRouter([{ path: "*", element: <ConnectedDatasetLibrary principal={publisher} /> }], {
    initialEntries: ["/content/library?panel=datasets&dataset=rates"] })} />);
  const wait = "You can approve this version after the last public update is verified.";
  expect(await screen.findByText(/^Public update pending/)).toBeVisible();
  if (state === "draft") {
    expect(screen.getByText(wait)).toBeVisible();
    return expect(screen.getByRole("button", { name: /^Approve correction/ })).toBeDisabled();
  }
  expect(screen.queryByText(wait)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Correct a reporting release" }));
  const rows = (await screen.findAllByRole("button", { name: "Correct this release" })).map((button) => button.closest("li")!.textContent);
  expect(rows.map((row) => row!.split(" · Revision")[0])).toEqual([
    "Latest release · Rate · November 2026 · Released 2026-12-01", "Rate · October 2026 · Released 2026-12-01", "Rate · September 2026 · Released 2026-11-01"]);
});

const latestRelease = { ...templateFeed.data, value: 111, period: { ...templateFeed.data.period, label: "November 2026" }, releasedOn: "2026-12-01", verifiedOn: "2026-12-02",
  nextReleaseOn: "2027-01-05", changeKind: "new_release", changeNote: "", reuse: { ...templateFeed.data.reuse, exports: "denied" } };
const earlierRelease = { ...latestRelease, value: 42, period: { ...latestRelease.period, label: "October 2026" }, releasedOn: "2026-11-01", verifiedOn: "2026-11-02",
  nextReleaseOn: "2026-12-01", reuse: { ...latestRelease.reuse, exports: "allowed" } };
function openReleases(state = "approved", workingRelease: object = latestRelease) {
  const dataset = { id: "rates", title: "Electricity rates", workingRelease, workingReleaseId: "b", approvedReleaseId: "b", version: 6, state,
    archived: false, canEdit: true, canApprove: true };
  mocks.post.mockImplementation(async (_name, _token, body) => {
    if (body.action === "releases") return { releases: [
      { id: "a", label: "Rate", period: earlierRelease.period, releasedOn: "2026-11-01", approvedRevision: 1 },
      { id: "b", label: "Rate", period: latestRelease.period, releasedOn: "2026-12-01", approvedRevision: 3 }], hasMore: false };
    if (body.action === "release") return { release: body.revision === 2 ? { ...latestRelease, value: 77 } : body.releaseId === "a" ? earlierRelease : latestRelease };
    if (body.action === "save") return { dataset: { ...dataset, version: 7, state: "draft", workingRelease: body.release, workingReleaseId: body.releaseId } };
    return { dataset, useCount: 1, affectedUseCount: 1, uses: [] };
  });
  render(<RouterProvider router={createMemoryRouter([{ path: "*", element: <ConnectedDatasetLibrary principal={publisher} /> }], {
    initialEntries: ["/content/library?panel=datasets&dataset=rates"] })} />);
}
const changedRows = () => within(screen.getByRole("region", { name: "Changed values" })).getAllByRole("row").slice(1)
  .map((row) => [...row.children].map((cell) => cell.textContent));

it("puts an earlier release back as a correction of the latest one and shows what changes", async () => {
  openReleases();
  fireEvent.click(await screen.findByRole("button", { name: "Correct a reporting release" }));
  expect((await screen.findAllByRole("button", { name: "Put this version back" }))).toHaveLength(1);
  const button = screen.getByRole("button", { name: "Put this version back" });
  expect(button).toHaveAccessibleDescription(/October 2026/);
  fireEvent.click(button);
  await screen.findByRole("columnheader", { name: "Approved now" });
  expect(changedRows().map(([field]) => field)).toEqual(["Value", "Reporting period", "Released on", "Verified on"]);
  expect(changedRows()[1]).toEqual(["Reporting period", "November 2026", "October 2026"]);
  expect(actions()).not.toContain("save");
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(actions()).toContain("save"));
  const saved = mocks.post.mock.calls.find(([, , body]) => body.action === "save")![2];
  expect(saved).toMatchObject({ releaseId: "b", release: { value: 42, changeKind: "correction", nextReleaseOn: "2027-01-05",
    changeNote: "The numbers for October 2026, released on 2026-11-01, are back.", reuse: { exports: "denied" } } });
  expect(await screen.findByRole("button", { name: /^Approve correction/ })).toBeEnabled();
  expect(changedRows()).toHaveLength(4);
});

it("puts the numbers from before the last correction back", async () => {
  openReleases();
  fireEvent.click(await screen.findByRole("button", { name: "Correct a reporting release" }));
  fireEvent.click(await screen.findByRole("button", { name: "Put revision 2 back" }));
  await screen.findByRole("columnheader", { name: "Approved now" });
  expect(changedRows().map(([field]) => field)).toEqual(["Value"]);
  expect(mocks.post.mock.calls.map(([, , body]) => body)).toContainEqual({ action: "release", id: "rates", releaseId: "b", revision: 2 });
});

it("shows an approver what a saved correction changes, and hides the table for a new release", async () => {
  openReleases("review", { ...latestRelease, value: 5, changeKind: "correction", changeNote: "Typing error." });
  await screen.findByRole("columnheader", { name: "Approved now" });
  expect(changedRows().map(([field]) => field)).toEqual(["Value"]);
  cleanup();
  openReleases("review", { ...latestRelease, value: 5 });
  expect(await screen.findByLabelText("Dataset title")).toBeVisible();
  expect(screen.queryByRole("region", { name: "Changed values" })).toBeNull();
});

it("forgets the last file when the next release of a table starts", async () => {
  let record = { id: "tax", title: "Tax", workingRelease: { ...datasetTable(), rows: [], groups: undefined, total: undefined }, workingReleaseId: "r1", approvedReleaseId: null as string | null,
    version: 1, state: "draft", archived: false, canEdit: true, canApprove: true };
  mocks.post.mockImplementation(async (_name, _token, body) => {
    if (body.action === "release") return { release: record.workingRelease };
    if (body.action === "save") record = { ...record, workingRelease: JSON.parse(JSON.stringify(body.release)), version: record.version + 1 };
    if (body.action === "approve") record = { ...record, state: "approved", approvedReleaseId: "r1", version: record.version + 1 };
    return { dataset: record, useCount: 0, affectedUseCount: 0, uses: [] };
  });
  render(<RouterProvider router={createMemoryRouter([{ path: "*", element: <ConnectedDatasetLibrary principal={publisher} /> }], {
    initialEntries: ["/content/library?panel=datasets&dataset=tax"] })} />);
  await screen.findByLabelText("Table title");
  const file = new File([TOWN_CSV], "towns.csv");
  Object.defineProperty(file, "text", { value: async () => TOWN_CSV });
  fireEvent.change(screen.getByLabelText("Choose a CSV file", { selector: "input" }), { target: { files: [file] } });
  expect(await screen.findByRole("button", { name: "Read the rows" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  fireEvent.click(await screen.findByRole("button", { name: "Approve release" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Start next reporting release" })).toBeEnabled());
  expect(screen.getByText("This table is ready for a lookup on a page. No page shows it yet.")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Start next reporting release" }));
  expect(await screen.findByText("The table has no rows.")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Read the rows" })).toBeNull();
  expect(screen.getByText("The changes show here after you choose a file.")).toBeInTheDocument();
});

it("holds a save while a table file is read", async () => {
  const record = { id: "tax", title: "Tax", workingRelease: { ...datasetTable(), rows: [], groups: undefined, total: undefined }, workingReleaseId: "r1", approvedReleaseId: null,
    version: 1, state: "draft", archived: false, canEdit: true, canApprove: true };
  mocks.post.mockImplementation(async () => ({ dataset: record, useCount: 0, affectedUseCount: 0, uses: [] }));
  render(<RouterProvider router={createMemoryRouter([{ path: "*", element: <ConnectedDatasetLibrary principal={publisher} /> }], {
    initialEntries: ["/content/library?panel=datasets&dataset=tax"] })} />);
  fireEvent.change(await screen.findByLabelText("Table title"), { target: { value: "Tax by town" } });
  let finish: (text: string) => void = () => {};
  const file = new File([""], "towns.csv");
  Object.defineProperty(file, "text", { value: () => new Promise<string>((resolve) => (finish = resolve)) });
  await waitFor(() => expect(screen.getByRole("button", { name: "Save draft" })).toBeEnabled());
  fireEvent.change(screen.getByLabelText("Choose a CSV file", { selector: "input" }), { target: { files: [file] } });
  expect(screen.getByRole("button", { name: "Save draft" })).toBeDisabled();
  await new Promise((resolve) => setTimeout(resolve));
  finish(TOWN_CSV);
  await waitFor(() => expect(screen.getByRole("button", { name: "Save draft" })).toBeEnabled());
  expect(screen.getByText(/^The table has 3 rows/)).toBeInTheDocument();
});

it("lets a person who cannot edit a table try to read the approved release again", async () => {
  let reads = 0;
  const record = { id: "tax", title: "Tax", workingRelease: datasetTable(), workingReleaseId: "r2", approvedReleaseId: "r1",
    version: 3, state: "draft", archived: false, canEdit: false, canApprove: false };
  mocks.post.mockImplementation(async (_name, _token, body) => {
    if (body.action !== "release") return { dataset: record, useCount: 0, affectedUseCount: 0, uses: [] };
    reads += 1;
    if (reads === 1) throw new Error("No answer.");
    return { release: datasetTable() };
  });
  render(<RouterProvider router={createMemoryRouter([{ path: "*", element: <ConnectedDatasetLibrary principal={publisher} /> }], {
    initialEntries: ["/content/library?panel=datasets&dataset=tax"] })} />);
  await waitFor(() => expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled());
  expect(screen.getByLabelText("Table title")).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("The rows and columns are the same.")).toBeInTheDocument();
});

const refused = TOWN_CSV.replace("Average Value", "Mean value");
const columnless = { ...emptyDatasetTableRelease(), label: "Tax" };
it.each([
  ["the file fills the table", TOWN_CSV, "saved", false, {}],
  ["the file is refused", refused, "failed", false, {}],
  ["the file is refused before the answer", refused, "failed", true, {}],
  ["the columns are not chosen yet", TOWN_CSV, "failed", true, columnless],
])("waits for a table file before a save made to leave: %s", async (_name, csv, outcome, early, changes) => {
  const record = { id: "tax", title: "Tax", workingRelease: { ...datasetTable(), rows: [], groups: undefined, total: undefined, ...changes }, workingReleaseId: "r1", approvedReleaseId: null,
    version: 1, state: "draft", archived: false, canEdit: true, canApprove: true };
  mocks.post.mockImplementation(async () => ({ dataset: record, useCount: 0, affectedUseCount: 0, uses: [] }));
  let guard!: ReturnType<typeof useContentQuickEditGuard>;
  const Guard = () => ((guard = useContentQuickEditGuard()), null);
  render(<RouterProvider router={createMemoryRouter([{ path: "*", element: (
    <ContentQuickActionsBoundary value={null}><Guard /><ConnectedDatasetLibrary principal={publisher} /></ContentQuickActionsBoundary>
  ) }], { initialEntries: ["/content/library?panel=datasets&dataset=tax"] })} />);
  await waitFor(() => expect(screen.getByLabelText("Table title")).toBeEnabled());
  let finish: (text: string) => void = () => {};
  const file = new File([""], "towns.csv");
  Object.defineProperty(file, "text", { value: () => new Promise<string>((resolve) => (finish = resolve)) });
  expect(guard.dirty).toBe(false);
  fireEvent.change(screen.getByLabelText("Choose a CSV file", { selector: "input" }), { target: { files: [file] } });
  expect(guard.dirty).toBe(true);
  await new Promise((resolve) => setTimeout(resolve));
  if (early) {
    await act(async () => finish(csv));
    expect(guard.dirty).toBe(true);
  }
  const left = guard.save();
  await new Promise((resolve) => setTimeout(resolve));
  expect(actions()).not.toContain("save");
  if (!early) finish(csv);
  expect(await left).toEqual({ status: outcome });
  if (outcome === "failed") {
    // The file still waits, so the next try must not leave without it.
    await waitFor(() => expect(guard.dirty).toBe(true));
    await act(async () => expect(await guard.save()).toEqual({ status: "failed" }));
    expect(guard.dirty).toBe(true);
  }
  const saves = mocks.post.mock.calls.filter(([, , body]) => body.action === "save");
  expect(saves.map(([, , body]) => body.release.rows.length)).toEqual(outcome === "saved" ? [3] : []);
});

it("keeps the owner as it is while a table file waits", async () => {
  const record = { id: "tax", title: "Tax", ownerUid: "a", workingRelease: { ...datasetTable(), rows: [], groups: undefined, total: undefined }, workingReleaseId: "r1", approvedReleaseId: null,
    version: 1, state: "draft", archived: false, canEdit: true, canApprove: true, canAssign: true };
  mocks.post.mockImplementation(async (_name, _token, body) =>
    body.action === "owners" ? { owners: [{ uid: "a", name: "Ann" }, { uid: "b", name: "Bo" }], nextCursor: null } : { dataset: record, useCount: 0, affectedUseCount: 0, uses: [] });
  render(<RouterProvider router={createMemoryRouter([{ path: "*", element: <ConnectedDatasetLibrary principal={publisher} /> }], {
    initialEntries: ["/content/library?panel=datasets&dataset=tax"] })} />);
  await waitFor(() => expect(screen.getByRole("button", { name: "Change owner" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Change owner" }));
  const assign = await screen.findByRole("button", { name: "Assign owner" });
  fireEvent.change(screen.getByRole("option", { name: "Bo" }).closest("select")!, { target: { value: "b" } });
  await waitFor(() => expect(assign).toBeEnabled());
  let finish: (text: string) => void = () => {};
  const file = new File([""], "towns.csv");
  Object.defineProperty(file, "text", { value: () => new Promise<string>((resolve) => (finish = resolve)) });
  fireEvent.change(screen.getByLabelText("Choose a CSV file", { selector: "input" }), { target: { files: [file] } });
  expect(assign).toBeDisabled();
  await new Promise((resolve) => setTimeout(resolve));
  await act(async () => finish(TOWN_CSV));
  expect(await screen.findByText(/^The table has 3 rows/)).toBeInTheDocument();
  expect(assign).toBeDisabled();
});
