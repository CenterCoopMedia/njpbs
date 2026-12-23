import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MediaCategorySettings } from "../src/components/MediaCategorySettings";

afterEach(cleanup);

describe("MediaCategorySettings", () => {
  it("keeps new-category input after a failed create", async () => {
    const mutate = vi
      .fn()
      .mockRejectedValue(new Error("The category already exists."));
    render(
      <MediaCategorySettings
        load={vi.fn().mockResolvedValue({ success: true, categories: [] })}
        mutate={mutate}
      />,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Add category" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Category ID" }), {
      target: { value: "local-news" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "Label" }), {
      target: { value: "Local news" },
    });
    fireEvent.change(screen.getByRole("spinbutton", { name: "Order" }), {
      target: { value: "30" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "Description" }), {
      target: { value: "Local newsroom images" },
    });
    fireEvent.submit(
      screen.getByRole("button", { name: "Create category" }).closest("form")!,
    );

    expect(await screen.findByText("The category already exists.")).toBeVisible();
    await waitFor(() => expect(mutate).toHaveBeenCalledOnce());
    expect(screen.getByRole("textbox", { name: "Category ID" })).toHaveValue(
      "local-news",
    );
    expect(screen.getByRole("textbox", { name: "Label" })).toHaveValue(
      "Local news",
    );
    expect(screen.getByRole("spinbutton", { name: "Order" })).toHaveValue(30);
    expect(screen.getByRole("textbox", { name: "Description" })).toHaveValue(
      "Local newsroom images",
    );
  });

  // #1947: each press replaces the pressed button, so the screen must place the focus.
  it("moves the focus with each step of adding, editing and archiving", async () => {
    const category = {
      id: "news", label: "News", description: "", order: 10, active: true, reserved: false, etag: "1",
    };
    const mutate = vi.fn().mockResolvedValue({
      success: true, changed: true, category: { ...category, active: false },
    });
    render(
      <MediaCategorySettings
        load={vi.fn().mockResolvedValue({ success: true, categories: [category] })}
        mutate={mutate}
      />,
    );
    const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

    fireEvent.click(await screen.findByRole("button", { name: "Add category" }));
    expect(screen.getByRole("textbox", { name: "Category ID" })).toHaveFocus();
    press("Cancel");
    expect(screen.getByRole("button", { name: "Add category" })).toHaveFocus();

    press("Edit");
    expect(screen.getByRole("textbox", { name: "Label" })).toHaveFocus();
    press("Cancel");
    expect(screen.getByRole("button", { name: "Edit" })).toHaveFocus();

    press("Archive");
    expect(screen.getByRole("button", { name: "Confirm archive" })).toHaveFocus();
    press("Cancel");
    expect(screen.getByRole("button", { name: "Archive" })).toHaveFocus();

    press("Archive");
    press("Confirm archive");
    expect(await screen.findByRole("button", { name: "Restore" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Edit" })).toHaveFocus();
  });

  it("leaves the focus alone when the person moves on before the save ends", async () => {
    const category = {
      id: "news", label: "News", description: "", order: 10, active: true, reserved: false, etag: "1",
    };
    let finish!: (value: unknown) => void;
    render(
      <MediaCategorySettings
        load={vi.fn().mockResolvedValue({ success: true, categories: [category] })}
        mutate={vi.fn().mockReturnValue(new Promise((resolve) => { finish = resolve; }))}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Archive" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm archive" }));
    const add = screen.getByRole("button", { name: "Add category" });
    add.focus();
    finish({ success: true, changed: true, category: { ...category, active: false } });
    expect(await screen.findByRole("button", { name: "Restore" })).toBeVisible();
    expect(add).toHaveFocus();
  });
});
