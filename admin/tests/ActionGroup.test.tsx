import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ActionGroup, DangerZone } from "../src/components/ui/ActionGroup";

describe("ActionGroup", () => {
  it("names its actions by the visible heading", () => {
    render(
      <>
        <ActionGroup heading="Save changes">
          <button type="button">Save details</button>
        </ActionGroup>
        <DangerZone heading="Remove">
          <button type="button">Delete from library</button>
        </DangerZone>
      </>,
    );
    const save = screen.getByRole("region", { name: "Save changes" });
    expect(save).toContainElement(screen.getByRole("button", { name: "Save details" }));
    const remove = screen.getByRole("region", { name: "Remove" });
    expect(remove).toHaveClass("ui-danger-zone");
    expect(remove).toContainElement(screen.getByRole("button", { name: "Delete from library" }));
  });
});
