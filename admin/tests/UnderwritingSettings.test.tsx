import { confirmLoadSaved } from "./helpers/load-saved";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PUBLIC_UNDERWRITING_SETTINGS_ID } from "../../packages/content-core/src/cms-settings";
import type { PublicUnderwritingSettingsValues, UnderwritingItem } from "../../packages/content-core/src/public-underwriting";
import { UnderwritingSettings } from "../src/components/UnderwritingSettings";
import { HttpError, type GetSettingsResponse, type MutateSettingsResponse } from "../src/lib/functions";

const image = (assetId: string) => ({ assetId, alt: "NJEA logo" });
const booking: UnderwritingItem = {
  id: "njea", advertiser: "NJEA", href: "https://www.njea.org/", spots: ["rail"], sites: ["njpbs"],
  startsAt: "2026-12-01T05:00:00.000Z", endsAt: "2027-03-01T05:00:00.000Z", paused: false, excludedTags: [],
  creatives: { rectangle: image("rect") },
};
const loaded = (values: PublicUnderwritingSettingsValues): GetSettingsResponse<PublicUnderwritingSettingsValues> =>
  ({ success: true, found: true, id: PUBLIC_UNDERWRITING_SETTINGS_ID, settings: { schemaVersion: 1, version: 3, values } });

