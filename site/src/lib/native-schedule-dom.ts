import {
  PRIMETIME_END_MINUTE,
  PRIMETIME_START_MINUTE,
  buildScheduleHourMarks,
  buildScheduleRows,
  easternStartMinute,
  formatScheduleDateLabel,
  formatScheduleTime,
  scheduleDayLengthMinutes,
  scheduleGridProgramName,
  scheduleLocalHourMinute,
} from "./schedule-timeline.ts";
import { readNowNextDays } from "./schedule-now-next-dom.ts";
import type { ScheduleDay } from "../../../packages/content-core/src/schedule-now-next.ts";
import { resolveScheduleClock, scheduleDateKey } from "./schedule-view.ts";
import { matchesScheduleSearch, normalizeScheduleSearchText } from "./schedule-search.ts";

export interface ScheduleScrollTarget {
  readonly date: string;
  readonly element: HTMLElement;
}

export interface ScheduleSearchSummary {
  readonly query: string;
  readonly showings: number;
  readonly days: number;
}

export interface ScheduleDateGridVisibility {
  readonly isDesktop: boolean;
  readonly isSticky: boolean;
  readonly forceExpanded: boolean;
  readonly preserveFocusedDate: boolean;
}

export interface ScheduleToolbarStickyState {
  readonly sentinelTop: number;
  readonly headerHeight: number;
  readonly datesCollapsed: boolean;
  readonly expandedToolbarHeight: number;
  readonly toolbarHeight: number;
}

export function resolveInitialScheduleDate(dates: readonly string[], search: string, realNow: Date): string | null {
  const first = dates[0] ?? null;
  if (!first) return null;

  const mockTime = new URLSearchParams(search).get("mock-time");
  if (mockTime) {
    const mock = resolveScheduleClock(new Date(Number.NaN), mockTime);
    if (!Number.isNaN(mock.getTime())) {
      const mockDate = scheduleDateKey(mock);
      return dates.includes(mockDate) ? mockDate : null;
    }
  }

  const currentDate = scheduleDateKey(realNow);
  return dates.includes(currentDate) ? currentDate : null;
}

export function activateInitialScheduleState(
  root: HTMLElement,
  dates: readonly string[],
  search: string,
  realNow: Date,
): boolean {
  const selectedDate = resolveInitialScheduleDate(dates, search, realNow);
  if (selectedDate) return activateScheduleDay(root, selectedDate);
  if (dates.length === 0) return false;

  const mockTime = new URLSearchParams(search).get("mock-time");
  return activateExpiredScheduleWindow(root, resolveScheduleClock(realNow, mockTime));
}

export function activateScheduleDay(root: HTMLElement, date: string): boolean {
  if (root.dataset.scheduleWindowExpired === "true") return false;

  const host = root.querySelector<HTMLElement>("[data-schedule-panel-host]");
  const template = findTemplate(root, date);
  const dateLabel = root.querySelector<HTMLElement>("[data-schedule-active-date]");
  const count = root.querySelector<HTMLElement>("[data-schedule-active-count]");
  const announcer = root.querySelector<HTMLElement>("[data-schedule-announcer]");
  const select = root.querySelector<HTMLSelectElement>("[data-schedule-day-select]");
  if (!host || !template || !dateLabel || !count || !announcer || !select) {
    return false;
  }

  const panel = template.content.querySelector<HTMLElement>(`[data-schedule-day-panel][data-schedule-date="${date}"]`);
  const label = template.dataset.scheduleDateLabel;
  const programCount = template.dataset.scheduleCount;
  if (!panel || !label || !programCount) return false;

  host.replaceChildren(panel.cloneNode(true));
  root.querySelectorAll<HTMLElement>("[data-schedule-day]").forEach((button) => {
    if (button.dataset.scheduleDate === date) {
      button.setAttribute("aria-current", "date");
    } else {
      button.removeAttribute("aria-current");
    }
  });
  select.value = date;
  dateLabel.textContent = label;
  count.textContent = programCount;
  announcer.textContent = `Showing ${label}, ${programCount}.`;
  root.dataset.scheduleActiveDate = date;
  delete root.dataset.scheduleWindowExpired;
  setScheduleDayControlsDisabled(root, false);
  setScheduleShortcutsDisabled(root, false);
  return true;
}

