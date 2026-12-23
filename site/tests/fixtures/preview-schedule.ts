import type { PreparedHomeExternalInputs } from "../../src/lib/no-build-home-sources";
import type { CloudSchedulePacket } from "../../src/lib/cloud-schedule-packet-types";
import { freezePreviewSchedule } from "../../scripts/preview-schedule-capture";
import { buildScheduleExport } from "../../src/lib/schedule-export";
import type { BakedScheduleData, ScheduleFeedDay } from "../../src/lib/schedule-feed";
import { hash, packetPrefix, sourceIdentity } from "../../src/lib/schedule-packet-contents";

/** One accepted schedule packet and its two stored files. A different `title`
 * gives a second valid packet from another provider refresh. */
export function schedulePacketFixture({ title = "Evening news", operationId = "S".repeat(20) } = {}) {
  const checkedAt = Date.parse("2026-09-11T15:00:00.000Z");
  const dates = ["2026-09-11", "2026-09-12"];
  const day = (date: string, kind: "broadcast" | "kids") =>
    ({
      date,
      callsign: "wnjt",
      kind,
      feedCid: `packet-${kind}`,
      timeZone: "America/New_York",
      sourceCheckedAt: "2026-09-11T12:00:00.000Z",
      entries: [
        {
          title: `${title} ${kind}`,
          startsAt: `${date}T12:00:00-04:00`,
          endsAt: `${date}T13:00:00-04:00`,
          seasonNumber: null,
          episodeNumber: null,
          nolaRoot: null,
          programId: null,
          programExternalId: null,
          cid: null,
          isKids: kind === "kids",
          kids: kind === "kids",
          feedKind: kind,
        },
      ],
    }) as unknown as ScheduleFeedDay;
  const data: BakedScheduleData = {
    source: "pbs-tvss-with-njpbs-corrections",
    generatedAt: "2026-09-11T13:00:00.000Z",
    timeZone: "America/New_York",
    request: { station: "WNJT", dates },
    days: {
      broadcast: dates.map((date) => day(date, "broadcast")),
      kids: dates.map((date) => day(date, "kids")),
    },
  };
  const json = Buffer.from(JSON.stringify(data));
  const pdf = Buffer.from(`%PDF-1.7 ${title}`);
  const inputs: PreparedHomeExternalInputs = {
    schemaVersion: 1,
    operationId,
    runtime: { owner: "cloudflare", release: "a".repeat(40) },
    contentDigest: hash(title),
    checkedAt,
    files: Object.fromEntries(
      ["launch-media-manager.json", "spotlight-news.json", "schedule.json"].map((name) => [
        name,
        { key: `post-background-v1/external-inputs/${operationId}/${name}`, digest: hash(json), size: json.length },
      ]),
    ),
  };
  const source = sourceIdentity(inputs);
  const exported = buildScheduleExport(data, new Date(checkedAt));
  const seal = (bytes: Buffer, filename: string, contentType: string) => ({
    key: `${packetPrefix(source)}/${hash(bytes)}/${filename}`,
    digest: hash(bytes),
    size: bytes.length,
    contentType,
  });
  const schedulePacket: CloudSchedulePacket = {
    schemaVersion: 1,
    source,
    generatedAt: data.generatedAt,
    exportedAt: exported.exportedAt,
    startDate: exported.startDate,
    endDate: exported.endDate,
    timeZone: "America/New_York",
    files: {
      json: seal(json, "schedule.json", "application/json"),
      pdf: seal(pdf, "nj-pbs-schedule.pdf", "application/pdf"),
    },
  };
  const accepted = { ...inputs, schedulePacket };
  const objects = new Map([
    [schedulePacket.files.json.key, json],
    [schedulePacket.files.pdf.key, pdf],
  ]);
  return { inputs: accepted, json, pdf, objects, frozen: freezePreviewSchedule(accepted, json, pdf) };
}
