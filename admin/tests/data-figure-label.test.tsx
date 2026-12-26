import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BlockEditor } from "../src/components/BlockEditor";
import { InlineDataFigure } from "../src/components/InlineDataFigure";
import { EditorReadOnlyBoundary } from "../src/components/EditorReadOnlyBoundary";
import { EditorWorkspaceViewProvider } from "../src/context/EditorWorkspaceView";
import { outlineSummary } from "../src/lib/content-outline";
import type { DatasetApi } from "../src/lib/datasets";
import type { AdminBlock } from "../src/lib/block-factory";
import type { DatasetPublicProjection } from "../../packages/content-core/src/data-figure";
import { publicTableRelease } from "../../packages/content-core/src/datasets";
// @ts-expect-error The shared fixture is plain JavaScript.
import { datasetTable } from "../../tests/fixtures/dataset-table.js";

const { figure, getIdToken } = vi.hoisted(() => ({ figure: vi.fn(), getIdToken: async () => "fixture-token" }));
vi.mock("../src/lib/datasets", async importOriginal => ({
  ...await importOriginal<typeof import("../src/lib/datasets")>(), datasetApi: () => ({ figure }),
}));
vi.mock("../src/lib/plugins", async importOriginal => ({
  ...await importOriginal<typeof import("../src/lib/plugins")>(), pluginApi: () => ({ embeds: async () => [] }),
}));
vi.mock("../src/routes/ShellContext", async importOriginal => ({
  ...await importOriginal<typeof import("../src/routes/ShellContext")>(), useOptionalShell: () => ({ getIdToken }),
}));
const id = "5304fee0598a1cf13c76c8c173e148e5";
const title = "New Jersey minimum hourly wage";
const block: AdminBlock = { id: "wage-figure", type: "data_figure", order: 0, visible: true,
  data: { datasetId: id, version: { mode: "pinned", releaseId: "wage-2026" }, display: "expanded" } };
const projection: DatasetPublicProjection = {
  datasetId: id, releaseId: "wage-2026", revision: 1, digest: "a".repeat(64), approvedAt: "2026-10-20T14:00:00.000Z",
  release: { label: title, unit: "usd_hour", value: 15.92,
    period: { start: "2026-01-01", end: "2026-12-31", label: "2026" },
    geography: { level: "state", code: "NJ", label: "New Jersey" }, adjustment: "not_applicable",
    points: [{ period: "2020-01-01", value: 11 }, { period: "2026-01-01", value: 15.92 }],
    chartText: "The annual rate rises from $11 to $15.92 per hour.", methodNote: "Synthetic annual fixture.", comparators: [],
    source: { publisher: "Example labor agency", title: "Wages", url: "https://example.test/wages" },
    releasedOn: "2026-10-15", verifiedOn: "2026-10-16", changeKind: "new_release", changeNote: "",
    reuse: { display: "allowed", exports: "denied", note: "" } },
};
beforeEach(() => { figure.mockReset().mockResolvedValue(structuredClone(projection)); });
afterEach(cleanup);

it.each(["page", "post"] as const)("names the %s card, edit control and actions with the approved dataset title", async kind => {
  const { container } = render(<EditorWorkspaceViewProvider kind={kind}>
    <BlockEditor section="post" initialBlocks={[structuredClone(block)]} allowIncomplete />
  </EditorWorkspaceViewProvider>);
  const edit = screen.getByRole("button", { name: "Edit Data figure 1" });
  fireEvent.click(edit);
  await screen.findByRole("button", { name: `Edit ${title} 1` });
  expect(screen.getByRole("button", { name: `${title} 1 actions` })).toBeInTheDocument();
  expect(container.querySelector(".block-card-kind")).toHaveTextContent(title);
  expect(container.querySelector(".block-preview")).toHaveTextContent(title);
  expect(container.textContent).not.toContain(id);
  expect(figure).toHaveBeenCalledTimes(1);
});

