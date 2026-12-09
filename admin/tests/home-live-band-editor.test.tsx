import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HomeHeroEditor } from "../src/components/HomeHeroEditor";
import type { HomeHeroConfig } from "../../packages/content-core/src/home-hero";

beforeEach(() => vi.stubEnv("VITE_CMS_HOME_LAYOUTS_ENABLED", undefined));

describe("Home hero live layout", () => {
  it("switches to the live band without discarding saved stories", () => {
    const saved: HomeHeroConfig = {
      mode: "manual",
      items: [{ itemId: "one", title: "Saved story", summary: "", href: "/posts/saved/" }],
    };
    const changes: unknown[] = [];
    function Harness() {
      const [value, setValue] = useState<unknown>(saved);
      return (
        <HomeHeroEditor
          value={value}
          onChange={(next) => {
            changes.push(next);
            setValue(next);
          }}
        />
      );
    }
    render(<Harness />);
    fireEvent.change(screen.getByLabelText("Hero layout"), { target: { value: "live" } });
    expect(changes.at(-1)).toEqual({ ...saved, presentation: "live" });
    expect(screen.getByRole("group", { name: "Home live band" })).toBeTruthy();
    expect(screen.queryByLabelText("Selection")).toBeNull();
    fireEvent.change(screen.getByLabelText("Hero layout"), { target: { value: "carousel" } });
    expect(changes.at(-1)).toEqual({ ...saved, presentation: "carousel" });
    expect(screen.getByLabelText("Selection")).toBeTruthy();
  });

  it("clears unfinished selection drafts when the live layout hides their inputs", () => {
    const drafts: (string | null)[] = [];
    function Harness() {
      const [value, setValue] = useState<unknown>({ mode: "tag", source: "cms_posts", values: ["News"] });
      return <HomeHeroEditor value={value} onChange={setValue} onDraftError={(message) => drafts.push(message)} />;
    }
    render(<Harness />);
    fireEvent.change(screen.getByRole("combobox", { name: "Home hero tags" }), { target: { value: "Heal" } });
    expect(drafts.at(-1)).toMatch(/Finish the Home hero tag/);
    fireEvent.change(screen.getByLabelText("Hero layout"), { target: { value: "live" } });
    expect(drafts.at(-1)).toBeNull();
  });
});