export function activateExpiredScheduleWindow(root: HTMLElement, at: Date): boolean {
  const host = root.querySelector<HTMLElement>("[data-schedule-panel-host]");
  const panel = host?.querySelector<HTMLElement>("[data-schedule-day-panel]");
  const dateLabel = root.querySelector<HTMLElement>("[data-schedule-active-date]");
  const count = root.querySelector<HTMLElement>("[data-schedule-active-count]");
  const announcer = root.querySelector<HTMLElement>("[data-schedule-announcer]");
  const select = root.querySelector<HTMLSelectElement>("[data-schedule-day-select]");
  const empty = panel?.querySelector<HTMLElement>("[data-schedule-empty-state]");

  if (!host || !panel || !dateLabel || !count || !announcer || !select || !empty) {
    return false;
  }

  const date = scheduleDateKey(at);
  const label = formatScheduleDateLabel(date);
  const headingMeta = panel.querySelector<HTMLElement>(".schedule-board-heading p");
  const timeline = panel.querySelector<HTMLElement>("[data-schedule-timeline]");
  const kidsList = panel.querySelector<HTMLElement>(".schedule-kids__list");
  const kidsEmpty = panel.querySelector<HTMLElement>("[data-kids-empty-state]");

  panel.dataset.scheduleDate = date;
  panel.setAttribute("aria-label", `NJ PBS schedule for ${label}`);
  if (headingMeta) headingMeta.textContent = "0 programs · current listings unavailable · ET";
  if (timeline) timeline.hidden = true;
  const grid = panel.querySelector<HTMLElement>("[data-schedule-grid]");
  if (grid) grid.hidden = true;
  if (kidsList) kidsList.hidden = true;
  if (kidsEmpty) {
    setKidsUnavailableCopy(kidsEmpty);
    kidsEmpty.hidden = false;
  }
  empty.hidden = false;

  root.querySelectorAll<HTMLElement>("[data-schedule-day]").forEach((button) => {
    button.removeAttribute("aria-current");
  });
  select.selectedIndex = -1;
  dateLabel.textContent = label;
  count.textContent = "0 programs";
  announcer.textContent = `Showing ${label}, 0 programs. Listings are temporarily unavailable.`;
  root.dataset.scheduleActiveDate = date;
  root.dataset.scheduleWindowExpired = "true";
  setScheduleDayControlsDisabled(root, true);
  setScheduleShortcutsDisabled(root, true);
  return true;
}

/**
 * Marks the program on air in the list and in the grid with aria-current="time".
 * Returns its list button or, between two programs, the button of the last one
 * that started. Another day has no mark and returns null.
 */
export function updateScheduleNow(root: HTMLElement, activeDate: string, at: Date): HTMLElement | null {
  updateScheduleGridNow(root, activeDate, at);
  const minute = scheduleDateKey(at) === activeDate ? easternStartMinute(at.toISOString()) : Number.NaN;
  let latest: HTMLElement | null = null;
  root
    .querySelectorAll<HTMLElement>("[data-schedule-panel-host] li[data-start] > [data-program-details]")
    .forEach((button) => {
      const { start, end } = button.parentElement!.dataset;
      if (Number(start) <= minute) latest = button;
      if (Number(start) <= minute && minute < Number(end)) button.setAttribute("aria-current", "time");
      else button.removeAttribute("aria-current");
    });
  return latest;
}

export type ScheduleView = "list" | "grid";

/** Applies the list or grid view. Anything other than "grid" means the list. */
export function setScheduleView(root: HTMLElement, view: string | null | undefined): ScheduleView {
  const next: ScheduleView = view === "grid" ? "grid" : "list";
  if (next === "grid") root.dataset.scheduleView = "grid";
  else delete root.dataset.scheduleView;
  root.querySelectorAll<HTMLElement>("[data-schedule-view-option]").forEach((button) => {
    button.setAttribute("aria-pressed", String(button.dataset.scheduleViewOption === next));
  });
  return next;
}

