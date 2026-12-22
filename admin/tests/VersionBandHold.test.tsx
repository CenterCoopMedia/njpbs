import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { VersionBandHold } from "../src/components/EditorSkeleton";
import { WorkspaceActionsProvider } from "../src/components/WorkspaceActions";

afterEach(cleanup);

const surface = { kind: "record", record: "sponsor", id: "sponsor-1" } as const;

describe("VersionBandHold", () => {
  it("holds the band in the workspace header while a record loads", () => {
    const header = document.createElement("div");
    document.body.append(header);
    render(
      <WorkspaceActionsProvider target={null} feedbackTarget={header}>
        <VersionBandHold surface={surface} />
      </WorkspaceActionsProvider>,
    );
    expect(header).toHaveTextContent("Working version");
    header.remove();
  });

  it("holds nothing without the header, where the band sits inside the editor", () => {
    const { container } = render(<VersionBandHold surface={surface} />);
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByText("Working version")).toBeNull();
  });
});