it.each(["page", "post"] as const)("keeps the empty %s figure's controls named for the figure", kind => {
  const empty = { ...structuredClone(block), data: { datasetId: "", version: { mode: "pinned", releaseId: "" }, display: "expanded" } };
  const { container } = render(<EditorWorkspaceViewProvider kind={kind}>
    <BlockEditor section="post" initialBlocks={[empty]} allowIncomplete />
  </EditorWorkspaceViewProvider>);
  expect(screen.getByRole("button", { name: "Edit Data figure 1" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Data figure 1 actions" })).toBeInTheDocument();
  expect(container.querySelector(".block-card-kind")).toHaveTextContent("Data figure");
  expect(screen.queryByRole("button", { name: /Edit Choose/ })).not.toBeInTheDocument();
  expect(figure).not.toHaveBeenCalled();
});

it("distinguishes repeated figures before and after their dataset titles load", async () => {
  render(<EditorWorkspaceViewProvider kind="post">
    <BlockEditor section="post" initialBlocks={[structuredClone(block), { ...structuredClone(block), id: "another-wage-figure", order: 1 }]} allowIncomplete />
  </EditorWorkspaceViewProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Edit Data figure 2" }));
  await screen.findByRole("button", { name: `Edit ${title} 2` });
  fireEvent.click(screen.getByRole("button", { name: "Edit Data figure 1" }));
  await screen.findByRole("button", { name: `Edit ${title} 1` });
  expect(screen.getByRole("button", { name: `${title} 1 actions` })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: `${title} 2 actions` })).toBeInTheDocument();
  expect(figure).toHaveBeenCalledTimes(2);
});

it("clears the title for changed or mismatched releases without changing saved block data", async () => {
  const onResolvedLabel = vi.fn();
  const onChange = vi.fn();
  const view = (value: AdminBlock) => <InlineDataFigure block={value} onChange={onChange} onResolvedLabel={onResolvedLabel} />;
  const rendered = render(view(block));
  await waitFor(() => expect(onResolvedLabel).toHaveBeenLastCalledWith(title));
  let resolve!: (value: DatasetPublicProjection) => void;
  figure.mockReturnValueOnce(new Promise<DatasetPublicProjection>(done => { resolve = done; }));
  const next = { ...block, data: { ...block.data, version: { mode: "pinned", releaseId: "wage-2025" } } };
  rendered.rerender(view(next));
  await waitFor(() => expect(onResolvedLabel).toHaveBeenLastCalledWith(null));
  expect(screen.queryByText(title)).not.toBeInTheDocument();
  await act(async () => resolve(projection)); // Old release must not name a new selection.
  expect(onResolvedLabel).toHaveBeenLastCalledWith(null);
  expect(await screen.findByRole("alert")).toHaveTextContent("did not match");
  expect(onChange).not.toHaveBeenCalled();
  expect(block.data).toEqual({ datasetId: id, version: { mode: "pinned", releaseId: "wage-2026" }, display: "expanded" });
});

it("keeps opaque pointers out of unresolved outline summaries", () => {
  expect(outlineSummary(block)).toBe("Data figure");
  expect(outlineSummary({ ...block, data: { ...block.data, datasetId: "" } })).toBe("Choose a dataset");
});

it("keeps keyboard focus on a read-only figure's retry while the dataset reloads", async () => {
  figure.mockReset().mockRejectedValueOnce(new Error("Dataset service unavailable")).mockRejectedValueOnce(new Error("Dataset service unavailable"))
    .mockResolvedValue(structuredClone(projection));
  render(<EditorReadOnlyBoundary readOnly><InlineDataFigure block={structuredClone(block)} onChange={vi.fn()} readOnly /></EditorReadOnlyBoundary>);
  const retry = await screen.findByRole("button", { name: "Try again" });
  retry.focus();
  fireEvent.click(retry);
  // The load fails again: focus returns to the new Try again button.
  await waitFor(() => expect(screen.getByRole("button", { name: "Try again" })).toHaveFocus());
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  // The load succeeds: focus lands on the figure.
  await waitFor(() => expect(screen.getByRole("region", { name: "Data figure" })).toHaveFocus());
  expect(figure).toHaveBeenCalledTimes(3);
});

const latest = { mode: "latestApproved" };
it.each([
  ["a new figure starts with the latest approved release", { datasetId: "", version: latest }, latest],
  ["an empty figure saved with the old default does too", { datasetId: "", version: { mode: "pinned", releaseId: "" } }, latest],
  ["a figure that follows the latest release still does", { datasetId: "other-dataset", version: latest }, latest],
  ["a figure that keeps one release still does", { datasetId: "other-dataset", version: { mode: "pinned", releaseId: "other-1" } }, { mode: "pinned", releaseId: "wage-2026" }],
])("%s after a dataset is chosen", async (_name, saved, expected) => {
  const other = { ...structuredClone(projection), datasetId: "other-dataset", releaseId: "other-1" };
  figure.mockImplementation(async ({ id: wanted }: { id: string }) => structuredClone(wanted === id ? projection : other));
  const list = vi.fn().mockResolvedValue({ datasets: [{ id, title, state: "approved", ownerName: "Example", approvedReleaseId: "wage-2026" }], nextCursor: null });
  const api = { figure, list } as unknown as DatasetApi;
  const onChange = vi.fn();
  const view = (data: AdminBlock["data"]) => <InlineDataFigure api={api} block={{ ...block, data }} onChange={onChange} />;
  const rendered = render(view({ ...saved, display: "compact" }));
  fireEvent.click(await screen.findByRole("button", { name: /^(Choose|Change|Replace).*dataset$/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Review values" }));
  fireEvent.click(await screen.findByRole("button", { name: "Use this approved dataset" }));
  expect(onChange).toHaveBeenCalledExactlyOnceWith({ datasetId: id, version: expected, display: "compact" }, true);
  // The values just reviewed are shown at once, without a second request.
  const requests = figure.mock.calls.length;
  rendered.rerender(view(onChange.mock.lastCall?.[0]));
  expect(screen.getByRole("radio", { name: expected.mode === "pinned" ? "Keep this reporting release" : "Use the latest approved release" })).toBeChecked();
  expect(figure).toHaveBeenCalledTimes(requests);
});

it("keeps More options closed for a standard figure and shows each choice in the preview", async () => {
  function Harness() {
    const [value, setValue] = useState(structuredClone(block));
    return <InlineDataFigure block={value} onChange={data => { saved = data; setValue(current => ({ ...current, data })); }} />;
  }
  let saved: Record<string, unknown> = block.data;
  const { container } = render(<Harness />);
  const summary = await screen.findByText("More options");
  expect(summary.closest("details")).not.toHaveAttribute("open");
  summary.closest("details")!.open = true;
  const preview = () => container.querySelector(".dataset-figure-preview")!;
  expect(preview().querySelector(".cms-data-figure__numbers")).not.toBeNull();
  fireEvent.change(screen.getByLabelText("Show"), { target: { value: "number" } });
  expect(preview().querySelector(".cms-data-figure__numbers")).toBeNull();
  expect(screen.getByRole("radio", { name: "Compact" })).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Heading"), { target: { value: "What you earn" } });
  fireEvent.change(screen.getByLabelText("Introduction"), { target: { value: "One hour of work." } });
  fireEvent.click(screen.getByRole("checkbox", { name: "Method note" }));
  expect(preview().querySelector("h2")).toHaveTextContent("What you earn");
  expect(preview()).toHaveTextContent("One hour of work.");
  expect(preview()).not.toHaveTextContent("Synthetic annual fixture.");
  expect(saved).toEqual({ ...block.data, options: { only: "number", heading: "What you earn", introduction: "One hour of work.", method: false } });
  // The other choices of the figure keep the options.
  fireEvent.click(screen.getByRole("radio", { name: "Use the latest approved release" }));
  await waitFor(() => expect(screen.getByLabelText("Heading")).toHaveValue("What you earn"));
  expect(saved).toMatchObject({ version: { mode: "latestApproved" }, options: { heading: "What you earn" } });
  // Back to the standard form leaves no field.
  fireEvent.change(screen.getByLabelText("Show"), { target: { value: "" } });
  for (const name of ["Heading", "Introduction"]) fireEvent.change(screen.getByLabelText(name), { target: { value: "" } });
  fireEvent.click(screen.getByRole("checkbox", { name: "Method note" }));
  expect(saved).not.toHaveProperty("options");
});

const table = publicTableRelease({ datasetId: id, releaseId: "wage-2026", revision: 1, digest: "a".repeat(64),
  approvedAt: "2026-10-20T14:00:00.000Z", release: datasetTable() });

it("shows a table with a search that works in the preview, and only the choices that change it", async () => {
  figure.mockResolvedValue(structuredClone(table));
  const onChange = vi.fn();
  const onResolvedLabel = vi.fn();
  const { container } = render(<InlineDataFigure block={structuredClone(block)} onChange={onChange} onResolvedLabel={onResolvedLabel} />);
  expect(await screen.findByText("Table with 3 rows")).toBeInTheDocument();
  expect(onResolvedLabel).toHaveBeenLastCalledWith("Synthetic tax by town");
  expect(screen.queryByRole("radio", { name: "Compact" })).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Show")).not.toBeInTheDocument();
  expect(screen.queryByRole("checkbox", { name: "Categories" })).not.toBeInTheDocument();
  expect(screen.getByRole("checkbox", { name: "Method note" })).toBeChecked();
  const address = location.href;
  fireEvent.input(screen.getByLabelText("Find your town"), { target: { value: "Absecon City, Atlantic County" } });
  expect(container.querySelector(".table-lookup__card caption")).toHaveTextContent("Absecon City, Atlantic County");
  expect(container.querySelector(".table-lookup__card")).toHaveTextContent("$6,048");
  // The search of the preview changes neither the block nor the address of Boardwalk.
  expect(onChange).not.toHaveBeenCalled();
  expect(location.href).toBe(address);
});

it("keeps the search of the preview inside a Post's form, also after a change of the block", async () => {
  figure.mockResolvedValue(structuredClone(table));
  const save = vi.fn((event: Event) => event.preventDefault());
  const draw = (heading: string) => <form onSubmit={event => save(event.nativeEvent)}>
    <InlineDataFigure block={{ ...block, data: { ...block.data, options: { heading } } }} onChange={vi.fn()} />
  </form>;
  const { container, rerender } = render(draw("Find your bill"));
  await screen.findByText("Table with 3 rows");
  rerender(draw("Find your tax bill"));
  expect(container.querySelector(".table-lookup h2")).toHaveTextContent("Find your tax bill");
  fireEvent.input(screen.getByLabelText("Find your town"), { target: { value: "absecon" } });
  fireEvent.click(screen.getByRole("button", { name: "Show" }));
  expect(container.querySelector(".table-lookup__card caption")).toHaveTextContent("Absecon City, Atlantic County");
  expect(save).not.toHaveBeenCalled();
});

it("lets a person who cannot edit search the preview", async () => {
  figure.mockResolvedValue(structuredClone(table));
  const { container } = render(<EditorReadOnlyBoundary readOnly><InlineDataFigure readOnly block={structuredClone(block)} onChange={vi.fn()} /></EditorReadOnlyBoundary>);
  await screen.findByText("Table with 3 rows");
  const search = screen.getByLabelText("Find your town");
  expect(search).not.toHaveAttribute("readonly");
  expect(fireEvent(search, new InputEvent("beforeinput", { bubbles: true, cancelable: true }))).toBe(true);
  fireEvent.input(search, { target: { value: "absecon" } });
  fireEvent.click(screen.getByRole("button", { name: "Show" }));
  expect(container.querySelector(".table-lookup__card caption")).toHaveTextContent("Absecon City, Atlantic County");
  expect(screen.getByRole("checkbox", { name: "Method note" })).toHaveAttribute("aria-disabled", "true");
});

it("lets a data figure choose a table, but not a step of a story", async () => {
  figure.mockResolvedValue(structuredClone(table));
  const list = vi.fn().mockResolvedValue({ datasets: [{ id, title: "Tax by town", kind: "table", state: "approved", ownerName: "Example", approvedReleaseId: "wage-2026" }], nextCursor: null });
  const api = { figure, list } as unknown as DatasetApi;
  const onChange = vi.fn();
  const empty = { ...block, data: { datasetId: "", version: { mode: "latestApproved" }, display: "expanded" } };
  render(<InlineDataFigure api={api} block={empty} onChange={onChange} />);
  fireEvent.click(await screen.findByRole("button", { name: "Choose dataset" }));
  fireEvent.click(await screen.findByRole("button", { name: "Review values" }));
  expect(await screen.findByText("Table with 3 rows")).toBeInTheDocument();
  expect(screen.getByText("Numbers for each row: Average tax, Average value.")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Use this approved dataset" }));
  expect(onChange).toHaveBeenCalledExactlyOnceWith({ datasetId: id, version: latest, display: "expanded" }, true);
  cleanup();
  render(<InlineDataFigure api={api} tables={false} block={empty} onChange={onChange} />);
  fireEvent.click(await screen.findByRole("button", { name: "Choose dataset" }));
  expect(await screen.findByText("Table. A step of a story shows one measure.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Review values" })).toBeDisabled();
});

it("opens More options on a figure that has a choice", async () => {
  render(<InlineDataFigure block={{ ...block, data: { ...block.data, options: { downloads: false } } }} onChange={vi.fn()} />);
  expect((await screen.findByText("More options")).closest("details")).toHaveAttribute("open");
  expect(screen.getByRole("checkbox", { name: "Download line" })).not.toBeChecked();
});