const scheduleGridDays = new WeakMap<HTMLElement, readonly ScheduleDay[] | null>();

/**
 * Builds the grid for the shown day from the now-next JSON already on the page,
 * once per panel and only in the grid view, so the server sends no grid blocks.
 * Rows come from the same entries and helper as the list, so block N opens list
 * row N.
 */
export function buildScheduleGrid(root: HTMLElement): boolean {
  if (root.dataset.scheduleView !== "grid") return false;
  const panel = root.querySelector<HTMLElement>("[data-schedule-panel-host] [data-schedule-day-panel]");
  const grid = panel?.querySelector<HTMLElement>("[data-schedule-grid]");
  const date = panel?.dataset.scheduleDate;
  if (!grid || !date || grid.hidden) return false;
  if (grid.dataset.scheduleGridBuilt === "true") return true;

  if (!scheduleGridDays.has(root)) {
    const nowNext = root.querySelector<HTMLElement>("[data-now-next]");
    scheduleGridDays.set(root, nowNext ? readNowNextDays(nowNext) : null);
  }
  const day = scheduleGridDays.get(root)?.find((candidate) => candidate.date === date);
  if (!day) return false;

  const doc = root.ownerDocument;
  // Positions go through CSSOM, which a strict style-src policy still allows.
  const element = (
    tag: string,
    className: string,
    attributes: Record<string, string> = {},
    position?: { start: number; span?: number },
  ) => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    if (position) {
      node.style.setProperty("--schedule-grid-start", String(position.start));
      if (position.span !== undefined) node.style.setProperty("--schedule-grid-span", String(position.span));
    }
    return node;
  };
  const dayLength = scheduleDayLengthMinutes(date);
  const primeStart = scheduleLocalHourMinute(date, PRIMETIME_START_MINUTE / 60);
  const primeEnd = scheduleLocalHourMinute(date, PRIMETIME_END_MINUTE / 60);

  // Half-hour labels follow the DST-aware hour marks, so a 23- or 25-hour day lines up.
  const times = element("div", "schedule-grid__times", { "aria-hidden": "true" });
  for (const mark of buildScheduleHourMarks(date)) {
    for (const [minute, label] of [
      [mark.minute, mark.label],
      [mark.minute + 30, mark.label.replace(":00", ":30")],
    ] as const) {
      if (minute >= dayLength) continue;
      const span = element("span", "", {}, { start: minute });
      span.textContent = label;
      times.append(span);
    }
  }

  const channel = element("div", "schedule-grid__channel", { "aria-hidden": "true" });
  const channelName = doc.createElement("strong");
  channelName.textContent = "NJ PBS";
  const callsign = doc.createElement("span");
  callsign.textContent = "WNJT";
  channel.append(channelName, callsign);

  const primetime = element(
    "div",
    "schedule-grid__primetime",
    {
      "data-schedule-grid-primetime": "",
      "aria-hidden": "true",
    },
    { start: primeStart, span: primeEnd - primeStart },
  );

  const row = element("ol", "schedule-grid__row", { "aria-label": "NJ PBS broadcast, WNJT" });
  buildScheduleRows(day.entries).forEach(({ listing, startMinute, durationMinutes }, index) => {
    const slot = element("li", "schedule-grid__slot", {}, { start: startMinute, span: durationMinutes });
    const name = scheduleGridProgramName(listing);
    const block = element(
      "button",
      durationMinutes < 15 ? "schedule-grid__program schedule-grid__program--short" : "schedule-grid__program",
      {
        type: "button",
        "data-schedule-grid-program": String(index),
        "data-schedule-grid-start": String(startMinute),
        "data-schedule-grid-end": String(startMinute + durationMinutes),
        "aria-label": name,
        title: name,
      },
    );
    const title = doc.createElement("strong");
    title.textContent = listing.title;
    const time = doc.createElement("time");
    time.dateTime = listing.startsAt;
    time.textContent = formatScheduleTime(listing.startsAt);
    block.append(title, time);
    slot.append(block);
    row.append(slot);
  });

  const nowLine = element("div", "schedule-grid__now-line", {
    "data-schedule-grid-now-line": "",
    "aria-hidden": "true",
  });
  nowLine.hidden = true;
  const track = element("div", "schedule-grid__track");
  track.append(times, channel, primetime, row, nowLine);
  grid.style.setProperty("--schedule-grid-minutes", String(dayLength));
  grid.replaceChildren(track);
  grid.dataset.scheduleGridBuilt = "true";
  return true;
}

