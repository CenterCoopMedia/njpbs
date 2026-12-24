import { readFileSync } from "node:fs";
import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EMBED_VIEWS, PluginEmbedPreview } from "../src/components/PluginEmbedPreview";
import { InlineDataFigure } from "../src/components/InlineDataFigure";
import { embedPreviewDocument } from "../src/lib/plugin-embed-page";
import type { DataFigureDatasetApi } from "../src/components/DatasetPickerDialog";
import type { PluginEmbedOption } from "../src/lib/plugins";
import type { AdminBlock } from "../src/lib/block-factory";
import type { DatasetPublicProjection, FigureEmbedSize } from "../../packages/content-core/src/data-figure";

const { postFunction } = vi.hoisted(() => ({ postFunction: vi.fn() }));
vi.mock("../src/lib/functions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/functions")>()),
  postFunction,
  pluginFileUrl: (plugin: string, digest: string, path: string, nonce: string) =>
    `https://files.example.test/plugin-files/${plugin}/${digest}/${path}?nonce=${nonce}`,
}));

const digest = "a".repeat(64);
const embed: PluginEmbedOption = { plugin: "data-hub", pluginName: "Data Hub", id: "price", title: "Price chart", entry: "embeds/price.html",
  digest, datasetKey: "electricity", datasetId: "nj-electricity", problem: null };
