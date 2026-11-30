import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { LeadImagePlacementField, leadImagePreviewFrames } from "../src/components/LeadImagePlacementField";
import { PostLeadMediaEditor } from "../src/components/PostLeadMediaEditor";

afterEach(cleanup);
const chart = { id: "chart", name: "Pension chart", url: "https://media.example.org/chart.png", width: 800, height: 2000 };
const loadMedia = vi.fn(async () => ({ success: true as const, records: [chart], total: 1, allCount: 1, page: 1, pageCount: 1, categoryCounts: {}, kindCounts: { image: 1, document: 0 } }));

describe("lead image crop preview and placement (#771)", () => {
  it("draws every cropped spot with the site's renderers and the placement", () => {
    const image = { url: chart.url, width: 800, height: 2000, alt: "" };
    const plain = leadImagePreviewFrames(image, undefined, "Pension portfolio", "");
    expect(plain.map(frame => frame.label)).toEqual(["Homepage top story, desktop", "Homepage top story, phone",
      "Homepage story card", "Posts list card, desktop", "Posts list card, phone"]);
    expect(plain[0].html).toContain('style="object-position: center;"');
    expect(plain[3].html).not.toContain("style=\"object");
    for (const frame of leadImagePreviewFrames(image, { mode: "focal", x: 0.2, y: 0.1 }, "Pension portfolio", "")) {
      expect(frame.html).toContain("object-position: 20% 10%;");
    }
    for (const frame of leadImagePreviewFrames(image, { mode: "fit", background: "blue" }, "Pension portfolio", "")) {
      expect(frame.html).toContain("object-fit: contain;");
      expect(frame.html).toContain("var(--pbs-blue)");
    }
  });

  it("switches to the whole image with a palette background and back to the default crop", async () => {
    const onChange = vi.fn();
    const { rerender } = render(<LeadImagePlacementField assetId="chart" value={undefined} onChange={onChange} loadMedia={loadMedia as never}
      title="Pension portfolio" summary="" fieldId="lead" />);
    fireEvent.click(await screen.findByLabelText("Show the whole image (charts and graphics)"));
    expect(onChange).toHaveBeenLastCalledWith({ mode: "fit", background: "paper" });
    rerender(<LeadImagePlacementField assetId="chart" value={{ mode: "fit", background: "paper" }} onChange={onChange} loadMedia={loadMedia as never}
      title="Pension portfolio" summary="" fieldId="lead" />);
    fireEvent.change(screen.getByLabelText("Background around the image"), { target: { value: "navy" } });
    expect(onChange).toHaveBeenLastCalledWith({ mode: "fit", background: "navy" });
    fireEvent.click(screen.getByLabelText("Crop to fill each frame"));
    expect(onChange).toHaveBeenLastCalledWith(undefined);
    expect(screen.getAllByTitle(/at (1280|390) pixels$/)).toHaveLength(5);
  });

  it("stores the placement on the Post lead image and removes it for the default crop", async () => {
    function Editor() {
      const [record, setRecord] = useState<Record<string, unknown>>({ title: "Pension portfolio",
        leadMedia: { kind: "image", data: { assetId: "chart", alt: "Pension chart" } } });
      return <><PostLeadMediaEditor record={record} fieldId="lead" loadMedia={loadMedia as never}
        onChange={leadMedia => setRecord({ ...record, leadMedia })} /><output>{JSON.stringify(record.leadMedia)}</output></>;
    }
    render(<Editor />);
    fireEvent.click(await screen.findByLabelText("Show the whole image (charts and graphics)"));
    expect(JSON.parse(document.querySelector("output")!.textContent!)).toEqual({ kind: "image",
      data: { assetId: "chart", alt: "Pension chart", placement: { mode: "fit", background: "paper" } } });
    fireEvent.click(screen.getByLabelText("Crop to fill each frame"));
    expect(JSON.parse(document.querySelector("output")!.textContent!)).toEqual({ kind: "image", data: { assetId: "chart", alt: "Pension chart" } });
  });

  it("keeps live-blog update images without crop controls", () => {
    render(<PostLeadMediaEditor record={{ leadMedia: { kind: "image", data: { assetId: "chart", alt: "Pension chart" } } }}
      fieldId="entry" context="entry" loadMedia={loadMedia as never} onChange={vi.fn()} />);
    expect(screen.queryByText("How the lead image is cropped")).toBeNull();
  });
});
