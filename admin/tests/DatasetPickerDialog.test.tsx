import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DatasetPickerDialog, type DataFigureDatasetApi } from "../src/components/DatasetPickerDialog";
// @ts-expect-error The shared fixture is plain JavaScript.
import { datasetRelease } from "../../tests/fixtures/dataset-release.js";
// @ts-expect-error The shared fixture is plain JavaScript.
import { datasetTable } from "../../tests/fixtures/dataset-table.js";

afterEach(cleanup);
const summary = { id: "rate", title: "Employment rate", state: "draft", ownerName: "Example", approvedReleaseId: null, archived: false, canApprove: true };
const projection = {
  datasetId: "rate", releaseId: "release-1", revision: 1, digest: "a".repeat(64), approvedAt: "2026-12-23T14:00:00.000Z",
  release: { ...datasetRelease(), reuse: { display: "unknown", exports: "denied", note: "Example agency" } },
};
function setup(record: object = {}, release: object = {}, tables = false) {
  const api = {
    list: vi.fn().mockResolvedValue({ datasets: [{ ...summary, ...record }], nextCursor: null }),
    get: vi.fn().mockResolvedValue({ dataset: { ...summary, version: 3, workingRelease: tables ? release : { ...datasetRelease(), ...release } }, useCount: 0 }),
    transition: vi.fn().mockResolvedValue({ dataset: { ...summary, state: "approved", approvedReleaseId: "release-1" } }),
    figure: vi.fn().mockResolvedValue(projection),
  };
  const onChoose = vi.fn();
  const onClose = vi.fn();
  render(<DatasetPickerDialog api={api as unknown as DataFigureDatasetApi} open tables={tables} onChoose={onChoose} onClose={onClose} />);
  return { api, onChoose, onClose };
}

it("approves exactly the reviewed draft version and uses it in one click", async () => {
  const { api, onChoose, onClose } = setup();
  fireEvent.click(await screen.findByRole("button", { name: "Review values" }));
  fireEvent.click(await screen.findByRole("button", { name: "Approve and use this dataset" }));
  await waitFor(() => expect(onChoose).toHaveBeenCalledExactlyOnceWith(projection));
  expect(api.transition).toHaveBeenCalledExactlyOnceWith({
    action: "approve", id: "rate", baseVersion: 3, expectedUseCount: 0, requestId: expect.any(String),
  });
  expect(api.figure).toHaveBeenCalledExactlyOnceWith({ id: "rate", version: { mode: "pinned", releaseId: "release-1" } });
  expect(onClose).toHaveBeenCalledOnce();
});

it("repeats a failed choice with the same request", async () => {
  const { api, onChoose } = setup();
  api.transition.mockRejectedValueOnce(new Error("Datasets are unavailable. Try again."));
  fireEvent.click(await screen.findByRole("button", { name: "Review values" }));
  fireEvent.click(await screen.findByRole("button", { name: "Approve and use this dataset" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Datasets are unavailable");
  expect(onChoose).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Approve and use this dataset" }));
  await waitFor(() => expect(onChoose).toHaveBeenCalledOnce());
  expect(api.transition.mock.calls[1]).toEqual(api.transition.mock.calls[0]);
});

it("names what an incomplete draft still needs before it can be used", async () => {
  const { api } = setup({}, { chartText: "" });
  fireEvent.click(await screen.findByRole("button", { name: "Review values" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("chartText");
  expect(screen.queryByRole("button", { name: "Approve and use this dataset" })).not.toBeInTheDocument();
  expect(api.transition).not.toHaveBeenCalled();
});

it("does not offer a draft that this person may not approve", async () => {
  setup({ canApprove: false });
  expect(await screen.findByRole("button", { name: "Review values" })).toBeDisabled();
  expect(screen.getByText("Draft. Its owner or a publisher can approve it.")).toBeInTheDocument();
});

it("shows the whole draft that the choice approves, and no list for an approved release", async () => {
  const breakdowns = [{ title: "County", rows: [{ label: "Essex", value: 49.4, marginOfError: 0.2 }] }];
  setup({}, { breakdowns });
  fireEvent.click(await screen.findByRole("button", { name: "Review values" }));
  const values = await screen.findByRole("region", { name: "Everything that readers can see" });
  expect(values).toHaveTextContent("County: Essex49.4% ± 0.2 percentage points");
  expect(values).toHaveTextContent("Observation 2026-08-31Missing: Not reported");
  expect(values).toHaveTextContent("Method noteSynthetic monthly observations.");
  cleanup();
  setup({ state: "approved", approvedReleaseId: "release-1" });
  fireEvent.click(await screen.findByRole("button", { name: "Review values" }));
  expect(await screen.findByRole("button", { name: "Use this approved dataset" })).toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "Everything that readers can see" })).toBeNull();
});

it("shows the values, places and groups a draft table will publish before approval", async () => {
  const { api } = setup({ kind: "table" }, { ...datasetTable(), total: { name: "Statewide total", values: [10569.58, 405153] } }, true);
  fireEvent.click(await screen.findByRole("button", { name: "Review values" }));
  const table = await screen.findByRole("table", { name: "Table values" });
  expect(within(table).getAllByRole("row").map((row) => row.textContent)).toEqual([
    "TownCountyAverage taxAverage value",
    "Absecon CityAtlantic$6,047.98$171,986",
    "Washington TownshipAtlantic$5,000Missing",
    "Washington TownshipWarren$10,168.73$247,444",
  ]);
  const values = screen.getByRole("region", { name: "Everything that readers can see" });
  expect(values).toHaveTextContent("Name of the totalStatewide total");
  expect(values).toHaveTextContent("Total, Average tax$10,569.58");
  expect(screen.getByRole("button", { name: "Approve and use this dataset" })).toBeVisible();
  expect(api.transition).not.toHaveBeenCalled();
});
