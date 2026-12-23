import { EditorReadOnlyBoundary } from "../src/components/EditorReadOnlyBoundary";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NewsletterSignupEditor } from "../src/components/NewsletterSignupEditor";
import { ContentShelfSources } from "../src/components/ContentShelfPicker";
import type { LibrarySelection } from "../src/lib/content-library";

afterEach(cleanup);

describe("Newsletter signup editor", () => {
  it("searches on Enter and prevents a parent form submission", async () => {
    const loadLibrarySelection = vi.fn().mockResolvedValue({
      records: [{ id: "weekly", kind: "newsletter", title: "Weekly", status: "approved" }], page: 1, pageCount: 1,
    } as LibrarySelection);
    render(<form><ContentShelfSources.Provider value={{ loadLibrarySelection }}>
      <NewsletterSignupEditor data={{ newsletterIds: [] }} onChange={vi.fn()} />
    </ContentShelfSources.Provider><button type="submit">Save draft</button></form>);
    const search = screen.getByRole("textbox", { name: "Find newsletters" });
    fireEvent.change(search, { target: { value: "Weekly" } });
    expect(fireEvent.keyDown(search, { key: "Enter", code: "Enter" })).toBe(false);
    expect(await screen.findByRole("button", { name: "Add Weekly" })).toBeVisible();
    expect(loadLibrarySelection).toHaveBeenCalledWith(expect.objectContaining({ types: ["newsletter"], q: "Weekly" }));
  });
  it("searches Newsletter records and selects at most four IDs", async () => {
    const result = { records: [
      { id: "weekly", kind: "newsletter", title: "Weekly", status: "draft" },
      { id: "archived", kind: "newsletter", title: "Old", status: "archived" },
    ], page: 1, pageCount: 1 } as LibrarySelection;
    const loadLibrarySelection = vi.fn().mockResolvedValue(result);
    const onChange = vi.fn();
    render(<ContentShelfSources.Provider value={{ loadLibrarySelection }}>
      <NewsletterSignupEditor data={{ newsletterIds: [] }} onChange={onChange} />
    </ContentShelfSources.Provider>);
    fireEvent.change(screen.getByRole("textbox", { name: "Find newsletters" }), { target: { value: "Weekly" } });
    fireEvent.click(screen.getByRole("button", { name: "Search newsletters" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Add Weekly" })).toBeTruthy());
    expect(loadLibrarySelection).toHaveBeenCalledWith(expect.objectContaining({ types: ["newsletter"], q: "Weekly" }));
    expect(screen.getByRole("button", { name: "Add Old" })).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByRole("button", { name: "Add Weekly" }));
    expect(onChange).toHaveBeenCalledWith({ newsletterIds: ["weekly"] }, true);
  });

  it("keeps fields reachable and refuses changes in read-only mode", () => {
    const onChange = vi.fn();
    render(<EditorReadOnlyBoundary readOnly><NewsletterSignupEditor data={{ newsletterIds: ["weekly"] }} onChange={onChange} readOnly /></EditorReadOnlyBoundary>);
    for (const name of ["Heading", "Introduction", "Find newsletters"]) {
      expect(screen.getByRole("textbox", { name })).toBeEnabled();
      expect(screen.getByRole("textbox", { name })).toHaveAttribute("readonly");
    }
    const remove = screen.getByRole("button", { name: "Remove" });
    expect(remove).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(remove);
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Search newsletters" })).toBeDisabled();
  });
});
