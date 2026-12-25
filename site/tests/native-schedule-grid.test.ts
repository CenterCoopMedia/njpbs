import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createModalDialog } from "../src/lib/dialog";
import * as dom from "../src/lib/native-schedule-dom";
import type { BakedScheduleData } from "../src/lib/schedule-feed";
import { buildScheduleRows, scheduleGridProgramName } from "../src/lib/schedule-timeline";

const fixture = JSON.parse(
  readFileSync(join(process.cwd(), "tests", "fixtures", "schedule-2026-11-15-pbs.json"), "utf8"),
) as BakedScheduleData;
const fixtureDay = fixture.days.broadcast[0]!;
const source = readFileSync(join(process.cwd(), "src", "components", "NativeSchedule.astro"), "utf8");
const panelSource = readFileSync(join(process.cwd(), "src", "components", "ScheduleDayPanel.astro"), "utf8");
const script = source.match(/<script>([\s\S]*?)<\/script>/i)?.[1];
const VIEW_KEY = "njpbs-schedule-view";

// 6:30 p.m. ET on the fixture day, inside Nature (6:00-7:00 p.m.).
const DURING_NATURE = new Date("2026-11-15T18:30:00-05:00");

function runScheduleScript(at: Date): void {
  expect(script).toBeDefined();
  const compiled = ts
    .transpileModule(script!, {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    })
    .outputText.replace(/import\s*\{[\s\S]*?\}\s*from\s*["'][^"']+["'];\s*/g, "");
  const dependencies = {
    ...dom,
    activateInitialScheduleState: () => true,
    createModalDialog,
    millisecondsToNextMinute: () => 60_000,
    resolveNowNextClock: () => ({ fixed: true, at }),
  };
  new Function(...Object.keys(dependencies), compiled)(...Object.values(dependencies));
}

const escapeAttribute = (value: string) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;");

// Mirrors the page for the fixture day: the list buttons carry the details,
// the now-next JSON carries the entries, and the grid starts as an empty
// region that the script fills.
function mount(): HTMLElement {
  const rows = buildScheduleRows(fixtureDay.entries);
  const nowNextData = JSON.stringify([
    {
      date: fixtureDay.date,
      callsign: fixtureDay.callsign,
      entries: fixtureDay.entries.map(({ title, episodeTitle, startsAt, endsAt }) => ({
        title,
        episodeTitle,
        startsAt,
        endsAt,
      })),
    },
  ]).replace(/</g, "\\u003c");
  document.body.innerHTML = `
    <div data-native-schedule data-schedule-active-date="2026-11-15">
      <section data-now-next></section>
      <script type="application/json" data-now-next-data>${nowNextData}</script>
      <div data-schedule-view-toggle role="group" aria-label="Schedule view" hidden>
        <button type="button" data-schedule-view-option="list" aria-pressed="true">List</button>
        <button type="button" data-schedule-view-option="grid" aria-pressed="false">Grid</button>
      </div>
      <div data-schedule-panel-host>
        <section data-schedule-day-panel data-schedule-date="2026-11-15">
          <div data-schedule-timeline>
            ${rows
              .map(
                ({ listing, startMinute, durationMinutes }) => `
              <li data-start="${startMinute}" data-end="${startMinute + durationMinutes}"><button type="button" data-program-details
                data-program-title="${escapeAttribute(listing.title)}"
                data-program-time="${listing.startsAt}"
                data-program-description="${escapeAttribute(listing.description ?? "About")}">${listing.title}</button></li>`,
              )
              .join("")}
          </div>
          <div data-schedule-grid role="region" aria-label="NJ PBS schedule grid"></div>
        </section>
      </div>
      <dialog data-program-dialog aria-labelledby="schedule-dialog-title">
        <h2 id="schedule-dialog-title" tabindex="-1" data-program-dialog-title>Program details</h2>
        <p data-program-dialog-episode hidden></p>
        <button type="button" data-dialog-close>Close</button>
        <p data-program-dialog-time></p>
        <p data-program-dialog-meta></p>
        <p data-program-dialog-episode-description hidden><span data-program-dialog-episode-description-text></span></p>
        <p><span data-program-dialog-description></span></p>
      </dialog>
    </div>
  `;
  return document.querySelector<HTMLElement>("[data-native-schedule]")!;
}

const pressed = (root: HTMLElement) =>
  Array.from(root.querySelectorAll<HTMLElement>("[data-schedule-view-option]")).map(
    (button) => `${button.textContent}:${button.getAttribute("aria-pressed")}`,
  );

afterEach(() => {
  window.localStorage.clear();
  document.body.innerHTML = "";
});

