import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useRef } from "react";
import { SuccessNoticeProvider, useSuccessNotice } from "../src/components/ui/SuccessNoticeRegion";
import { SettingsActions } from "../src/components/SettingsWorkspace";
import { noticeLift, useNoticeClearance } from "../src/lib/notice-clearance";

const box = (top: number, bottom: number, left = 0, right = 400) => ({ top, bottom, left, right });

describe("noticeLift", () => {
  const notice = box(700, 780, 600, 980);

  it("stays in its corner when nothing is under it", () => {
    expect(noticeLift(notice, [])).toBe(0);
  });

  it("moves above a bar that it would cover, with a gap", () => {
    expect(noticeLift(notice, [box(720, 790, 100, 900)])).toBe(68);
  });

  it("stays in its corner beside, below or above a bar", () => {
    expect(noticeLift(notice, [box(720, 790, 0, 600)])).toBe(0);
    expect(noticeLift(notice, [box(200, 300, 0, 980)])).toBe(0);
    expect(noticeLift(notice, [box(780, 800, 0, 980)])).toBe(0);
  });

  it("clears a second bar that the first move would bring it over, in any order", () => {
    const low = box(740, 790, 0, 980);
    const high = box(620, 700, 0, 980);
    expect(noticeLift(notice, [low, high])).toBe(168);
    expect(noticeLift(notice, [high, low])).toBe(168);
  });

  it("never moves the notice off the top of the screen", () => {
    expect(noticeLift(box(90, 170), [box(20, 180)])).toBe(82);
  });
});

describe("the notice and a bar on one page", () => {
  afterEach(() => vi.restoreAllMocks());

  function Bar() {
    const ref = useRef<HTMLDivElement>(null);
    useNoticeClearance(ref);
    return <div data-testid="bar" ref={ref} />;
  }
  function Page({ bar }: { bar: boolean }) {
    const notice = useSuccessNotice();
    return <><button onClick={() => notice.show("Draft saved.")}>Show notice</button>{bar ? <Bar /> : null}</>;
  }
  const page = (bar: boolean) => <SuccessNoticeProvider routeKey="media"><Page bar={bar} /></SuccessNoticeProvider>;

  it("moves up when a bar appears and returns when the bar or the notice goes", () => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const lifted = Number.parseFloat((this as HTMLElement).style.translate?.split(" ")[1] ?? "0") || 0;
      if (this.classList.contains("success-notice-region")) return new DOMRect(600, 700 + lifted, 380, 80);
      if (this.getAttribute("data-testid") === "bar") return new DOMRect(100, 720, 800, 70);
      return new DOMRect();
    });
    const view = render(page(false));
    fireEvent.click(screen.getByRole("button", { name: "Show notice" }));
    const region = screen.getByRole("region", { name: "Notifications" });
    expect(region.style.translate).toBe("");
    view.rerender(page(true));
    expect(region.style.translate).toBe("0 -68px");
    // Measuring again from the moved place gives the same answer.
    act(() => { window.dispatchEvent(new Event("scroll")); });
    expect(region.style.translate).toBe("0 -68px");
    view.rerender(page(false));
    expect(region.style.translate).toBe("");
    view.rerender(page(true));
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(region.style.translate).toBe("");
  });

  it("moves above the Save draft and Publish bar of a settings section", () => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      if (this.classList.contains("success-notice-region")) return new DOMRect(600, 700, 380, 80);
      if (this.classList.contains("settings-section-actions")) return new DOMRect(100, 720, 800, 70);
      return new DOMRect();
    });
    function Section() {
      const notice = useSuccessNotice();
      return <SettingsActions><button onClick={() => notice.show("Draft saved.")}>Save draft</button></SettingsActions>;
    }
    render(<SuccessNoticeProvider routeKey="settings"><Section /></SuccessNoticeProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    expect(screen.getByRole("region", { name: "Notifications" }).style.translate).toBe("0 -68px");
  });
});
