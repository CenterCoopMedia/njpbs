import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { isBroadcastDate } from "./broadcast-date.ts";
import type { CloudSchedulePacket, FileSeal } from "./cloud-schedule-packet-types";
import type { PreparedHomeExternalInputs } from "./no-build-home-sources";
import { buildScheduleExport } from "./schedule-export.ts";
import { TVSS_TIME_ZONE, type BakedScheduleData } from "./schedule-feed.ts";
import { isScheduleFixture } from "./schedule-input.ts";

export const MAX_BYTES = 16 * 1024 * 1024;
const INPUT_NAMES = ["launch-media-manager.json", "spotlight-news.json", "schedule.json"];
export const hash = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
export function requireValue(value: unknown): asserts value {
  if (!value) throw new Error("Cloud schedule packet is unavailable");
}
export function sourceIdentity(inputs: PreparedHomeExternalInputs): CloudSchedulePacket["source"] {
  requireValue(
    inputs?.schemaVersion === 1 &&
      /^[A-Za-z0-9]{20}$/.test(inputs.operationId) &&
      inputs.runtime?.owner === "cloudflare" &&
      /^[a-f0-9]{40}$/.test(inputs.runtime.release) &&
      /^[a-f0-9]{64}$/.test(inputs.contentDigest) &&
      Number.isSafeInteger(inputs.checkedAt) &&
      inputs.checkedAt > 0 &&
      Number.isFinite(new Date(inputs.checkedAt).getTime()) &&
      inputs.files &&
      Object.keys(inputs.files).length === 3,
  );
  for (const name of INPUT_NAMES) {
    const file = inputs.files[name];
    requireValue(
      file?.key === `post-background-v1/external-inputs/${inputs.operationId}/${name}` &&
        /^[a-f0-9]{64}$/.test(file.digest) &&
        Number.isSafeInteger(file.size) &&
        file.size > 0 &&
        file.size <= MAX_BYTES,
    );
  }
  return {
    operationId: inputs.operationId,
    runtime: { owner: "cloudflare", release: inputs.runtime.release },
    contentDigest: inputs.contentDigest,
    scheduleDigest: inputs.files["schedule.json"].digest,
    checkedAt: inputs.checkedAt,
  };
}
export function packetPrefix(source: CloudSchedulePacket["source"]) {
  const identity = hash(
    JSON.stringify([
      source.operationId,
      source.runtime.owner,
      source.runtime.release,
      source.contentDigest,
      source.scheduleDigest,
      source.checkedAt,
    ]),
  );
  return `post-background-v1/schedule-packets/${source.operationId}/${identity}`;
}
export function checkedSchedule(bytes: Buffer, checkedAt: number): BakedScheduleData {
  let data: BakedScheduleData;
  try {
    data = JSON.parse(new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes));
  } catch {
    throw new Error("Cloud schedule packet is unavailable");
  }
  requireValue(
    !isScheduleFixture(data) &&
      ["pbs-tvss", "pbs-tvss-with-njpbs-corrections"].includes(data?.source) &&
      Number.isFinite(Date.parse(data.generatedAt)) &&
      Date.parse(data.generatedAt) <= checkedAt &&
      data.timeZone === TVSS_TIME_ZONE &&
      data.request?.station === "WNJT" &&
      Array.isArray(data.request.dates) &&
      data.request.dates.length > 0 &&
      data.request.dates.length <= 62 &&
      data.request.dates.every(isBroadcastDate),
  );
  for (const kind of ["broadcast", "kids"] as const) {
    const days = data.days?.[kind];
    requireValue(
      Array.isArray(days) &&
        days.length > 0 &&
        days.length <= 62 &&
        new Set(days.map((day) => day.date)).size === days.length,
    );
    for (const day of days) {
      requireValue(
        isBroadcastDate(day.date) &&
          day.kind === kind &&
          day.timeZone === TVSS_TIME_ZONE &&
          Array.isArray(day.entries) &&
          day.entries.length > 0 &&
          day.entries.length <= 200 &&
          (day.sourceRevision === undefined || isBroadcastDate(day.sourceRevision)) &&
          (day.sourceCheckedAt === undefined ||
            (Number.isFinite(Date.parse(day.sourceCheckedAt)) && Date.parse(day.sourceCheckedAt) <= checkedAt)),
      );
      for (const entry of day.entries)
        requireValue(
          typeof entry.title === "string" &&
            entry.title.length > 0 &&
            entry.title.length <= 512 &&
            Number.isFinite(Date.parse(entry.startsAt)) &&
            Number.isFinite(Date.parse(entry.endsAt)) &&
            Date.parse(entry.endsAt) > Date.parse(entry.startsAt) &&
            (entry.episodeTitle === undefined ||
              (typeof entry.episodeTitle === "string" && entry.episodeTitle.length <= 1024)),
        );
    }
  }
  return data;
}
export interface PacketStorage {
  get(key: string, options: { signal: AbortSignal; maxBytes: number }): Promise<Uint8Array>;
  put(key: string, bytes: Buffer, options: { signal: AbortSignal; contentType: string }): Promise<unknown>;
}
function requireSealedBytes(bytes: Buffer, seal: Pick<FileSeal, "digest" | "size">): Buffer {
  requireValue(bytes.length === seal.size && hash(bytes) === seal.digest);
  return bytes;
}