/**
 * Moves the "now" line on the grid and marks the airing program with
 * aria-current="time". Clears both on any other day.
 */
export function updateScheduleGridNow(root: HTMLElement, activeDate: string, at: Date): boolean {
  buildScheduleGrid(root);
  const grid = root.querySelector<HTMLElement>("[data-schedule-panel-host] [data-schedule-grid]");
  const line = grid?.querySelector<HTMLElement>("[data-schedule-grid-now-line]");
  if (!grid || !line) return false;
  const minute = scheduleDateKey(at) === activeDate ? easternStartMinute(at.toISOString()) : Number.NaN;
  const isToday = Number.isFinite(minute);
  line.hidden = !isToday;
  if (isToday) line.style.setProperty("--schedule-grid-start", minute.toFixed(1));
  grid.querySelectorAll<HTMLElement>("[data-schedule-grid-program]").forEach((block) => {
    const start = Number(block.dataset.scheduleGridStart);
    const end = Number(block.dataset.scheduleGridEnd);
    if (isToday && start <= minute && minute < end) block.setAttribute("aria-current", "time");
    else block.removeAttribute("aria-current");
  });
  return isToday;
}

/**
 * Scrolls the grid sideways. For "now" the airing program starts at the left
 * edge, unless that would push the "now" line past three quarters of the view.
 * On a day without a "now" line it goes to midnight. The jump is instant: a
 * smooth scroll across many hours is slow and moves a lot.
 */
export function scrollScheduleGrid(root: HTMLElement, target: "now" | "primetime"): boolean {
  if (root.dataset.scheduleView !== "grid") return false;
  const grid = root.querySelector<HTMLElement>("[data-schedule-panel-host] [data-schedule-grid]");
  if (!grid) return false;
  const channelWidth = grid.querySelector<HTMLElement>(".schedule-grid__channel")?.getBoundingClientRect().width ?? 0;
  const view = grid.clientWidth - channelWidth;
  // Distance of an element from the left of the time area, in scroll units.
  const offset = (element: HTMLElement | null) =>
    element
      ? grid.scrollLeft + element.getBoundingClientRect().left - grid.getBoundingClientRect().left - channelWidth
      : null;

  let left = 0;
  if (target === "primetime") {
    left = (offset(grid.querySelector("[data-schedule-grid-primetime]")) ?? 0) - 8;
  } else {
    const now = offset(grid.querySelector("[data-schedule-grid-now-line]:not([hidden])"));
    const current = offset(grid.querySelector('[data-schedule-grid-program][aria-current="time"]'));
    if (now !== null) {
      left = current !== null && now - current <= view * 0.75 ? current - 8 : now - view * 0.25;
    }
  }
  grid.scrollLeft = Math.max(0, left);
  return true;
}

/** The list button that carries a program's details, for a list or grid control. */
export function resolveProgramDetailsSource(control: HTMLElement): HTMLElement | null {
  if (control.hasAttribute("data-program-details")) return control;
  const index = Number(control.dataset.scheduleGridProgram);
  const panel = control.closest<HTMLElement>("[data-schedule-day-panel]");
  if (!panel || !Number.isInteger(index)) return null;
  return panel.querySelectorAll<HTMLElement>("[data-program-details]")[index] ?? null;
}

