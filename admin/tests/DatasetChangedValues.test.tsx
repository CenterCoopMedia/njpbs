import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
// @ts-expect-error The shared fixture is plain JavaScript.
import { datasetRelease } from "../../tests/fixtures/dataset-release.js";
import { DatasetChangedValues } from "../src/components/DatasetChangedValues";

it("shows every change on request and keeps the focus on the button", () => {
  const points = (value: number) => Array.from({ length: 20 }, (_, index) => ({ period: `2026-01-${String(index + 1).padStart(2, "0")}`, value }));
  render(<DatasetChangedValues approved={{ ...datasetRelease(), points: points(1) }} release={{ ...datasetRelease(), points: points(2) }} busy={false} onRetry={() => {}} />);
  expect(screen.getAllByRole("row")).toHaveLength(13);
  const button = screen.getByRole("button", { name: "Show all 20 changes" });
  button.focus();
  fireEvent.click(button);
  expect(screen.getAllByRole("row")).toHaveLength(21);
  expect(screen.getByRole("button", { name: "Show the first 12 changes" })).toHaveFocus();
});

it("keeps the focus in the section when the approved version arrives after a retry", () => {
  const view = (approved: ReturnType<typeof datasetRelease> | null) => <DatasetChangedValues approved={approved} release={datasetRelease()} busy={false} onRetry={() => {}} />;
  const { rerender } = render(view(null));
  const button = screen.getByRole("button", { name: "Try again" });
  button.focus();
  fireEvent.click(button);
  rerender(view(datasetRelease()));
  expect(screen.getByRole("heading", { name: "Changed values" })).toHaveFocus();
});
