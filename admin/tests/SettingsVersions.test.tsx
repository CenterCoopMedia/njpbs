import { useState } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SettingsVersions, SettingsVersionsContext } from "../src/components/SettingsVersions";
import type { PublishedSettingsVersion } from "../src/lib/functions";

type Values = { text: string };
const versions: PublishedSettingsVersion[] = [
  { version: 5, publishedAt: "2026-12-24T15:00:00.000Z", publishedBy: "ann@example.org", values: { text: "Wrong" } },
  { version: 3, publishedAt: "2026-12-20T15:00:00.000Z", publishedBy: null, values: { text: "Right" } },
];

function Harness({ load, savedVersion = 5 }: {
  load: (id: string) => Promise<PublishedSettingsVersion[]>;
  savedVersion?: number;
}) {
  const [draft, setDraft] = useState("Wrong");
  return (
    <SettingsVersionsContext.Provider value={load}>
      <input aria-label="Text" value={draft} onChange={(event) => setDraft(event.target.value)} />
      <SettingsVersions<string, Values>
        settingsId="a-setting"
        savedVersion={savedVersion}
        draft={draft}
        saved={{ text: "Wrong" }}
        dirty={draft !== "Wrong"}
        disabled={false}
        toDraft={(values) => values.text}
        onReplace={setDraft}
      />
    </SettingsVersionsContext.Provider>
  );
}

function openVersions() {
  const details = screen.getByText("Earlier published versions").closest("details")!;
  details.open = true;
  fireEvent(details, new Event("toggle"));
}

describe("SettingsVersions", () => {
  it("puts an earlier published version into the form, and one press brings the draft back", async () => {
    const load = vi.fn(async () => versions);
    render(<Harness load={load} />);
    expect(load).not.toHaveBeenCalled();

    openVersions();
    fireEvent.click(await screen.findByRole("button", { name: "Use version 3" }));

    expect(load).toHaveBeenCalledWith("a-setting");
    expect(screen.getByLabelText("Text")).toHaveValue("Right");
    expect(screen.getByText(/The public site changes when you save the draft and publish it\./)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.getByLabelText("Text")).toHaveValue("Wrong");
    expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
  });

  it("discards unsaved changes and can bring them back until the next save", () => {
    const load = vi.fn(async () => versions);
    const view = render(<Harness load={load} />);
    const discard = screen.getByRole("button", { name: "Discard changes" });
    expect(discard).toBeDisabled();

    fireEvent.change(screen.getByLabelText("Text"), { target: { value: "Half an edit" } });
    fireEvent.click(discard);
    expect(screen.getByLabelText("Text")).toHaveValue("Wrong");

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.getByLabelText("Text")).toHaveValue("Half an edit");

    fireEvent.click(discard);
    view.rerender(<Harness load={load} savedVersion={6} />);
    expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
  });

  it("reads the list again after a publication and after a failed read", async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(versions);
    const view = render(<Harness load={load} />);
    openVersions();

    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Version 5")).toBeInTheDocument();

    view.rerender(<Harness load={load} savedVersion={6} />);
    await waitFor(() => expect(load).toHaveBeenCalledTimes(3));
  });
});