describe("schedule grid blocks", () => {
  it("follow the fixture day in time order, each named with title, start and end", () => {
    const rows = buildScheduleRows(fixtureDay.entries);
    const names = rows.map(({ listing }) => scheduleGridProgramName(listing));

    expect(names.slice(0, 4)).toEqual([
      "The Caverns Sessions, 12:00 a.m. to 12:30 a.m.",
      "The Caverns Sessions, 12:30 a.m. to 1:00 a.m.",
      "Songs at the Center, 1:00 a.m. to 1:30 a.m.",
      "Songs at the Center, 1:30 a.m. to 2:00 a.m.",
    ]);
    expect(names).toContain("Nature, 6:00 p.m. to 7:00 p.m.");
    expect(names.at(-1)).toBe("NOVA, 11:00 p.m. to 12:00 a.m.");
    const starts = rows.map(({ startMinute }) => startMinute);
    expect(starts).toEqual([...starts].sort((a, b) => a - b));
    expect(rows).toHaveLength(fixtureDay.entries.length);
  });

  it("ships an empty labeled region, hidden from no-JavaScript readers", () => {
    expect(panelSource).toMatch(/data-schedule-grid\s+role="region"\s+aria-label=/);
    // Blocks are built in the browser; the server sends no grid blocks.
    expect(panelSource).not.toContain("data-schedule-grid-program");
    expect(source).toMatch(/data-schedule-view-toggle hidden>/);
    // Only the grid view hides the list; without the script nothing sets it.
    expect(source).toMatch(
      /\[data-native-schedule\]\[data-schedule-view="grid"\] \.schedule-timeline \{\s*display: none;/,
    );
    expect(source).toMatch(/\.schedule-grid \{[^}]*display: none;/);
  });
});

describe("schedule view toggle", () => {
  it("starts on the list view and leaves the list untouched", () => {
    const root = mount();
    runScheduleScript(DURING_NATURE);

    expect(root.dataset.scheduleView).toBeUndefined();
    expect(pressed(root)).toEqual(["List:true", "Grid:false"]);
    expect(root.querySelector<HTMLElement>("[data-schedule-view-toggle]")!.hidden).toBe(false);
    expect(root.querySelector<HTMLElement>("[data-schedule-timeline]")!.hidden).toBe(false);
    const current = root.querySelectorAll<HTMLElement>('[data-program-details][aria-current="time"]');
    expect(Array.from(current, ({ dataset }) => dataset.programTitle)).toEqual(["Nature"]);
    expect(window.localStorage.getItem(VIEW_KEY)).toBeNull();
    expect(root.querySelector("[data-schedule-grid]")!.children).toHaveLength(0);
  });

  it("builds the grid from the page data in time order, each block opening its list row", () => {
    const root = mount();
    runScheduleScript(DURING_NATURE);
    root.querySelector<HTMLButtonElement>('[data-schedule-view-option="grid"]')!.click();

    const blocks = Array.from(root.querySelectorAll<HTMLElement>("[data-schedule-grid-program]"));
    expect(blocks).toHaveLength(fixtureDay.entries.length);
    expect(blocks.slice(0, 4).map((block) => block.getAttribute("aria-label"))).toEqual([
      "The Caverns Sessions, 12:00 a.m. to 12:30 a.m.",
      "The Caverns Sessions, 12:30 a.m. to 1:00 a.m.",
      "Songs at the Center, 1:00 a.m. to 1:30 a.m.",
      "Songs at the Center, 1:30 a.m. to 2:00 a.m.",
    ]);
    expect(blocks.at(-1)!.getAttribute("aria-label")).toBe("NOVA, 11:00 p.m. to 12:00 a.m.");
    expect(blocks.every((block) => block.tagName === "BUTTON")).toBe(true);
    const starts = blocks.map((block) => Number(block.dataset.scheduleGridStart));
    expect(starts).toEqual([...starts].sort((a, b) => a - b));
    for (const block of blocks) {
      expect(dom.resolveProgramDetailsSource(block)!.dataset.programTitle).toBe(
        block.querySelector("strong")!.textContent,
      );
    }
    // A second toggle or now-line refresh does not build twice.
    root.querySelector<HTMLButtonElement>('[data-schedule-view-option="grid"]')!.click();
    expect(root.querySelectorAll("[data-schedule-grid-program]")).toHaveLength(blocks.length);
  });

  it("switches to the grid and back, and remembers the choice", () => {
    const root = mount();
    runScheduleScript(DURING_NATURE);

    root.querySelector<HTMLButtonElement>('[data-schedule-view-option="grid"]')!.click();
    expect(root.dataset.scheduleView).toBe("grid");
    expect(pressed(root)).toEqual(["List:false", "Grid:true"]);
    expect(window.localStorage.getItem(VIEW_KEY)).toBe("grid");

    root.querySelector<HTMLButtonElement>('[data-schedule-view-option="list"]')!.click();
    expect(root.dataset.scheduleView).toBeUndefined();
    expect(pressed(root)).toEqual(["List:true", "Grid:false"]);
    expect(window.localStorage.getItem(VIEW_KEY)).toBe("list");
  });

  it("restores a saved grid choice on the next visit", () => {
    window.localStorage.setItem(VIEW_KEY, "grid");
    const root = mount();
    runScheduleScript(DURING_NATURE);

    expect(root.dataset.scheduleView).toBe("grid");
    expect(pressed(root)).toEqual(["List:false", "Grid:true"]);
  });
});

describe("schedule shortcuts", () => {
  it("move the focus to the program on air, and to the first one of primetime, in both views", () => {
    const root = mount();
    root.querySelector(`li[data-start="${20 * 60}"]`)!.setAttribute("data-schedule-primetime", "");
    // The shortcuts draw the day again from its template.
    root.insertAdjacentHTML(
      "beforeend",
      `<button type="button" data-schedule-jump-now>Jump to now</button>
      <button type="button" data-schedule-jump-prime>Primetime</button>
      <button type="button" data-schedule-day data-schedule-date="2026-11-15">Sunday</button>
      <strong data-schedule-active-date></strong>
      <span data-schedule-active-count></span>
      <p data-schedule-announcer></p>
      <select data-schedule-day-select><option value="2026-11-15">Sunday</option></select>
      <template data-schedule-day-template data-schedule-date="2026-11-15" data-schedule-date-label="Sunday"
        data-schedule-count="${fixtureDay.entries.length} programs">
        ${root.querySelector("[data-schedule-panel-host]")!.innerHTML}
      </template>`,
    );
    const scroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    runScheduleScript(DURING_NATURE);
    const focusAfter = (selector: string) => {
      const button = root.querySelector<HTMLButtonElement>(selector)!;
      button.focus();
      button.click();
      return document.activeElement as HTMLElement;
    };

    expect(focusAfter("[data-schedule-jump-now]").dataset.programTime).toBe("2026-11-15T18:00:00-05:00");
    expect(focusAfter("[data-schedule-jump-prime]").dataset.programTime).toBe("2026-11-15T20:00:00-05:00");

    root.querySelector<HTMLButtonElement>('[data-schedule-view-option="grid"]')!.click();
    expect(focusAfter("[data-schedule-jump-now]").getAttribute("aria-label")).toBe("Nature, 6:00 p.m. to 7:00 p.m.");
    expect(focusAfter("[data-schedule-jump-prime]").dataset.scheduleGridStart).toBe(String(20 * 60));
    expect(scroll).toHaveBeenCalledTimes(4);
    scroll.mockRestore();
  });
});

describe("schedule grid now", () => {
  it("marks only the airing program and shows the now line on that day", () => {
    window.localStorage.setItem(VIEW_KEY, "grid");
    const root = mount();
    runScheduleScript(DURING_NATURE);

    const current = Array.from(root.querySelectorAll('[data-schedule-grid-program][aria-current="time"]'));
    expect(current.map((block) => block.getAttribute("aria-label"))).toEqual(["Nature, 6:00 p.m. to 7:00 p.m."]);
    const line = root.querySelector<HTMLElement>("[data-schedule-grid-now-line]")!;
    expect(line.hidden).toBe(false);
    expect(line.style.getPropertyValue("--schedule-grid-start")).toBe(String(18.5 * 60) + ".0");
  });

  it("clears the mark and the line on another day", () => {
    const root = mount();
    dom.setScheduleView(root, "grid");
    dom.updateScheduleGridNow(root, "2026-11-15", DURING_NATURE);
    expect(root.querySelector('[aria-current="time"]')).not.toBeNull();
    dom.updateScheduleGridNow(root, "2026-11-16", DURING_NATURE);

    expect(root.querySelector('[aria-current="time"]')).toBeNull();
    expect(root.querySelector<HTMLElement>("[data-schedule-grid-now-line]")!.hidden).toBe(true);
  });

  it("opens the shared program dialog from a grid block", () => {
    window.localStorage.setItem(VIEW_KEY, "grid");
    const root = mount();
    runScheduleScript(DURING_NATURE);
    const block = root.querySelector<HTMLButtonElement>('[aria-label="NOVA, 7:00 p.m. to 8:00 p.m."]')!;
    block.focus();
    block.click();

    const dialog = root.querySelector<HTMLDialogElement>("[data-program-dialog]")!;
    expect(dialog.open).toBe(true);
    expect(dialog.querySelector("[data-program-dialog-title]")!.textContent).toBe("NOVA");

    dialog.querySelector<HTMLButtonElement>("[data-dialog-close]")!.click();
    expect(document.activeElement).toBe(block);
  });
});
