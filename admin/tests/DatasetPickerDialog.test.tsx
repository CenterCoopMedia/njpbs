import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DatasetPickerDialog, type DataFigureDatasetApi } from "../src/components/DatasetPickerDialog";
// @ts-expect-error The shared fixture is plain JavaScript.
import { datasetRelease } from "../../tests/fixtures/dataset-release.js";

afterEach(cleanup);
const summary = { id: "rate", title: "Employment rate", state: "draft", ownerName: "Example", approvedReleaseId: null, archived: false, canApprove: true };
const projection = {
  datasetId: "rate", releaseId: "release-1", revision: 1, digest: "a".repeat(64), approvedAt: "2026-12-23T14:00:00.000Z",
  release: { ...datasetRelease(), reuse: { display: "unknown", exports: "denied", note: "Example agency" } },
};
function setup(record: object = {}, release: object = {}) {
  const api = {
    list: vi.fn().mockResolvedValue({ datasets: [{ ...summary, ...record }], nextCursor: null }),
    get: vi.fn().mockResolvedValue({ dataset: { ...summary, version: 3, workingRelease: { ...datasetRelease(), ...release } }, useCount: 0 }),
    transition: vi.fn().mockResolvedValue({ dataset: { ...summary, state: "approved", approvedReleaseId: "release-1" } }),
    figure: vi.fn().mockResolvedValue(projection),
  };
  const onChoose = vi.fn();
  const onClose = vi.fn();
  render(<DatasetPickerDialog api={api as unknown as DataFigureDatasetApi} open onChoose={onChoose} onClose={onClose} />);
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
