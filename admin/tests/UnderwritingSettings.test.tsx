import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PUBLIC_UNDERWRITING_SETTINGS_ID } from "../../packages/content-core/src/cms-settings";
import type { PublicUnderwritingSettingsValues, UnderwritingItem } from "../../packages/content-core/src/public-underwriting";
import { UnderwritingSettings } from "../src/components/UnderwritingSettings";
import type { GetSettingsResponse, MutateSettingsResponse } from "../src/lib/functions";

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
    fireEvent.blur(tags);
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0][0]).toEqual({ id: PUBLIC_UNDERWRITING_SETTINGS_ID, baseVersion: 3,
      values: { label: "Underwriting", items: [{ ...booking, excludedTags: ["NJEA", "Education"] }] } });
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
});
