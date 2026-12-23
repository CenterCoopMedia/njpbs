// @vitest-environment node
import { describe, expect, it } from "vitest";
import { capturePreviewSchedule } from "../scripts/preview-schedule-capture";
import { projectCmsPreviewContent } from "../src/lib/cms-preview-content";
import { readPageSchedulePacket } from "../src/lib/page-schedule-packet";
import type { FrozenPreviewSchedule } from "../src/lib/preview-schedule";
import { hash } from "../src/lib/schedule-packet-contents";
import { fixture, input, now } from "./fixtures/cms-preview-content";
import { schedulePacketFixture } from "./fixtures/preview-schedule";

type Accepted = ReturnType<typeof schedulePacketFixture>["inputs"];

function source(packet = schedulePacketFixture()) {
  const state: { inputs: Partial<Accepted> | undefined; afterRead?: () => void } = { inputs: packet.inputs };
  const reads: string[] = [];
  const firestore = {
    doc: (path: string) => {
      expect(path).toBe("system/publicDeployment/contexts/public");
      return { get: async () => ({ data: () => structuredClone({ externalInputs: state.inputs }) }) };
    },
  };
  const storage = {
    get: async (key: string) => {
      reads.push(key);
      state.afterRead?.();
      const bytes = packet.objects.get(key);
      if (!bytes) throw new Error("Object is missing");
      return bytes;
    },
  };
  return { packet, state, reads, storage, capture: () => capturePreviewSchedule({ firestore, storage } as never) };
}

function preview(schedule: unknown, pageId = "schedule", collection?: "cmsPosts") {
  const value = input(collection);
  const sealed = fixture({
    ...value,
    ...(collection ? {} : { pageId, snapshot: { ...value.snapshot, id: pageId, template: "programLanding" } }),
    ...(schedule === undefined ? {} : { schedule }),
  } as never);
  return projectCmsPreviewContent(sealed.bytes, sealed.request, now);
}

describe("schedule packet in a saved preview", () => {
  it.each(["schedule", "live"])("gives %s the same listing dates and PDF as the public Page", async (pageId) => {
    const test = source();
    const captured = await test.capture();
    await captured.verifyBeforeFreeze();
    const code = {
      buildBatchId: "public-build",
      generation: 4,
      commitSha: "c".repeat(40),
      deploymentId: "deployment",
      contextDigest: "d".repeat(64),
    };
    const published = await readPageSchedulePacket({
      authority: { contextRevision: 9, contextDigest: "e".repeat(64), code, inputs: test.packet.inputs } as never,
      storage: test.storage,
    });
    const content = preview(captured.schedule, pageId);
    expect(content.target.sourceVersion).toBe(7);
    expect(content.schedule).toEqual({ data: published.schedule.data, exported: published.schedule.exported });
    expect(content.schedule!.exported.days.map((day) => day.date)).toEqual(["2026-09-11", "2026-09-12"]);
    expect(hash(Buffer.from(captured.schedule.pdf, "base64"))).toBe(published.schedule.receipt.retainedPdf.digest);
  });

  it("refuses a missing packet and an incomplete frozen copy", async () => {
    const test = source();
    test.state.inputs = { ...test.packet.inputs, schedulePacket: undefined };
    await expect(test.capture()).rejects.toThrow("The accepted schedule packet is unavailable");
    expect(test.reads).toEqual([]);
    const { frozen } = test.packet;
    for (const schedule of [
      undefined,
      null,
      { ...frozen, pdf: undefined },
      { ...frozen, json: undefined },
      { ...frozen, inputs: { ...frozen.inputs, schedulePacket: undefined } },
    ])
      expect(() => preview(schedule)).toThrow("Private preview schedule packet is missing");
  });

  it("refuses a lineup, PDF, receipt or clock from another packet", () => {
    const { frozen } = schedulePacketFixture();
    const other = schedulePacketFixture({ title: "Morning news", operationId: "T".repeat(20) }).frozen;
    expect(preview(other).schedule!.data.days.broadcast[0].entries[0].title).toBe("Morning news broadcast");
    const swapped: FrozenPreviewSchedule[] = [
      { ...frozen, json: other.json },
      { ...frozen, pdf: other.pdf },
      { ...frozen, json: other.json, pdf: other.pdf },
      { ...frozen, inputs: other.inputs },
      { ...frozen, inputs: { ...frozen.inputs, schedulePacket: other.inputs.schedulePacket } },
      { ...frozen, inputs: { ...frozen.inputs, checkedAt: frozen.inputs.checkedAt + 1 } },
    ];
    for (const schedule of swapped) expect(() => preview(schedule)).toThrow("Cloud schedule packet is unavailable");
  });

  it("refuses a packet on a Page or Post that shows no schedule", () => {
    const { frozen } = schedulePacketFixture();
    expect(() => preview(frozen, "contact")).toThrow("belongs only to Schedule and Live");
    expect(() => preview(frozen, "post-one", "cmsPosts")).toThrow("belongs only to Schedule and Live");
  });

  it("refuses stored files that differ from the receipt", async () => {
    const test = source();
    test.packet.objects.set(test.packet.inputs.schedulePacket.files.pdf.key, Buffer.from("%PDF-1.7 other"));
    await expect(test.capture()).rejects.toThrow("Cloud schedule packet is unavailable");
  });

  it("asks for a retry when a provider refresh replaces the packet", async () => {
    const next = schedulePacketFixture({ title: "Morning news", operationId: "T".repeat(20) }).inputs;
    const late = source();
    const captured = await late.capture();
    late.state.inputs = next;
    await expect(captured.verifyBeforeFreeze()).rejects.toMatchObject({ code: "preview_context_refreshing" });

    const deleted = source();
    deleted.state.afterRead = () => {
      deleted.state.inputs = next;
      deleted.packet.objects.clear();
    };
    await expect(deleted.capture()).rejects.toMatchObject({ code: "preview_context_refreshing" });
  });
});