describe("UnderwritingSettings", () => {
  it("saves story tags parsed from the comma list against the loaded version", async () => {
    const values = { label: "Underwriting", items: [booking] };
    const save = vi.fn(async request => ({ ...loaded(request.values), changed: true, settings: { schemaVersion: 1, version: 4, values: request.values } }) as unknown as MutateSettingsResponse<PublicUnderwritingSettingsValues>);
    render(<UnderwritingSettings load={async () => loaded(values)} save={save} publish={vi.fn()} />);
    const tags = await screen.findByLabelText("Keep off stories tagged");
    fireEvent.change(tags, { target: { value: " NJEA, Education ,," } });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0][0]).toEqual({ id: PUBLIC_UNDERWRITING_SETTINGS_ID, baseVersion: 3,
      values: { label: "Underwriting", items: [{ ...booking, excludedTags: ["NJEA", "Education"] }] } });
  });

  it("shows the state of the draft beside the fields, also without a booking", async () => {
    render(<UnderwritingSettings load={async () => loaded({ label: "Support provided by", items: [] })} save={vi.fn()} publish={vi.fn()} />);
    const status = await screen.findByLabelText("Underwriting status");
    expect(status).toHaveTextContent("No unsaved changes");
    expect(status).toHaveTextContent("Saved draft version 3");
    expect(status).toHaveTextContent("Not published");
    fireEvent.change(screen.getByLabelText("Default label"), { target: { value: "Made possible by" } });
    expect(status).toHaveTextContent("Unsaved changes");
  });

  it("blocks saving two bookings that hold one spot at the same time", async () => {
    const rival = { ...booking, id: "rival", advertiser: "Rival", sites: ["spotlight" as const] };
    render(<UnderwritingSettings load={async () => loaded({ label: "Underwriting", items: [booking, rival] })} save={vi.fn()} publish={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Rival" }));
    fireEvent.click(screen.getByLabelText("NJ PBS"));
    expect(await screen.findByText(/NJEA and Rival overlap in the rail spot on NJ PBS\./)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Save draft" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText("Pause this booking"));
    await waitFor(() => expect(screen.queryByText(/overlap/)).toBeNull());
  });

  it("shows the reloaded tags after a save conflict on the same booking", async () => {
    const load = vi.fn(async () => loaded({ label: "Underwriting", items: [booking] }));
    render(<UnderwritingSettings load={load} save={vi.fn(async () => { throw new HttpError(409, "Another editor saved first."); })} publish={vi.fn()} />);
    fireEvent.change(await screen.findByLabelText("Keep off stories tagged"), { target: { value: "Local tag" } });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await screen.findByText("Another editor saved first.");
    load.mockResolvedValueOnce(loaded({ label: "Underwriting", items: [{ ...booking, excludedTags: ["Saved tag"] }] }));
    fireEvent.click(screen.getByRole("button", { name: "Reload saved bookings" }));
    confirmLoadSaved("Local tag");
    await waitFor(() => expect((screen.getByLabelText("Keep off stories tagged") as HTMLInputElement).value).toBe("Saved tag"));
  });

  it("lets staff choose the in-article spot and reuses the 300x250 image picker with rail", async () => {
    const values = { label: "Underwriting", items: [booking] };
    const save = vi.fn(async request => ({ ...loaded(request.values), changed: true, settings: { schemaVersion: 1, version: 4, values: request.values } }) as unknown as MutateSettingsResponse<PublicUnderwritingSettingsValues>);
    render(<UnderwritingSettings load={async () => loaded(values)} save={save} publish={vi.fn()} />);
    const inArticle = await screen.findByLabelText("In-article");
    fireEvent.click(inArticle);
    // Rail + in-article share one 300x250 creative picker.
    expect(screen.getAllByText(/300x250 image/)).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0][0].values.items[0].spots).toEqual(["rail", "in-article"]);
    expect(save.mock.calls[0][0].values.items[0]).not.toHaveProperty("inArticleSize");
  });

  it("lets staff set the booking's label, credit, in-article size and paragraph, and clears them back to defaults", async () => {
    const values = { label: "Support provided by", items: [{ ...booking, spots: ["rail", "in-article"] as UnderwritingItem["spots"] }] };
    render(<UnderwritingSettings load={async () => loaded(values)} save={vi.fn()} publish={vi.fn()} />);
    const label = await screen.findByLabelText("Label (optional)") as HTMLInputElement;
    expect(label.placeholder).toBe("Support provided by");
    fireEvent.change(label, { target: { value: "Supported by" } });
    fireEvent.change(screen.getByLabelText("Credit line (optional)"), { target: { value: "NJEA, for New Jersey schools." } });
    fireEvent.click(screen.getByRole("radio", { name: /Billboard 970×250/ }));
    expect(screen.getByText("970x250 image")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("add the 970x250 image for the in-article spot");
    fireEvent.click(screen.getByRole("radio", { name: /Rectangle 300×250/ }));
    fireEvent.change(screen.getByLabelText("After paragraph"), { target: { value: "21" } });
    expect(screen.getByRole("alert").textContent).toContain("after paragraph 1 to 20");
    fireEvent.change(screen.getByLabelText("After paragraph"), { target: { value: "5" } });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getAllByText("Supported by").length).toBeGreaterThan(0);
    const save = screen.getByRole("button", { name: "Save draft" }) as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    fireEvent.change(label, { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("After paragraph"), { target: { value: "" } });
    expect(screen.getAllByText("Support provided by").length).toBeGreaterThan(0);
  });

  it("drops the image a new in-article size leaves unused and keeps one another spot shows", async () => {
    const values = { label: "Underwriting", items: [{ ...booking, spots: ["banner", "in-article"] as UnderwritingItem["spots"],
      creatives: { billboard: image("bill"), rectangle: image("rect") } }] };
    const save = vi.fn(async request => ({ ...loaded(request.values), changed: true, settings: { schemaVersion: 1, version: 4, values: request.values } }) as unknown as MutateSettingsResponse<PublicUnderwritingSettingsValues>);
    render(<UnderwritingSettings load={async () => loaded(values)} save={save} publish={vi.fn()} />);
    fireEvent.click(await screen.findByRole("radio", { name: /Billboard 970×250/ }));
    expect(screen.queryByText(/300x250 image/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0][0].values.items[0]).toMatchObject({ inArticleSize: "billboard", creatives: { billboard: image("bill") } });
    expect(save.mock.calls[0][0].values.items[0].creatives).not.toHaveProperty("rectangle");
  });

  it("blocks saving while a date is unfinished or cleared", async () => {
    render(<UnderwritingSettings load={async () => loaded({ label: "Underwriting", items: [booking] })} save={vi.fn()} publish={vi.fn()} />);
    const end = await screen.findByLabelText(/^End date and time/) as HTMLInputElement;
    const save = screen.getByRole("button", { name: "Save draft" }) as HTMLButtonElement;
    fireEvent.change(screen.getByLabelText("Advertiser"), { target: { value: "NJEA Foundation" } });
    expect(save.disabled).toBe(false);
    fireEvent.change(end, { target: { value: "0202-08-01T13:00" } });
    expect(await screen.findByText(/not a complete date and time/)).toBeTruthy();
    expect(save.disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Add underwriting booking" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(end, { target: { value: "" } });
    await waitFor(() => expect(screen.getByText("NJEA Foundation: the end must come after the start.")).toBeTruthy());
    expect(save.disabled).toBe(true);
  });

  it("shows the saved date and tags again after Discard changes", async () => {
    render(<UnderwritingSettings load={async () => loaded({ label: "Underwriting", items: [{ ...booking, excludedTags: ["Saved tag"] }] })} save={vi.fn()} publish={vi.fn()} />);
    const saved = (await screen.findByLabelText(/^End date and time/) as HTMLInputElement).value;
    fireEvent.change(screen.getByLabelText(/^End date and time/), { target: { value: "0202-08-01T13:00" } });
    fireEvent.change(screen.getByLabelText("Keep off stories tagged"), { target: { value: "Local tag" } });

    fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));

    expect((screen.getByLabelText(/^End date and time/) as HTMLInputElement).value).toBe(saved);
    expect((screen.getByLabelText("Keep off stories tagged") as HTMLInputElement).value).toBe("Saved tag");
    expect(screen.queryByText(/not a complete date and time/)).toBeNull();
  });
});