const projection: DatasetPublicProjection = {
  datasetId: "nj-electricity", releaseId: "r1", revision: 1, digest, approvedAt: "2026-10-20T14:00:00.000Z",
  release: { label: "Electricity price <NJ>", unit: "cents_kwh", value: 19.5,
    period: { start: "2026-01-01", end: "2026-12-31", label: "2026" },
    geography: { level: "state", code: "NJ", label: "New Jersey" }, adjustment: "not_applicable",
    points: [{ period: "2025-01-01", value: 18 }, { period: "2026-01-01", value: 19.5 }],
    chartText: "The price rises.", methodNote: "Synthetic fixture.", comparators: [],
    source: { publisher: "Example agency", title: "Prices", url: "https://example.test/prices" },
    releasedOn: "2026-10-15", verifiedOn: "2026-10-16", changeKind: "new_release", changeNote: "",
    reuse: { display: "allowed", exports: "denied", note: "" } },
};
let page: string;
const fetchPage = vi.fn(async () => new Response(page));
beforeEach(() => {
  page = "<title>Price</title><p>{{electricity:label}}: {{electricity:value}}</p>";
  vi.stubGlobal("fetch", fetchPage);
  fetchPage.mockClear();
  postFunction.mockReset().mockResolvedValue({ embeds: [embed, { ...embed, id: "other", title: "Other data", datasetId: "gas" }, { ...embed, id: "live", title: "Live", datasetId: null, problem: "scripts" }] });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

/** Gives a frame's document a content size: jsdom lays nothing out. */
function overflow(frame: HTMLElement, height: number, width = 0) {
  const root = (frame as HTMLIFrameElement).contentDocument!.documentElement;
  Object.defineProperties(root, { scrollHeight: { configurable: true, value: height }, clientHeight: { configurable: true, value: 100 },
    scrollWidth: { configurable: true, value: width }, clientWidth: { configurable: true, value: 100 } });
  fireEvent.load(frame);
}

describe("the document of a preview", () => {
  it("holds the approved values as text and loads only files next to the page", async () => {
    const html = (await embedPreviewDocument(embed, projection))!;
    const folder = `https://files.example.test/plugin-files/data-hub/${digest}/embeds/`;
    expect(html).toContain("<p>Electricity price &lt;NJ&gt;: 19.5</p>");
    expect(html.startsWith(`<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${folder} `)).toBe(true);
    expect(html).toContain(`<base href="${folder}">`);
    expect(html).not.toContain("script-src");
  });
  it("is absent when the public address would show Boardwalk's chart", async () => {
    page = "<p>{{electricity:missing}}</p>";
    expect(await embedPreviewDocument(embed, projection)).toBeNull();
    page = "a".repeat(1024 * 1024 + 1);
    expect(await embedPreviewDocument(embed, projection)).toBeNull();
    expect(await embedPreviewDocument({ ...embed, digest: null }, projection)).toBeNull();
  });
});

describe("the preview", () => {
  it("has the heights of the public figure", () => {
    const css = readFileSync("../packages/content-core/src/data-figure.css", "utf8");
    for (const size of ["small", "medium", "large"] as const) {
      const heights = [...css.matchAll(new RegExp(`__embed--${size} \\{\\s*--embed-height: (\\d+)rem`, "g"))].map((match) => Number(match[1]) * 16);
      expect(heights).toEqual([EMBED_VIEWS.phone.heights[size], EMBED_VIEWS.computer.heights[size]]);
    }
  });
  it("runs no scripts and offers the next size only when the chart does not fit", async () => {
    function Figure() {
      const [size, setSize] = useState<FigureEmbedSize>("medium");
      return <PluginEmbedPreview embed={embed} projection={projection} size={size} onSize={setSize} />;
    }
    render(<Figure />);
    const phone = await screen.findByTitle("Price chart, phone preview");
    expect(phone).toHaveAttribute("sandbox", "allow-same-origin");
    expect(phone).toHaveStyle({ height: "416px" });
    expect(screen.queryByRole("button", { name: /^Use the/ })).toBeNull();
    overflow(phone, 500);
    expect(screen.getByText(/On a phone, the chart is higher than its box/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Use the large size" }));
    expect(phone).toHaveStyle({ height: "640px" });
    expect(screen.getByText(/This is the largest size\./)).toBeVisible();
    overflow(phone, 100, 200);
    expect(screen.queryByText(/higher than its box/)).toBeNull();
    expect(screen.getByText(/On a phone, the chart is wider than its box/)).toBeVisible();
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });
  it("says so when the page cannot be read, and tries again", async () => {
    fetchPage.mockResolvedValueOnce(new Response("", { status: 503 }));
    render(<PluginEmbedPreview embed={embed} projection={projection} />);
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByTitle("Price chart, phone preview")).toBeInTheDocument();
  });
});

describe("the chart choice of a figure", () => {
  const figure = vi.fn(async () => structuredClone(projection));
  const api = { figure, list: vi.fn() } as unknown as DataFigureDatasetApi;
  const getIdToken = async () => "fixture-token";
  const changes = vi.fn();
  function Figure({ data }: { data: Record<string, unknown> }) {
    const [block, setBlock] = useState<AdminBlock>({ id: "f1", type: "data_figure", order: 0, visible: true, data });
    return <InlineDataFigure block={block} api={api} getIdToken={getIdToken}
      onChange={(next) => { changes(next); setBlock((before) => ({ ...before, data: next })); }} />;
  }
  beforeEach(() => changes.mockReset());
  const latest = { datasetId: "nj-electricity", version: { mode: "latestApproved" }, display: "expanded" };

  it("offers the plugin charts of this dataset and follows the latest release with one", async () => {
    render(<Figure data={{ ...latest, version: { mode: "pinned", releaseId: "r1" } }} />);
    const choice = await screen.findByLabelText("Chart");
    expect([...choice.querySelectorAll("option")].map((option) => option.textContent)).toEqual(["Boardwalk chart", "Price chart (Data Hub)"]);
    fireEvent.change(choice, { target: { value: "data-hub/price" } });
    expect(changes).toHaveBeenLastCalledWith({ ...latest, embed: { plugin: "data-hub", id: "price" } });
    expect(await screen.findByTitle("Price chart, phone preview")).toBeInTheDocument();
    expect(screen.getByLabelText("Keep this reporting release")).toBeDisabled();
    expect(screen.getByRole("group", { name: "Data figure preview" }).querySelector("iframe")).toBeNull();

    fireEvent.change(screen.getByLabelText("Height of the plugin's chart"), { target: { value: "large" } });
    expect(changes).toHaveBeenLastCalledWith({ ...latest, embed: { plugin: "data-hub", id: "price", size: "large" } });
    fireEvent.change(screen.getByLabelText("Height of the plugin's chart"), { target: { value: "medium" } });
    expect(changes).toHaveBeenLastCalledWith({ ...latest, embed: { plugin: "data-hub", id: "price" } });
    fireEvent.change(screen.getByLabelText("Chart"), { target: { value: "" } });
    expect(changes).toHaveBeenLastCalledWith(latest);
  });
  it("shows the other choices only with the chart choice above them, so none moves", async () => {
    let answer!: (value: unknown) => void;
    postFunction.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    render(<Figure data={latest} />);
    expect(await screen.findByText("Loading the figure's choices…")).toBeVisible();
    expect(screen.queryByLabelText("Compact")).toBeNull();
    answer({ embeds: [embed] });
    expect(await screen.findByLabelText("Chart")).toBeVisible();
    expect(screen.getByLabelText("Compact")).toBeVisible();
  });
  it("keeps the choices of a figure when the list of charts cannot be read", async () => {
    postFunction.mockRejectedValue(new Error("offline"));
    render(<Figure data={{ ...latest, embed: { plugin: "data-hub", id: "price" } }} />);
    expect(await screen.findByText(/The figure keeps its chart\./)).toBeVisible();
    expect(screen.getByLabelText("Compact")).toBeVisible();
  });
  it("keeps a chart that is off, and says what readers see", async () => {
    postFunction.mockResolvedValue({ embeds: [] });
    render(<Figure data={{ ...latest, embed: { plugin: "data-hub", id: "price" } }} />);
    expect(await screen.findByText("This plugin chart is not available now. Readers see Boardwalk's chart in its place.")).toBeVisible();
    expect(screen.getByLabelText("Chart")).toHaveValue("data-hub/price");
    expect(changes).not.toHaveBeenCalled();
  });
  it("shows no choice when no plugin draws this dataset", async () => {
    postFunction.mockResolvedValue({ embeds: [{ ...embed, datasetId: "gas" }] });
    render(<Figure data={latest} />);
    await screen.findByLabelText("Use the latest approved release");
    await waitFor(() => expect(postFunction).toHaveBeenCalled());
    expect(screen.queryByLabelText("Chart")).toBeNull();
  });
});
