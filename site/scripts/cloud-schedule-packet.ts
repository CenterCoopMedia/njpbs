import { readFile } from "node:fs/promises";
import { buildScheduleExport } from "../src/lib/schedule-export";
import { TVSS_TIME_ZONE } from "../src/lib/schedule-feed";
import type { PreparedHomeExternalInputs } from "../src/lib/no-build-home-sources";
import {
  MAX_BYTES,
  checkedSchedule,
  hash,
  packetPrefix,
  readSealed,
  requireValue,
  sourceIdentity,
  type PacketStorage,
} from "../src/lib/schedule-packet-contents";

export type { CloudSchedulePacket } from "../src/lib/cloud-schedule-packet-types";
import type { CloudSchedulePacket } from "../src/lib/cloud-schedule-packet-types";
/** The caller must hold the existing source/runtime guard. Fonts and logo come
 * from the committed source tree. No provider, context or queue write here. */
export async function createCloudSchedulePacket({
  inputs,
  storage,
}: {
  inputs: PreparedHomeExternalInputs;
  storage: PacketStorage;
}): Promise<CloudSchedulePacket> {
  const source = sourceIdentity(inputs);
  const original = await readSealed(storage, inputs.files["schedule.json"]);
  let schedule = checkedSchedule(original, source.checkedAt);
  if (schedule.source === "pbs-tvss") {
    const { loadScheduleData } = await import("../src/lib/schedule-data");
    schedule = await loadScheduleData(schedule, {});
  }
  const exported = buildScheduleExport(schedule, new Date(source.checkedAt));
  const json = Buffer.from(JSON.stringify(schedule));
  const [regularFont, boldFont, blackFont, logo] = await Promise.all([
    readFile(new URL("../src/assets/pdf-fonts/PublicSans-Regular.ttf", import.meta.url)),
    readFile(new URL("../src/assets/pdf-fonts/PublicSans-Bold.ttf", import.meta.url)),
    readFile(new URL("../src/assets/pdf-fonts/PublicSans-Black.ttf", import.meta.url)),
    readFile(new URL("../public/brand/njpbs-horizontal-white-navy.png", import.meta.url)),
  ]);
  const { renderSchedulePdf } = await import("../src/lib/schedule-pdf");
  const pdf = await renderSchedulePdf(exported, { regularFont, boldFont, blackFont, logo });
  const prefix = packetPrefix(source);
  const files = {} as CloudSchedulePacket["files"];
  for (const [kind, bytes, filename, contentType] of [
    ["json", json, "schedule.json", "application/json"],
    ["pdf", pdf, "nj-pbs-schedule.pdf", "application/pdf"],
  ] as const) {
    requireValue(bytes.length > 0 && bytes.length <= MAX_BYTES);
    const seal = { key: `${prefix}/${hash(bytes)}/${filename}`, digest: hash(bytes), size: bytes.length, contentType };
    await storage.put(seal.key, bytes, { signal: AbortSignal.timeout(30_000), contentType });
    await readSealed(storage, seal);
    files[kind] = seal;
  }
  return {
    schemaVersion: 1,
    source,
    generatedAt: schedule.generatedAt,
    exportedAt: exported.exportedAt,
    startDate: exported.startDate,
    endDate: exported.endDate,
    timeZone: TVSS_TIME_ZONE,
    files,
  };
}
