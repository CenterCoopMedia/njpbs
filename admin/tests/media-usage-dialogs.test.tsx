import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { DeleteMediaDialog } from "../src/components/media/DeleteMediaDialog";
import { UseEarlierFileDialog } from "../src/components/media/UseEarlierFileDialog";

const posts = Array.from({ length: 10 }, (_, index) => ({
  title: `Budget story ${index + 1}`,
  published: index === 0,
  path: `/content/post/budget-${index + 1}/edit`,
}));
const loadUsage = async () => ({ posts, more: false });

describe("dialogs that name the content that uses a file", () => {
  it("links every Post that keeps an image from being deleted", async () => {
    render(
      <DeleteMediaDialog name="Statehouse" kind="image" loadUsage={loadUsage} onDelete={vi.fn()} onClose={vi.fn()} />,
      { wrapper: MemoryRouter },
    );
    const dialog = within(screen.getByRole("dialog"));
    await waitFor(() => expect(dialog.getAllByRole("link")).toHaveLength(10));
    expect(dialog.queryByText(/more$/)).toBeNull();
    expect(dialog.queryByRole("button", { name: "Delete" })).toBeNull();
  });

  it("does not offer an earlier file while published content uses the image", async () => {
    const onUse = vi.fn();
    render(
      <UseEarlierFileDialog
        assetName="Statehouse"
        file={{ name: "first.jpg", url: "https://media.example.test/first.jpg" }}
        loadUsage={loadUsage}
        onUse={onUse}
        onClose={vi.fn()}
        onReload={vi.fn()}
      />,
      { wrapper: MemoryRouter },
    );
    const dialog = within(screen.getByRole("dialog"));
    await waitFor(() => expect(dialog.getAllByRole("link")).toHaveLength(10));
    const use = dialog.getByRole("button", { name: "Use this file" });
    expect(use).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(use);
    expect(dialog.getByRole("button", { name: "Cancel" })).toHaveFocus();
    expect(onUse).not.toHaveBeenCalled();
  });
});
