import { render, screen, waitFor } from "@testing-library/react";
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
    expect(spoken()).toBe("Saved. Draft saved.");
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

  it("keeps every result that arrives in the same render", () => {
    render(
      <>
        <InlineMessage tone="success">2 files uploaded.</InlineMessage>
        <InlineMessage tone="warning">1 file was already in the library.</InlineMessage>
      </>,
    );
    expect(spoken()).toBe("2 files uploaded. 1 file was already in the library.");
  });

  it("announces inside an open dialog through a region that exists before its text", async () => {
    render(
      <dialog open>
        <InlineMessage tone="success">Report filed.</InlineMessage>
      </dialog>,
    );
    const region = document.querySelector("dialog > [data-polite-announcer]");
    expect(region).not.toBeNull();
    expect(region).toBeEmptyDOMElement();
    expect(politeAnnouncer()).toBeEmptyDOMElement();
    await waitFor(() => expect(region?.textContent).toBe("Report filed."));
  });

  it("adds results that arrive together in a new dialog region in one later frame, in order", async () => {
    render(
      <dialog open>
        <InlineMessage tone="success">Dataset approved.</InlineMessage>
        <InlineMessage tone="warning">2 rows did not refresh.</InlineMessage>
      </dialog>,
    );
    const region = document.querySelector("dialog > [data-polite-announcer]");
    expect(region).toBeEmptyDOMElement();
    await waitFor(() => expect(region?.children).toHaveLength(2));
    expect([...region!.children].map((node) => node.textContent))
      .toEqual(["Dataset approved.", "2 rows did not refresh."]);
  });

  it("keeps a new dialog region empty through one rendered frame", async () => {
    render(
      <dialog open>
        <InlineMessage tone="success">Report filed.</InlineMessage>
      </dialog>,
    );
    const region = document.querySelector("dialog > [data-polite-announcer]");
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(region).toBeEmptyDOMElement();
    await waitFor(() => expect(region?.textContent).toBe("Report filed."));
  });

  it("announces inside a custom modal dialog", async () => {
    render(
      <div role="dialog" aria-modal="true" aria-label="Choose media">
        <InlineMessage tone="success">Upload finished.</InlineMessage>
      </div>,
    );
    const region = screen.getByRole("dialog").querySelector(":scope > [data-polite-announcer]");
    expect(region).not.toBeNull();
    expect(politeAnnouncer()).toBeEmptyDOMElement();
    await waitFor(() => expect(region?.textContent).toBe("Upload finished."));
  });

  it("leaves a message with its own live role to that role", () => {
    render(<InlineMessage tone="warning" role="alert">Someone else saved this Post.</InlineMessage>);
    expect(screen.getByRole("alert")).toHaveTextContent("Someone else saved this Post.");
    expect(spoken()).toBe("");
  });

  it("announces a message with role status through the shared region instead of its own role (#853)", () => {
    render(
      <>
        <InlineMessage tone="success" role="status">Template saved.</InlineMessage>
        <InlineMessage tone="info" role="status">Updating the site.</InlineMessage>
      </>,
    );
    expect(spoken()).toBe("Template saved. Updating the site.");
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByText("Updating the site.")).toBeVisible();
  });

  it("speaks the action labels of a role status message so staff hear how to recover (#853)", () => {
    render(
      <InlineMessage tone="info" role="status">
        Finishing the settings action before leaving. <button type="button">Keep editing</button>
      </InlineMessage>,
    );
    expect(spoken()).toBe("Finishing the settings action before leaving. Keep editing.");
  });

  it("withdraws a result when the same message stops being a success or warning", () => {
    const view = render(<InlineMessage tone="warning">Update failed. Retrying.</InlineMessage>);
    expect(spoken()).toBe("Update failed. Retrying.");
    view.rerender(<InlineMessage tone="info">Update in progress.</InlineMessage>);
    expect(spoken()).toBe("");
  });

  it("does not announce a result from a hidden or inert section", () => {
    render(
      <>
        <section hidden><InlineMessage tone="success">Site updated.</InlineMessage></section>
        <section {...{ inert: "" }}><InlineMessage tone="warning">Check the schedule.</InlineMessage></section>
      </>,
    );
    expect(spoken()).toBe("");
  });

  it("withdraws a result when its section is hidden later and does not repeat it when shown (#875)", async () => {
    render(<section data-testid="banner"><InlineMessage tone="success">Banner saved.</InlineMessage></section>);
    const section = screen.getByTestId("banner");
    expect(spoken()).toBe("Banner saved.");
    // Settings toggles the attributes without rerendering the message.
    section.toggleAttribute("hidden", true);
    section.toggleAttribute("inert", true);
    await waitFor(() => expect(spoken()).toBe(""));
    section.toggleAttribute("hidden", false);
    await waitFor(() => expect(spoken()).toBe(""));
    section.toggleAttribute("inert", false);
    // Showing the section again, or closing the phone navigation, is not a new result.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(spoken()).toBe("");
    expect(screen.getByText("Banner saved.")).toBeVisible();
  });

  it("speaks a result that arrived in a hidden section once the section is shown (#875)", async () => {
    const view = render(<section hidden data-testid="footer"><InlineMessage tone="warning">Check the links.</InlineMessage></section>);
    expect(spoken()).toBe("");
    view.rerender(<section hidden data-testid="footer"><InlineMessage tone="warning">Footer saved.</InlineMessage></section>);
    expect(spoken()).toBe("");
    screen.getByTestId("footer").toggleAttribute("hidden", false);
    await waitFor(() => expect(spoken()).toBe("Footer saved."));
    view.unmount();
    expect(spoken()).toBe("");
  });

  it("speaks each block and list item as its own sentence, without button labels", () => {
    render(
      <InlineMessage tone="success" title="Upload finished">
        <ul>
          <li>desk-interview.wav uploaded <button type="button">View asset</button></li>
          <li>studio-b.wav uploaded <button type="button">View asset</button></li>
        </ul>
        <p>Add alt text before you publish</p>
      </InlineMessage>,
    );
    expect(spoken()).toBe(
      "Upload finished. desk-interview.wav uploaded. studio-b.wav uploaded. Add alt text before you publish.",
    );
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