/** Bind a packet receipt to its accepted provider inputs, before any read of its files. */
export function assertSchedulePacketReceipt(inputs: PreparedHomeExternalInputs, packet: CloudSchedulePacket) {
  const source = sourceIdentity(inputs);
  requireValue(
    packet?.schemaVersion === 1 &&
      isDeepStrictEqual(packet.source, source) &&
      packet.timeZone === TVSS_TIME_ZONE &&
      packet.exportedAt === new Date(source.checkedAt).toISOString() &&
      packet.files &&
      Object.keys(packet.files).sort().join(",") === "json,pdf",
  );
  for (const [kind, filename, contentType] of [
    ["json", "schedule.json", "application/json"],
    ["pdf", "nj-pbs-schedule.pdf", "application/pdf"],
  ] as const) {
    const file = packet.files[kind];
    requireValue(
      file &&
        /^[a-f0-9]{64}$/.test(file.digest) &&
        Number.isSafeInteger(file.size) &&
        file.size > 0 &&
        file.size <= MAX_BYTES &&
        file.contentType === contentType &&
        file.key === `${packetPrefix(source)}/${file.digest}/${filename}`,
    );
  }
}

/** The one reading of an exact JSON/PDF pair. The public Page and a saved
 * preview both open the packet here, so their dates and PDF cannot differ. */
export function openSchedulePacket({
  inputs,
  packet,
  json,
  pdf,
}: {
  inputs: PreparedHomeExternalInputs;
  packet: CloudSchedulePacket;
  json: Buffer;
  pdf: Buffer;
}) {
  assertSchedulePacketReceipt(inputs, packet);
  requireSealedBytes(json, packet.files.json);
  requireSealedBytes(pdf, packet.files.pdf);
  const schedule = checkedSchedule(json, inputs.checkedAt);
  const exported = buildScheduleExport(schedule, new Date(inputs.checkedAt));
  requireValue(
    schedule.generatedAt === packet.generatedAt &&
      exported.startDate === packet.startDate &&
      exported.endDate === packet.endDate &&
      pdf.subarray(0, 5).toString() === "%PDF-",
  );
  return { schedule, exported, json, pdf };
}

export async function readSealed(
  storage: Pick<PacketStorage, "get">,
  seal: FileSeal | { key: string; digest: string; size: number },
) {
  const bytes = Buffer.from(await storage.get(seal.key, { signal: AbortSignal.timeout(30_000), maxBytes: MAX_BYTES }));
  return requireSealedBytes(bytes, seal);
}

/** The future reader supplies inputs from its exact public-context transaction.
 * Parent acceptance binds this receipt to that context; no runtime is relabeled. */
export async function readCloudSchedulePacket({
  inputs,
  packet,
  storage,
}: {
  inputs: PreparedHomeExternalInputs;
  packet: CloudSchedulePacket;
  storage: Pick<PacketStorage, "get">;
}) {
  assertSchedulePacketReceipt(inputs, packet);
  const [json, pdf] = await Promise.all([
    readSealed(storage, packet.files.json),
    readSealed(storage, packet.files.pdf),
  ]);
  return openSchedulePacket({ inputs, packet, json, pdf });
}
