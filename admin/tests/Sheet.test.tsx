import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { Sheet } from "../src/components/ui/Sheet";

function Draft() {
  const [value, setValue] = useState("");
  return <input aria-label="Draft" value={value} onChange={(event) => setValue(event.target.value)} />;
}

function Harness({ inline, open = true, onClose = () => {} }: { inline: boolean; open?: boolean; onClose?: () => void }) {
  return (
    <Sheet inline={inline} open={open} title="Clip" snap="half" onSnapChange={() => {}} onClose={onClose}>
      <Draft />
    </Sheet>
  );
}

describe("Sheet", () => {
  it("keeps unsaved child state when switching between inline and sheet", () => {
    const { rerender } = render(<Harness inline />);
    fireEvent.change(screen.getByLabelText("Draft"), { target: { value: "unsaved words" } });
    rerender(<Harness inline={false} />);
    expect(screen.getByRole("dialog", { name: "Clip" })).toBeTruthy();
    expect((screen.getByLabelText("Draft") as HTMLInputElement).value).toBe("unsaved words");
    rerender(<Harness inline />);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect((screen.getByLabelText("Draft") as HTMLInputElement).value).toBe("unsaved words");
  });

  it("closes on Escape and resizes from the handle with the arrow keys", () => {
    const onClose = vi.fn();
    const onSnapChange = vi.fn();
    render(
      <Sheet open title="Details" snap="half" onSnapChange={onSnapChange} onClose={onClose}>
        <p>Body</p>
      </Sheet>,
    );
    const handle = screen.getByRole("button", { name: /Resize Details sheet/ });
    fireEvent.keyDown(handle, { key: "ArrowUp" });
    expect(onSnapChange).toHaveBeenLastCalledWith("full");
    fireEvent.keyDown(handle, { key: "Home" });
    expect(onSnapChange).toHaveBeenLastCalledWith("peek");
    fireEvent.keyDown(handle, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("stays mounted but hidden while closed", () => {
    render(<Harness inline={false} open={false} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByLabelText("Draft", { selector: "input" })).toBeTruthy();
  });
});
