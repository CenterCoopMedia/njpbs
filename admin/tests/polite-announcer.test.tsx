import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { InlineMessage } from "../src/components/ui/Primitives";
import { politeAnnouncer } from "../src/lib/polite-announcer";
import { spoken } from "./helpers/announcement";

describe("polite announcer (#720)", () => {
  it("announces a success that mounts with its result through a region that already existed", () => {
    const region = politeAnnouncer();
    expect(region).toHaveAttribute("aria-live", "polite");
    expect(spoken()).toBe("");

    render(<InlineMessage tone="success" title="Saved">Draft saved.</InlineMessage>);

    expect(politeAnnouncer()).toBe(region);
    expect(spoken()).toBe("Saved Draft saved.");
    expect(screen.getByText("Draft saved.").closest(".inline-message")).not.toHaveAttribute("role");
  });

  it("announces a repeated result again and does not repeat it on an unchanged render", () => {
    const first = render(<InlineMessage tone="warning">Check the slug.</InlineMessage>);
    const firstAnnouncement = politeAnnouncer().firstChild;
    first.rerender(<InlineMessage tone="warning">Check the slug.</InlineMessage>);
    expect(politeAnnouncer().firstChild).toBe(firstAnnouncement);
    first.unmount();

    render(<InlineMessage tone="warning">Check the slug.</InlineMessage>);
    expect(spoken()).toBe("Check the slug.");
    expect(politeAnnouncer().firstChild).not.toBe(firstAnnouncement);
  });

  it("announces changed text and withdraws it when the message leaves", () => {
    const view = render(<InlineMessage tone="success">Uploading.</InlineMessage>);
    view.rerender(<InlineMessage tone="success">Upload finished.</InlineMessage>);
    expect(spoken()).toBe("Upload finished.");
    view.unmount();
    expect(spoken()).toBe("");
  });

  it("keeps errors on their own alert and info messages silent", () => {
    render(
      <>
        <InlineMessage tone="error">Save failed.</InlineMessage>
        <InlineMessage>Drafts stay private.</InlineMessage>
      </>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Save failed.");
    expect(spoken()).toBe("");
  });
});
