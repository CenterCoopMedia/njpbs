// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import captured from "./fixtures/schedule-2026-11-15-pbs.json";
import november23 from "./fixtures/schedule-2026-11-23-pbs.json";
import november from "../src/data/schedule-corrections-2026-11.json";
import december from "../src/data/schedule-corrections-2026-12.json";
import { applyScheduleCorrections, sameScheduleProgram, scheduleEpisodeDiffers } from "../src/lib/schedule-corrections";
import type { BakedScheduleData } from "../src/lib/schedule-feed";
import { getEtBroadcastDates, main } from "../scripts/sync-schedule.mjs";

const input = captured as BakedScheduleData;
function windowAt(date: string): BakedScheduleData {
  return {
    ...input,
    request: { station: "WNJT", dates: getEtBroadcastDates(new Date(`${date}T12:00:00Z`)) },
    days: { broadcast: [], kids: [] },
  };
}

describe("approved November and December lineups", () => {
  it("records the revised Que Pasa NJ episode codes at the approved Eastern slots", () => {
    const dates = [...november.workbook.days, ...december.days];
    for (const [date, start, code] of [
      ["2026-11-26", "20:00", "701"],
      ["2026-12-02", "06:00", "701"],
      ["2026-12-03", "20:00", "709"],
      ["2026-12-09", "06:00", "709"],
      ["2026-12-10", "20:00", "702"],
      ["2026-12-16", "06:00", "702"],
      ["2026-12-17", "20:00", "710"],
      ["2026-12-23", "06:00", "710"],
      ["2026-12-24", "20:00", "705"],
      ["2026-12-30", "06:00", "705"],
      ["2026-12-31", "20:00", "704"],
    ]) {
      const entry = dates.find((day) => day.date === date)?.entries.find((item) => item.startTime === start);
      expect(entry, date).toMatchObject({
        title: "Que Pasa NJ",
        episodeCode: code,
        endTime: start === "06:00" ? "06:30" : "20:30",
      });
    }
  });

  it("publishes the four replacement airings in the December 28 and 29 blocks", () => {
    const corrected = applyScheduleCorrections(windowAt("2026-12-28"));
    for (const [date, times] of [
      ["2026-12-28", ["20:30", "21:30", "22:00", "22:30", "23:00"]],
      ["2026-12-29", ["00:00", "01:00", "01:30", "02:00", "02:30"]],
    ] as const) {
      const instant = (time: string) => `${date}T${time}:00-05:00`;
      const day = corrected.days.broadcast.find((item) => item.date === date)!;
      const actual = day.entries.filter(
        (entry) => entry.startsAt >= instant(times[0]) && entry.startsAt < instant(times[4]),
      );
      expect(day.sourceRevision).toBe(date === "2026-12-29" ? "2026-12-09" : "2026-11-20");
      expect(actual.map(({ title, startsAt, endsAt, isKids }) => ({ title, startsAt, endsAt, isKids }))).toEqual(
        times.slice(0, -1).map((time, i) => ({
          title: i === 0 ? "Grandma Stand" : "How We Grieve",
          startsAt: instant(time),
          endsAt: instant(times[i + 1]),
          isKids: false,
        })),
      );
      expect(actual.every((entry) => entry.episodeTitle === undefined)).toBe(true);
      expect(
        december.days
          .find((item) => item.date === date)
          ?.entries.filter((entry) => entry.title === "How We Grieve")
          .map((entry) => entry.episodeCode),
      ).toEqual(["101", "102", "103"]);
    }
  });

  it("replaces the confirmed November 15 error and retains matching PBS details", () => {
    const original = input.days.broadcast[0];
    const corrected = applyScheduleCorrections(input).days.broadcast.find((day) => day.date === "2026-11-15")!;
    const at = (time: string) => corrected.entries.find((entry) => entry.startsAt.includes(`T${time}:`))!;
    expect(original.entries.find((entry) => entry.startsAt.includes("T09:00:"))?.title).toBe("Inside the NJAC");
    expect(at("09:00")).toMatchObject({
      title: "Live From the LBJ Library With Mark Updegrove",
      startsAt: "2026-11-15T09:00:00-05:00",
      endsAt: "2026-11-15T09:30:00-05:00",
      programId: null,
      cid: null,
    });
    expect(at("09:00")).not.toHaveProperty("episodeDescription");
    expect(at("09:00")).not.toHaveProperty("description");
    const motorWeek = original.entries.find((entry) => entry.startsAt.includes("T06:00:"))!;
    expect(at("06:00")).toMatchObject({
      episodeTitle: motorWeek.episodeTitle,
      episodeDescription: motorWeek.episodeDescription,
      description: motorWeek.description,
      programId: motorWeek.programId,
      cid: motorWeek.cid,
    });
    expect(at("11:00")).toMatchObject({ episodeNumber: 2979, episodeTitle: "Chris Brancato; Allan Wylie" });
    const truncated = original.entries.find((entry) => entry.startsAt.includes("T16:00:"))!;
    expect(at("16:00")).toMatchObject({
      title: "Remember Them with Steve Adubato and Jacqui Tricarico",
      programId: truncated.programId,
    });
    expect(at("16:00").description).toBe(truncated.description);
    expect(at("16:00").episodeDescription).toBe(truncated.episodeDescription);
    expect(applyScheduleCorrections(applyScheduleCorrections(input))).toEqual(applyScheduleCorrections(input));
  });

  it("recognizes the observed title variants without merging different programs", () => {
    for (const [pbs, workbook] of [
      ["The Tuskegee Airmen: Return to Ramitelli", "Tuskegee Airmen: Return to Ramitelli"],
      ["Rick Steves' Europe: A Symphonic Journey", "Rick Steves' Europe"],
      ["Remember Them with Steve Adubato and Jacqui Tricar", "Remember Them with Steve Adubato and Jacqui Tricarico"],
    ])
      expect(sameScheduleProgram(pbs, workbook)).toBe(true);
    expect(sameScheduleProgram("Inside the NJAC", "Live From the LBJ Library With Mark Updegrove")).toBe(false);
    expect(sameScheduleProgram("Nature Cat", "Nature")).toBe(false);
    const changed = {
      ...input,
      days: {
        ...input.days,
        broadcast: input.days.broadcast.map((day) => ({
          ...day,
          entries: day.entries.map((entry) =>
            entry.startsAt.includes("T06:00:") ? { ...entry, title: "The MotorWeek" } : entry,
          ),
        })),
      },
    };
    expect(
      applyScheduleCorrections(changed)
        .days.broadcast.find((day) => day.date === "2026-11-15")!
        .entries.find((entry) => entry.startsAt.includes("T06:00:"))?.title,
    ).toBe("The MotorWeek");
  });

  it("compares episode titles and keeps house numbers separate from PBS episode identities", () => {
    const before = input.days.broadcast[0].entries[0];
    expect(before).toMatchObject({
      title: "The Caverns Sessions",
      seasonNumber: 5,
      episodeNumber: 1,
      episodeTitle: "Jeff Tweedy",
    });
    const after = applyScheduleCorrections(input).days.broadcast.find((day) => day.date === "2026-11-15")!.entries[0];
    expect(after).toMatchObject({
      title: before.title,
      description: before.description,
      programId: before.programId,
      seasonNumber: 5,
      episodeNumber: 1,
      cid: before.cid,
      episodeTitle: before.episodeTitle,
      episodeDescription: before.episodeDescription,
    });
    expect(scheduleEpisodeDiffers({ episodeTitle: "John McEuen and Wyatt Ellis" }, "JOHN MCEUEN AND WYATT ELLIS")).toBe(
      false,
    );
    expect(scheduleEpisodeDiffers({ episodeTitle: "Jeff Tweedy" }, "JOHN MCEUEN AND WYATT ELLIS")).toBe(true);
    expect(scheduleEpisodeDiffers({ episodeTitle: "Jeff Tweedy" }, undefined)).toBe(false);
    for (const [pbs, workbook] of [
      ["Tiger Island Part II", "TIGER ISLAND PART 2"],
      ["Maigret's Revolver, Part One", "MAIGRET'S REVOLVER, Part 1"],
      ["Sebastián Yatra", "SEBASTIAN YATRA"],
      ["Tragedy Plus Time Equals Comedy", "TRAGEDY+TIME= COMEDY"],
      ["Man of the Year", "THE MAN OF THE YEAR"],
    ])
      expect(scheduleEpisodeDiffers({ episodeTitle: pbs }, workbook)).toBe(false);
    const damaged = {
      ...input,
      days: {
        ...input.days,
        broadcast: input.days.broadcast.map((day) => ({
          ...day,
          entries: day.entries.map((entry) =>
            entry.startsAt.includes("T02:00:")
              ? { ...entry, episodeTitle: before.episodeTitle, episodeDescription: before.episodeDescription }
              : entry,
          ),
        })),
      },
    };
    const repaired = applyScheduleCorrections(damaged)
      .days.broadcast.find((day) => day.date === "2026-11-15")!
      .entries.find((entry) => entry.startsAt.includes("T02:00:"))!;
    expect(repaired).toMatchObject({
      title: "Woodsongs",
      episodeTitle: "JOHN MCEUEN AND WYATT ELLIS",
      seasonNumber: null,
      episodeNumber: null,
      cid: null,
    });
    expect(repaired).not.toHaveProperty("episodeDescription");
    expect(repaired).not.toHaveProperty("airingType");
    expect(applyScheduleCorrections(applyScheduleCorrections(damaged))).toEqual(applyScheduleCorrections(damaged));
  });

  it("keeps internal fill and feed notes out of public listings without losing part names", () => {
    const source = november23 as BakedScheduleData;
    const original = source.days.broadcast[0].entries[0];
    const corrected = applyScheduleCorrections(source);
    const airing = corrected.days.broadcast
      .find((day) => day.date === "2026-11-23")!
      .entries.find((entry) => entry.startsAt.includes("T20:30:"))!;
    expect(airing).toMatchObject({
      title: "The American Revolution: Timing to be confirmed",
      endsAt: "2026-11-23T23:00:00-05:00",
      description: original.description,
      episodeTitle: original.episodeTitle,
      episodeDescription: original.episodeDescription,
      cid: original.cid,
    });
    expect(applyScheduleCorrections(corrected)).toEqual(corrected);
    for (const date of ["2026-11-01", "2026-12-01"]) {
      const output = applyScheduleCorrections(windowAt(date));
      expect(
        output.days.broadcast
          .flatMap((day) => day.entries)
          .some((entry) =>
            /\bFill\b|FED\. EAR\./.test(`${entry.title} ${entry.episodeTitle ?? ""} ${entry.description ?? ""}`),
          ),
      ).toBe(false);
    }
    const entries = november.workbook.days.flatMap((day) => day.entries);
    expect(entries.find((entry) => entry.episodeCode === "5650")?.episodeTitle).toBe("MAIGRET'S REVOLVER, Part 1");
    expect(entries.find((entry) => entry.episodeCode === "5651")?.episodeTitle).toBe("MAIGRET'S REVOLVER, Part 2");
    expect(
      entries.find((entry) => entry.title === "Weathered: Earth's Extremes" && entry.episodeCode === "105")
        ?.episodeTitle,
    ).toBe("NOT BUSINESS AS USUAL");
  });

  it("covers each source day continuously, including the 25-hour November 1", () => {
    expect(november.workbook.source.sha256).toBe("838d4231219e840647d8018261e165149d965b042b7cbb5be293631efc1c3a89");
    expect(december.source.sha256).toBe("b79698acfe092fa9614167a6fcfff07e943f7b18eb9d31457c8dd0f49bbdf479");
    for (const [date, count] of [
      ["2026-11-01", 30],
      ["2026-12-01", 31],
    ] as const) {
      const corrected = applyScheduleCorrections(windowAt(date));
      expect(corrected.days.broadcast).toHaveLength(count);
      for (const day of corrected.days.broadcast) {
        let end = Date.parse(day.entries[0].startsAt);
        for (const entry of day.entries) {
          expect(Date.parse(entry.startsAt), `${day.date} ${entry.title}`).toBe(end);
          expect(Date.parse(entry.endsAt)).toBeGreaterThan(end);
          end = Date.parse(entry.endsAt);
        }
        expect(end - Date.parse(day.entries[0].startsAt)).toBe(day.date === "2026-11-01" ? 90_000_000 : 86_400_000);
        expect(corrected.days.kids.find((item) => item.date === day.date)?.entries).toEqual(
          day.entries.map((entry) => ({ ...entry, feedKind: "kids" })),
        );
      }
    }
    const december18 = applyScheduleCorrections(windowAt("2026-12-01")).days.broadcast.find(
      (day) => day.date === "2026-12-18",
    )!;
    expect(december18.entries.find((entry) => entry.startsAt.includes("T20:30:"))).toMatchObject({
      title: "Death in Paradise / Miss Fisher's Murder Mysteries / Sister Boniface Mysteries: Timing to be confirmed",
      endsAt: "2026-12-18T23:00:00-05:00",
      cid: null,
    });
    expect(
      applyScheduleCorrections(windowAt("2026-12-01"))
        .days.broadcast.find((day) => day.date === "2026-12-17")!
        .entries.find((entry) => entry.startsAt.includes("T13:30:")),
    ).toMatchObject({
      title: "Downton Abbey on Masterpiece / Miss Scarlet and the Duke on Masterpiece: Timing to be confirmed",
      endsAt: "2026-12-17T16:00:00-05:00",
      cid: null,
    });
    expect(applyScheduleCorrections(windowAt("2026-11-30")).request.dates).toHaveLength(43);
    expect(applyScheduleCorrections(windowAt("2026-12-31")).request.dates).toHaveLength(44);
    const january = windowAt("2027-01-01");
    expect(applyScheduleCorrections(january)).toBe(january);
  });

  it("applies the four approved December changes at their Eastern times", () => {
    const output = applyScheduleCorrections(windowAt("2026-12-01"));
    const lifeline = "Lifeline: Pearl Harbor's Unknown Hero";
    const hanukkah = "A Celebration of Hanukkah";
    const london = "Destination London: Preparing for the Parade";
    const expected = [
      { date: "2026-12-03", start: "21:30", end: "23:00", slots: [[lifeline, "21:30", "23:00"]] },
      { date: "2026-12-04", start: "01:00", end: "02:30", slots: [[lifeline, "01:00", "02:30"]] },
      {
        date: "2026-12-10",
        start: "21:30",
        end: "23:00",
        slots: [
          [hanukkah, "21:30", "22:30"],
          [london, "22:30", "23:00"],
        ],
      },
      {
        date: "2026-12-11",
        start: "01:00",
        end: "02:30",
        slots: [
          [hanukkah, "01:00", "02:00"],
          [london, "02:00", "02:30"],
        ],
      },
    ];
    for (const { date, start, end, slots } of expected) {
      const from = `${date}T${start}:00-05:00`;
      const until = `${date}T${end}:00-05:00`;
      const day = output.days.broadcast.find((item) => item.date === date)!;
      expect(day.sourceRevision).toBe("2026-11-16");
      expect(
        day.entries
          .filter((entry) => entry.startsAt < until && entry.endsAt > from)
          .map((entry) => [entry.title, entry.startsAt, entry.endsAt, entry.isKids]),
      ).toEqual(
        slots.map(([title, startsAt, endsAt]) => [
          title,
          `${date}T${startsAt}:00-05:00`,
          `${date}T${endsAt}:00-05:00`,
          false,
        ]),
      );
    }
  });

  it("shows Think Tank #828 without the feed's old episode details in the six December slots", () => {
    const description = "Steve Adubato holds four-person round table discussions that explore issues facing society.";
    const slots = [
      ["2026-12-26", "05:30"],
      ["2026-12-26", "08:30"],
      ["2026-12-27", "05:30"],
      ["2026-12-27", "08:30"],
      ["2026-12-27", "11:30"],
      ["2026-12-29", "06:00"],
    ];
    const feedDay = (date: string, times: readonly string[]) => ({
      date,
      callsign: "wnjt",
      kind: "broadcast" as const,
      feedCid: "4211290e-ce30-49e5-9be1-2c412c5b3278",
      timeZone: "America/New_York" as const,
      entries: times.map((time) => ({
        title: "Think Tank With Steve Adubato",
        description,
        episodeTitle: "Episode 826",
        episodeDescription: "The replaced episode.",
        seasonNumber: null,
        episodeNumber: 826,
        nolaRoot: null,
        programId: 25242,
        programExternalId: "SH032014760000",
        cid: `feed-${date}-${time}`,
        startsAt: `${date}T${time}:00-05:00`,
        endsAt: `${date}T${String(Number(time.slice(0, 2)) + 1).padStart(2, "0")}:00:00-05:00`,
        isKids: false,
        feedKind: "broadcast" as const,
      })),
    });
    const output = applyScheduleCorrections({
      ...windowAt("2026-12-26"),
      days: {
        kids: [],
        broadcast: [
          feedDay("2026-12-20", ["05:30"]),
          feedDay("2026-12-26", ["05:30", "08:30"]),
          feedDay("2026-12-27", ["05:30", "08:30", "11:30"]),
          feedDay("2026-12-29", ["06:00"]),
        ],
      },
    });
    for (const [date, time] of slots) {
      expect(
        december.days.find((day) => day.date === date)?.entries.find((entry) => entry.startTime === time),
        `${date} ${time}`,
      ).toMatchObject({ title: "Think Tank With Steve Adubato", episodeCode: "828" });
      const day = output.days.broadcast.find((item) => item.date === date)!;
      const airing = day.entries.find((entry) => entry.startsAt === `${date}T${time}:00-05:00`)!;
      expect(day.sourceRevision).toBe("2026-12-09");
      expect(airing).toMatchObject({
        title: "Think Tank With Steve Adubato",
        description,
        programId: 25242,
        episodeNumber: null,
        cid: null,
      });
      expect(airing).not.toHaveProperty("episodeTitle");
      expect(airing).not.toHaveProperty("episodeDescription");
    }
    expect(
      output.days.broadcast
        .find((day) => day.date === "2026-12-20")!
        .entries.find((entry) => entry.startsAt === "2026-12-20T05:30:00-05:00"),
    ).toMatchObject({ episodeTitle: "Episode 826", episodeNumber: 826 });
  });

  it.each(["2026-11-15", "2026-12-18"])("keeps the workbook lineup in a later bake for %s", async (date) => {
    const rawFeed = `cb(${JSON.stringify({
      headends: [
        {
          name: "Broadcast",
          feeds: [
            {
              cid: "4211290e-ce30-49e5-9be1-2c412c5b3278",
              listings: [
                {
                  title: "Inside the NJAC",
                  start_time: "0900",
                  duration: 30,
                  kids: false,
                },
              ],
            },
          ],
        },
      ],
    })})`;
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const write = vi.fn();
      const result = await main(
        { SCHEDULE_OUTPUT: "/tmp/unused-monthly-schedule-test" },
        async () => new Response(rawFeed),
        new Date(`${date}T12:00:00Z`),
        write,
      );
      if (!("days" in result)) throw new Error("Expected corrected bake");
      const day = result.days.broadcast.find((day) => day.date === date)!;
      expect(day.sourceRevision).toBe(date.startsWith("2026-11") ? "2026-11-02" : "2026-11-09");
      expect(day.entries.find((entry) => entry.startsAt.includes("T09:00:"))?.title).toBe(
        date.startsWith("2026-11") ? "Live From the LBJ Library With Mark Updegrove" : "Donkey Hodie",
      );
      expect(write).toHaveBeenCalledOnce();
    } finally {
      log.mockRestore();
    }
  });
});
