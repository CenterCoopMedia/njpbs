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

  it("does not delete a file that only content the person cannot open uses", async () => {
    render(
      <DeleteMediaDialog
        name="Statehouse"
        kind="image"
        loadUsage={async () => ({ posts: [], more: false, hidden: { count: 1, published: false } })}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />,
      { wrapper: MemoryRouter },
    );
    expect(await screen.findByText("1 item that you cannot open uses it")).toBeVisible();
    expect(screen.getByText("This image is in use, so it cannot be deleted yet.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
  });

  it.each([
    ["published", true, "true"],
    ["draft", false, "false"],
  ] as const)("counts hidden %s use before a file is replaced", async (_state, published, off) => {
    render(
      <UseEarlierFileDialog
        assetName="Statehouse"
        file={{ name: "first.jpg", url: "https://media.example.test/first.jpg" }}
        loadUsage={async () => ({ posts: [], more: false, hidden: { count: 2, published } })}
        onUse={vi.fn()}
        onClose={vi.fn()}
        onReload={vi.fn()}
      />,
      { wrapper: MemoryRouter },
    );
    expect(await screen.findByText("2 items that you cannot open use it")).toBeVisible();
    expect(screen.queryByText("Nothing uses this image.")).toBeNull();
    expect(screen.getByRole("button", { name: "Use this file" })).toHaveAttribute("aria-disabled", off);
  });
});
