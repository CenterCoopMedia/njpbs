import { describe, expect, it } from "vitest";
import { tonightReminder } from "../src/lib/tonight-reminder";

const text = (value: string, marks?: object[]) => ({ type: "text", text: value, ...(marks ? { marks } : {}) });
const paragraph = (...content: object[]) => ({ type: "paragraph", content });
const prose = (content: object[], extra: object = {}) => ({
  id: "notice",
  type: "prose",
  visible: true,
  data: { content: { type: "doc", content } },
  ...extra,
});
const headline = (value: string, extra: object = {}) => ({
  id: "notice",
  type: "headline",
  visible: true,
  data: { text: value },
  ...extra,
});
const page = (...blocks: object[]) => tonightReminder("cmsPages", { blocks });
const HIDE = "2027-01-01T04:59:00.000Z";
const REMINDER = 'This page says "Tonight" with the date Nov. 3. Set a time to hide it?';

describe("reminder about a dated notice", () => {
  it("names the word and the date of the Schedule notice", () => {
    expect(page(headline("Tonight's schedule change, Tuesday, Nov. 3"))).toBe(REMINDER);
    expect(page(prose([paragraph(text("Tonight", [{ type: "bold" }]), text(", Nov. 3: a new time"))]))).toBe(REMINDER);
  });

  it.each([
    ["Watch today, March 14", "today", "March 14"],
    ["Dec. 31: live tonight at 8", "tonight", "Dec. 31"],
    ["TODAY ONLY, JULY 4", "TODAY", "JULY 4"],
    ["Join us today, Sept. 9, 2027", "today", "Sept. 9"],
  ])("reads %s", (value, word, date) => {
    expect(page(headline(value))).toBe(`This page says "${word}" with the date ${date}. Set a time to hide it?`);
  });

  it.each([
    "Tonight on NJ PBS",
    "The office is closed Nov. 3",
    "What today's voters said in May 2026",
    "The Today show, 30 minutes",
    "Yesterday, Nov. 3",
  ])("stays quiet for %s", (value) => {
    expect(page(headline(value))).toBeNull();
  });

  it("needs both in the same paragraph", () => {
    expect(page(prose([paragraph(text("Tonight at 8")), paragraph(text("Updated Nov. 3"))]))).toBeNull();
  });

  it("stays quiet when the section or its row has a hide time or is hidden", () => {
    const notice = "Tonight, Nov. 3";
    const row = (extra: object) => ({ id: "row", type: "row", visible: true, data: { columns: [12] }, ...extra });
    const child = headline(notice, { layout: { rowId: "row", column: 0 } });
    expect(page(row({}), child)).toBe(REMINDER);
    expect(page(row({ hideAfter: HIDE }), child)).toBeNull();
    expect(page(row({ visible: false }), child)).toBeNull();
    expect(page(headline(notice, { hideAfter: HIDE }))).toBeNull();
    expect(page(headline(notice, { visible: false }))).toBeNull();
  });

  it("asks only where a hide time is possible", () => {
    const notice = headline("Tonight, Nov. 3");
    expect(tonightReminder("cmsPosts", { blocks: [notice] })).toBeNull();
    expect(page({ ...notice, section: "main" })).toBeNull();
    expect(tonightReminder("cmsPages", {})).toBeNull();
  });
});