/** The reverse: the control of a list row in the view on the page, a list button or a grid block. */
export function resolveProgramControl(root: HTMLElement, row: HTMLElement): HTMLElement | null {
  const button = row.closest("li")?.querySelector<HTMLElement>("[data-program-details]");
  if (!button || root.dataset.scheduleView !== "grid") return button ?? null;
  const panel = button.closest<HTMLElement>("[data-schedule-day-panel]");
  const index = Array.from(panel?.querySelectorAll("[data-program-details]") ?? []).indexOf(button);
  return panel?.querySelector<HTMLElement>(`[data-schedule-grid-program="${index}"]`) ?? null;
}

export function resolveJumpToNowTarget(
  root: HTMLElement,
  dates: readonly string[],
  at: Date,
): ScheduleScrollTarget | null {
  const date = scheduleDateKey(at);
  if (!dates.includes(date) || !activateScheduleDay(root, date)) return null;
  const element = updateScheduleNow(root, date, at);
  return element ? { date, element } : null;
}

export function resolvePrimetimeTarget(root: HTMLElement, date: string): ScheduleScrollTarget | null {
  if (!activateScheduleDay(root, date)) return null;
  const element = root.querySelector<HTMLElement>("[data-schedule-primetime]");
  return element ? { date, element } : null;
}

export function getScheduleScrollBehavior(root: HTMLElement, prefersReducedMotion: boolean): ScrollBehavior {
  const motionOff = root.ownerDocument.documentElement.getAttribute("data-motion") === "off";
  return prefersReducedMotion || motionOff ? "auto" : "smooth";
}

export function resolveScheduleToolbarSticky(state: ScheduleToolbarStickyState): boolean {
  const stickyThreshold = state.headerHeight + 1;
  if (state.sentinelTop <= stickyThreshold) return true;
  if (!state.datesCollapsed) return false;

  const collapsedHeightDelta = Math.max(0, state.expandedToolbarHeight - state.toolbarHeight);
  return state.sentinelTop <= stickyThreshold + collapsedHeightDelta;
}

export function updateScheduleDateGridVisibility(root: HTMLElement, state: ScheduleDateGridVisibility): boolean {
  const grid = root.querySelector<HTMLElement>("[data-schedule-date-grid]");
  const toggle = root.querySelector<HTMLButtonElement>("[data-schedule-dates-toggle]");
  if (!grid || !toggle) return false;

  const focusWithinDates = state.preserveFocusedDate && grid.contains(root.ownerDocument.activeElement);
  const collapsed = state.isDesktop && state.isSticky && !state.forceExpanded && !focusWithinDates;
  const hideToggle = !state.isDesktop || !state.isSticky;
  const moveFocusFromCollapsedDate = collapsed && grid.contains(root.ownerDocument.activeElement);

  if (hideToggle && root.ownerDocument.activeElement === toggle) {
    const select = root.querySelector<HTMLSelectElement>("[data-schedule-day-select]");
    const heading = root.querySelector<HTMLElement>("#schedule-page-title");
    const toolbar = root.querySelector<HTMLElement>("[data-schedule-day-switcher]");
    const headingRect = heading?.getBoundingClientRect();
    const viewportHeight = root.ownerDocument.defaultView?.innerHeight ?? 0;
    const headingIsVisible = Boolean(headingRect && headingRect.bottom > 0 && headingRect.top < viewportHeight);
    const focusTarget =
      !state.isDesktop && select && !select.disabled ? select : headingIsVisible ? heading : (toolbar ?? heading);
    focusTarget?.focus({ preventScroll: true });
  }

  root.dataset.scheduleDatesCollapsed = collapsed ? "true" : "false";
  toggle.hidden = hideToggle;
  toggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
  toggle.textContent = collapsed ? "Show dates" : "Hide dates";
  if (moveFocusFromCollapsedDate) toggle.focus({ preventScroll: true });
  return collapsed;
}

