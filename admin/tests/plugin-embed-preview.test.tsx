import { readFileSync } from "node:fs";
import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EMBED_VIEWS, PluginEmbedPreview } from "../src/components/PluginEmbedPreview";
import { embedPreviewDocument } from "../src/lib/plugin-embed-page";
import type { PluginEmbedOption } from "../src/lib/plugins";
import type { DatasetPublicProjection, FigureEmbedSize } from "../../packages/content-core/src/data-figure";

vi.mock("../src/lib/functions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/functions")>()),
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
