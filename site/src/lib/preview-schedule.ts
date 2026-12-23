import type { CloudSchedulePacket } from "./cloud-schedule-packet-types";
import type { PreparedHomeExternalInputs } from "./no-build-home-sources";
import { openSchedulePacket } from "./schedule-packet-contents.ts";

/** Pages whose public rendering reads the qualified schedule packet. */
export const usesSchedulePacket = (collection: string, pageId: unknown) =>
  collection === "cmsPages" && (pageId === "schedule" || pageId === "live");

/** The accepted packet as it is stored in one frozen preview input. The input
 * digest binds it to the saved Page version; its own seals bind the lineup, the
 * packet clock and the PDF to each other. */
export interface FrozenPreviewSchedule {
  inputs: PreparedHomeExternalInputs & { schedulePacket: CloudSchedulePacket };
  json: string;
  pdf: string;
}
export type PreviewSchedule = ReturnType<typeof openSchedulePacket>;

export function freezePreviewSchedule(
  inputs: FrozenPreviewSchedule["inputs"],
  json: Buffer,
  pdf: Buffer,
): FrozenPreviewSchedule {
  const { schemaVersion, operationId, runtime, contentDigest, checkedAt, files, schedulePacket } = inputs;
  return {
    inputs: { schemaVersion, operationId, runtime, contentDigest, checkedAt, files, schedulePacket },
    json: json.toString("base64"),
    pdf: pdf.toString("base64"),
  };
}

/** A Schedule or Live preview requires a complete packet; no other preview can carry one. */
export function readFrozenPreviewSchedule(
  value: unknown,
  collection: string,
  pageId: string,
): PreviewSchedule | undefined {
  if (!usesSchedulePacket(collection, pageId)) {
    if (value !== undefined) throw new Error("A schedule packet belongs only to Schedule and Live");
    return undefined;
  }
  const frozen = value as Partial<FrozenPreviewSchedule> | null | undefined;
  if (!frozen?.inputs?.schedulePacket || typeof frozen.json !== "string" || typeof frozen.pdf !== "string")
    throw new Error("Private preview schedule packet is missing");
  return openSchedulePacket({
    inputs: frozen.inputs,
    packet: frozen.inputs.schedulePacket,
    json: Buffer.from(frozen.json, "base64"),
    pdf: Buffer.from(frozen.pdf, "base64"),
  });
}