export function updateScheduleSearch(root: HTMLElement, value: string): ScheduleSearchSummary | null {
  const input = root.querySelector<HTMLInputElement>("[data-schedule-search-input]");
  const clear = root.querySelector<HTMLButtonElement>("[data-schedule-search-clear]");
  const status = root.querySelector<HTMLElement>("[data-schedule-search-status]");
  const host = root.querySelector<HTMLElement>("[data-schedule-panel-host]");
  const results = root.querySelector<HTMLElement>("[data-schedule-search-results]");
  const groups = root.querySelector<HTMLElement>("[data-schedule-search-groups]");
  const empty = root.querySelector<HTMLElement>("[data-schedule-search-empty]");
  const emptyCopy = root.querySelector<HTMLElement>("[data-schedule-search-empty-copy]");
  if (!input || !clear || !status || !host || !results || !groups || !empty || !emptyCopy) {
    return null;
  }

  const query = normalizeScheduleSearchText(value);
  input.value = value;
  if (!query) {
    clearScheduleSearch(root);
    return { query: "", showings: 0, days: 0 };
  }

  groups.replaceChildren();
  let showings = 0;
  let days = 0;
  const templates = root.querySelectorAll<HTMLTemplateElement>("template[data-schedule-day-template]");

  for (const template of templates) {
    const date = template.dataset.scheduleDate;
    const dateLabel = template.dataset.scheduleDateLabel;
    if (!date || !dateLabel) continue;

    const matches = Array.from(template.content.querySelectorAll<HTMLElement>("[data-program-details]")).filter(
      (button) =>
        matchesScheduleSearch(
          {
            title: button.dataset.programTitle ?? "",
            episodeTitle: button.dataset.programEpisode,
          },
          query,
        ),
    );
    if (matches.length === 0) continue;

    days += 1;
    showings += matches.length;
    groups.append(buildScheduleSearchGroup(root.ownerDocument, date, dateLabel, matches));
  }

  host.hidden = true;
  results.hidden = false;
  clear.hidden = false;
  empty.hidden = showings > 0;
  if (showings === 0) {
    status.textContent = `No showings found for “${query}.”`;
    emptyCopy.textContent = `${status.textContent} Try another program or episode title.`;
  } else {
    status.textContent = formatScheduleSearchSummary(showings, days);
    emptyCopy.textContent = "";
  }

  return { query, showings, days };
}

export function clearScheduleSearch(root: HTMLElement): boolean {
  const input = root.querySelector<HTMLInputElement>("[data-schedule-search-input]");
  const clear = root.querySelector<HTMLButtonElement>("[data-schedule-search-clear]");
  const status = root.querySelector<HTMLElement>("[data-schedule-search-status]");
  const host = root.querySelector<HTMLElement>("[data-schedule-panel-host]");
  const results = root.querySelector<HTMLElement>("[data-schedule-search-results]");
  const groups = root.querySelector<HTMLElement>("[data-schedule-search-groups]");
  const empty = root.querySelector<HTMLElement>("[data-schedule-search-empty]");
  const templates = root.querySelectorAll("template[data-schedule-day-template]");
  if (!input || !clear || !status || !host || !results || !groups || !empty) {
    return false;
  }

  input.value = "";
  clear.hidden = true;
  host.hidden = false;
  results.hidden = true;
  groups.replaceChildren();
  empty.hidden = true;
  status.textContent = `Search all ${templates.length} days.`;
  return true;
}

/**
 * Fill the program dialog from a schedule button's data attributes.
 *
 * Populating only. Opening belongs to the caller, which holds the modal
 * controller and, unlike this function, knows which button was pressed -- the
 * controller needs that element to return focus there on close. Returns false
 * when the markup or the button is missing a required piece, so the caller can
 * decline to open a dialog it would show empty.
 */
