import { createRequire } from "node:module";
import { isDeepStrictEqual } from "node:util";
import type { Firestore } from "firebase-admin/firestore";
import type { FrozenPreviewSchedule } from "../src/lib/preview-schedule.ts";
import { readCloudSchedulePacket, type PacketStorage } from "../src/lib/schedule-packet-contents.ts";
import { EditorialPreviewContextNotReadyError } from "./cms-preview-editorial-context.ts";

const require = createRequire(import.meta.url);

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

/** Capture the accepted packet that the public Schedule Page reads now. The
 * preview reads its two immutable files and never creates a feed or a PDF. */
export async function capturePreviewSchedule({
  firestore,
  storage,
}: {
  firestore: Firestore;
  storage: Pick<PacketStorage, "get">;
}): Promise<{ schedule: FrozenPreviewSchedule; verifyBeforeFreeze: () => Promise<void> }> {
  const { PUBLIC_CONTEXT_PATH } = require("../../functions/lib/public-context-revision.js");
  const readInputs = async () => (await firestore.doc(PUBLIC_CONTEXT_PATH).get()).data()?.externalInputs;
  const inputs = await readInputs();
  if (!inputs?.schedulePacket) throw new Error("The accepted schedule packet is unavailable");
  // A provider refresh can replace the packet during these reads. Staff then get
  // the existing "try again" result, not a preview of the replaced lineup.
  const verifyBeforeFreeze = async () => {
    if (!isDeepStrictEqual(inputs, await readInputs()))
      throw new EditorialPreviewContextNotReadyError("The schedule changed while reading the preview");
  };
  try {
    const { json, pdf } = await readCloudSchedulePacket({ inputs, packet: inputs.schedulePacket, storage });
    return { schedule: freezePreviewSchedule(inputs, json, pdf), verifyBeforeFreeze };
  } catch (error) {
    await verifyBeforeFreeze();
    throw error;
  }
}
