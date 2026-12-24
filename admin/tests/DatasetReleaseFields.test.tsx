import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { emptyDatasetRelease, type DatasetRelease } from "../../packages/content-core/src/datasets";
import { DatasetReleaseFields } from "../src/components/DatasetReleaseFields";

function Form({ onChange }: { onChange: (release: DatasetRelease) => void }) {
  const [release, setRelease] = useState(emptyDatasetRelease);
  return (
    <DatasetReleaseFields
      value={release}
      onChange={(next) => {
        setRelease(next);
        onChange(next);
      }}
    />
  );
}

vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    disconnect() {}
  },
);

it("leaves every new number empty until a person types it, and keeps a typed 0", () => {
  const onChange = vi.fn();
  render(<Form onChange={onChange} />);
  expect(screen.getByLabelText("Value")).toHaveValue(null);

  fireEvent.click(screen.getByRole("button", { name: "Add observation" }));
  expect(screen.getByLabelText("Observation 1 value")).toHaveValue(null);
  fireEvent.click(screen.getByText(/^Reviewed comparisons/));
  fireEvent.click(screen.getByRole("button", { name: "Add reviewed comparison" }));
  expect(screen.getByLabelText("Comparison value")).toHaveValue(null);

  fireEvent.change(screen.getByLabelText("Value"), { target: { value: "0" } });
  expect(onChange.mock.lastCall![0].value).toBe(0);
});
