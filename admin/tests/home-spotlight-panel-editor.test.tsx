import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { useState } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { HomeCuratedShelfEditor } from "../src/components/HomeCuratedShelfEditor";
import type { AdminBlock } from "../src/lib/block-factory";
import { readHomeEditorialSourceReceipt } from "../../packages/content-core/src/home-source-catalog";
import type { HomeSourceSnapshot } from "../../packages/content-core/src/home-rail-render";
import fixture from "../../site/tests/fixtures/home-v2-selections.json";

const load = async (): Promise<HomeSourceSnapshot> => ({
  schemaVersion: 1,
  publication: fixture.editorial.receipt,
  editorial: readHomeEditorialSourceReceipt(fixture.editorial),
  pbs: { source: "media-manager", checkedAt: null, featured: [], more: [] },
  spotlight: { source: "spotlight-rss", checkedAt: null, cards: [] },
});
function Harness({ section }: { section: string }) {
  const [block, setBlock] = useState<AdminBlock>(
    () => structuredClone(fixture.home.blocks.find((value) => value.section === section)) as AdminBlock,
  );
  return (
    <>
      <HomeCuratedShelfEditor
        block={block}
        blocks={[block]}
        loadSources={load}
        onChange={(data) => setBlock({ ...block, data })}
      />
      <output data-testid="saved">{JSON.stringify(block.data)}</output>
    </>
  );
}

describe("Home NJ Spotlight News panel layout", () => {
  it("is offered on the NJ Spotlight News section", async () => {
    render(<Harness section="home-spotlight" />);
    const layout = await screen.findByRole("combobox", { name: "Layout" });
    fireEvent.change(layout, { target: { value: "panel" } });
    expect(screen.getByTestId("saved")).toHaveTextContent('"presentation":"panel"');
  });

  it("is not offered on other Home sections", async () => {
    render(<Harness section="home-posts" />);
    const layout = await screen.findByRole("combobox", { name: "Layout" });
    expect(within(layout).queryByRole("option", { name: "News panel" })).toBeNull();
  });
});

it("loads the News panel styles in the Boardwalk Home preview frame", () => {
  // Vitest stubs CSS imports, so check that the frame document includes the stylesheet.
  const source = readFileSync(resolve(process.cwd(), "src/components/HomePreviewFrame.tsx"), "utf8");
  expect(source).toContain('from "../../../site/src/styles/home-spotlight-panel.css?inline"');
  expect(source).toMatch(/\$\{homeSpotlightPanelStyles\}<\/style>/);
});
