import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { InfoTooltip } from "../src/components/ui/InfoTooltip";
import { installPointerFocusTracking } from "../src/lib/input-modality";

describe("InfoTooltip", () => {
  it("dismisses on an outside tap even when touch has not focused the trigger", () => {
    render(<InfoTooltip label="search visibility" content="This does not make the page private." />);
    const trigger = screen.getByRole("button", { name: "About search visibility" });
    fireEvent.click(trigger);
    expect(screen.getByRole("tooltip", { hidden: true })).toBeInTheDocument();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("tooltip", { hidden: true })).not.toBeInTheDocument();
  });

  it("provides an accessible description and stays open after a touch-style click", () => {
    render(<InfoTooltip label="search visibility" content="This does not make the page private." />);
    const button = screen.getByRole("button", { name: "About search visibility" });
    expect(button).toHaveAttribute("type", "button");
    expect(button).toHaveAccessibleDescription("This does not make the page private.");
    fireEvent.focus(button);
    fireEvent.click(button);
    expect(screen.getByRole("tooltip", { hidden: true })).toHaveTextContent("This does not make the page private.");
    fireEvent.keyDown(button, { key: "Escape" });
    expect(screen.queryByRole("tooltip", { hidden: true })).not.toBeInTheDocument();
  });

  it("keeps help opened by a tap after the touch pointer leaves", () => {
    vi.useFakeTimers();
    const stop = installPointerFocusTracking();
    try {
      render(<InfoTooltip label="search visibility" content="This does not make the page private." />);
      const button = screen.getByRole("button", { name: "About search visibility" });
      fireEvent.pointerEnter(button, { pointerType: "touch" });
      fireEvent.pointerDown(button, { pointerType: "touch" });
      act(() => button.focus());
      fireEvent.click(button);
      fireEvent.pointerLeave(button, { pointerType: "touch" });
      act(() => vi.advanceTimersByTime(200));
      expect(screen.getByRole("tooltip", { hidden: true })).toHaveTextContent("This does not make the page private.");
    } finally {
      stop();
      vi.useRealTimers();
    }
  });

  it("stays open on scroll while its trigger has keyboard focus", () => {
    render(<InfoTooltip label="search visibility" content="This does not make the page private." />);
    const trigger = screen.getByRole("button", { name: "About search visibility" });

    fireEvent.focus(trigger);
    expect(screen.getByRole("tooltip", { hidden: true })).toBeInTheDocument();

    fireEvent.scroll(window);
    expect(screen.getByRole("tooltip", { hidden: true })).toBeInTheDocument();

    fireEvent.keyDown(trigger, { key: "Escape" });
    expect(screen.queryByRole("tooltip", { hidden: true })).not.toBeInTheDocument();
  });
});