export function populateProgramDialog(dialog: HTMLDialogElement, button: HTMLElement): boolean {
  const title = dialog.querySelector<HTMLElement>("[data-program-dialog-title]");
  const episode = dialog.querySelector<HTMLElement>("[data-program-dialog-episode]");
  const time = dialog.querySelector<HTMLElement>("[data-program-dialog-time]");
  const meta = dialog.querySelector<HTMLElement>("[data-program-dialog-meta]");
  const description = dialog.querySelector<HTMLElement>("[data-program-dialog-description]");
  const episodeDescription = dialog.querySelector<HTMLElement>("[data-program-dialog-episode-description]");
  const episodeDescriptionText = dialog.querySelector<HTMLElement>("[data-program-dialog-episode-description-text]");
  const programTitle = button.dataset.programTitle;
  if (
    !title ||
    !episode ||
    !time ||
    !meta ||
    !description ||
    !episodeDescription ||
    !episodeDescriptionText ||
    !programTitle
  ) {
    return false;
  }

  title.textContent = programTitle;
  episode.textContent = button.dataset.programEpisode ?? "";
  episode.hidden = !button.dataset.programEpisode;
  time.textContent = button.dataset.programTime ?? "Time unavailable";
  meta.textContent = button.dataset.programMeta ?? "Program details unavailable";
  // What this airing is about goes first, because that is the question a viewer
  // deciding whether to watch tonight is asking. The series blurb stays underneath
  // for anyone meeting the show for the first time. The text lands on the inner
  // span so the sr-only label naming which paragraph is which survives the write.
  episodeDescriptionText.textContent = button.dataset.programEpisodeDescription ?? "";
  episodeDescription.hidden = !button.dataset.programEpisodeDescription;
  description.textContent = button.dataset.programDescription ?? "A program description is not available in the feed.";

  return true;
}

function findTemplate(root: HTMLElement, date: string): HTMLTemplateElement | null {
  return (
    Array.from(root.querySelectorAll<HTMLTemplateElement>("template[data-schedule-day-template]")).find(
      (template) => template.dataset.scheduleDate === date,
    ) ?? null
  );
}

function buildScheduleSearchGroup(
  document: Document,
  date: string,
  dateLabel: string,
  matches: readonly HTMLElement[],
): HTMLElement {
  const group = document.createElement("section");
  group.className = "schedule-search-group";
  group.dataset.scheduleSearchGroup = "";
  group.setAttribute("aria-labelledby", `schedule-search-day-${date}`);

  const heading = document.createElement("h3");
  heading.id = `schedule-search-day-${date}`;
  heading.textContent = dateLabel;
  const count = document.createElement("p");
  count.textContent = `${matches.length} ${matches.length === 1 ? "showing" : "showings"}`;
  const headingRow = document.createElement("div");
  headingRow.className = "schedule-search-group__heading";
  headingRow.append(heading, count);

  const list = document.createElement("ol");
  list.className = "schedule-search-group__list";
  for (const match of matches) {
    const item = document.createElement("li");
    item.dataset.scheduleSearchResult = "";
    const button = match.cloneNode(true) as HTMLElement;
    button.classList.add("schedule-search-result__button");
    item.append(button);
    list.append(item);
  }

  group.append(headingRow, list);
  return group;
}

function formatScheduleSearchSummary(showings: number, days: number): string {
  if (showings === 1) return "1 showing on 1 day.";
  if (days === 1) return `${showings} showings on 1 day.`;
  return `${showings} showings across ${days} days.`;
}

function setScheduleShortcutsDisabled(root: HTMLElement, disabled: boolean): void {
  root.querySelectorAll<HTMLButtonElement>("[data-schedule-jump-now], [data-schedule-jump-prime]").forEach((button) => {
    button.disabled = disabled;
  });
}

function setScheduleDayControlsDisabled(root: HTMLElement, disabled: boolean): void {
  root.querySelectorAll<HTMLButtonElement>("[data-schedule-day]").forEach((button) => {
    button.disabled = disabled;
  });

  const select = root.querySelector<HTMLSelectElement>("[data-schedule-day-select]");
  if (select) select.disabled = disabled;
}

function setKidsUnavailableCopy(kidsEmpty: HTMLElement): void {
  const headline = kidsEmpty.querySelector<HTMLElement>("strong");
  const detail = kidsEmpty.querySelector<HTMLElement>("span");
  if (headline && detail) {
    headline.textContent = "Kids listings are temporarily unavailable.";
    detail.textContent = "PBS Kids 24/7 livestream is still available.";
    return;
  }

  kidsEmpty.textContent = "Kids listings are temporarily unavailable. PBS Kids 24/7 livestream is still available.";
}
