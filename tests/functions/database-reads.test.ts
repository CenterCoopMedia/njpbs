// Counts the database reads of one public view, one publication and one idle run of each scheduled function.
//
// It stops: a program that reads although nothing changed, or that reads everything for one changed item. On
// Dec. 24, 2026, the site made millions of reads a day with few visitors, and only the budget alert showed it.
// What else catches it: the budget alert, days later and without a name, and a reviewer (docs/review-guide.md).
// Delete it when Firestore no longer bills each read, or when the public site no longer reads from Firestore.
//
// Left out, because an idle run needs production storage, provider keys or the accounts of outside services:
// onMediaPurgeSweep (once a day), onCostLedgerRefresh (once a week) and onVideoTranscriptByokTick (once a minute).
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

vi.mock("../../publisher/wake", () => ({ PublicationWake: class {} }));
vi.mock("../../site/scripts/build-no-build-cloud-background", () => import("../helpers/publication-services"));
vi.mock("../../site/scripts/cms-publication-runtime-guard", async (original) => ({
  ...(await original<object>()),
  assertCmsPublicationSourceCheckout: async () => {},
}));
vi.mock("../../site/scripts/cloud-editorial-preview-retention", async (original) => {
  const { cloudEditorialPreviewRetention: retention } =
    await original<typeof import("../../site/scripts/cloud-editorial-preview-retention")>();
  const { oneAtATime, previewServices } = await import("../helpers/publication-services");
  return {
    cloudEditorialPreviewRetention: (input: Parameters<typeof retention>[0]) =>
      oneAtATime(retention({ ...input, ...previewServices(input.runtime.release) })),
  };
});
vi.mock("../../site/scripts/cloud-external-refresh", async (original) => {
  const refresh = await original<typeof import("../../site/scripts/cloud-external-refresh")>();
  const { oneAtATime } = await import("../helpers/publication-services");
  return {
    ...refresh,
    cloudExternalRefresh: (input: Parameters<typeof refresh.cloudExternalRefresh>[0]) =>
      oneAtATime(refresh.cloudExternalRefresh(input)),
  };
});
vi.mock("../../site/scripts/no-build-post-maintenance-service", async (original) => {
  const { startNoBuildPostMaintenanceService: start } =
    await original<typeof import("../../site/scripts/no-build-post-maintenance-service")>();
  const { oneAtATime } = await import("../helpers/publication-services");
  return {
    startNoBuildPostMaintenanceService: (input: Parameters<typeof start>[0]) =>
      start({ ...input, maintain: oneAtATime(input.maintain) }),
  };
});
import { db as functionsDb } from "../../functions/lib/firebase.js";
import targets from "../../functions/lib/publication-target.js";
import { PublicationRuntime } from "../../publisher/worker";
import { asProduction, publicationWorld } from "../helpers/publication-world";
import { clearEmulatorFirestore } from "../helpers/emulator-firestore.js";
import { readsAs, takeCounts } from "../helpers/database-reads.js";

const FILE = new URL("database-read-counts.json", import.meta.url);
const LEFT_OUT = ["onMediaPurgeSweep", "onCostLedgerRefresh", "onVideoTranscriptByokTick"];
const COMMAND = "npm run test:read-counts:write";
type Counts = Record<string, Record<string, number>>;
const counted: Counts = {};
let world: Awaited<ReturnType<typeof publicationWorld>>;

/** The reads of `work` by function. An operation without a read keeps an empty row. */
async function count(operation: string, work: () => Promise<unknown>) {
  takeCounts();
  await work();
  const rows = Object.entries(takeCounts() as Counts);
  counted[operation] = Object.fromEntries(
    rows.map(([name, row]) => [name, Object.values(row).reduce((sum, value) => sum + value, 0)]),
  );
}

beforeAll(async () => {
  world = await publicationWorld("database-reads", PublicationRuntime);
  await world.seed({ visible: 4, withdrawn: 3, drafts: 3, pages: 2 });
  world.wakePublisher();
  await world.drain();
  await world.sleep();
}, 120_000);
afterAll(async () => {
  vi.useRealTimers();
  await world.close();
});

it("reads the database exactly as often as the committed counts", async () => {
  // Every stored answer of the functions has ended, so these are the first views.
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 6 * 60_000 });
  await count("story page, first view", () => world.visit("/posts/story-0-slug/"));
  await count("story page, repeat view", () => world.visit("/posts/story-0-slug/"));
  await count("homepage, first view", () => world.home());
  await count("homepage, repeat view", async () => expect(await world.home()).toMatchObject({ current: true }));
  vi.useRealTimers();
  // The first check finishes the work of the seeded publications; the next one finds nothing to do.
  const check = async () => {
    world.wakePublisher();
    await world.drain();
  };
  await check();
  await world.sleep();
  await count("publisher check, idle", check);
  await world.sleep();
  const actions = [
    ["publish", "publish", {}],
    ["update", "publish", { title: "Story 7 with a new title" }],
    ["unpublish", "unpublish", {}],
  ] as const;
  for (const [operation, action, document] of actions) {
    await count(operation, async () => {
      await world.change("story-7", action, document);
      await world.drain();
    });
    await world.sleep();
    expect(await world.results()).toEqual({ postId: "story-7", home: "verified", preview: "verified" });
    expect((await world.visit("/posts/story-7-slug/")).status).toBe(action === "publish" ? 200 : 410);
  }
  expect(world.failures).toEqual([]);

  await scheduled();
  if (process.env.WRITE_READ_COUNTS === "true") return writeFileSync(FILE, `${JSON.stringify(counted, null, 2)}\n`);
  const committed = JSON.parse(readFileSync(FILE, "utf8")) as Counts;
  const sum = (row: Record<string, number> = {}) => Object.values(row).reduce((total, value) => total + value, 0);
  const changes = [...new Set([...Object.keys(committed), ...Object.keys(counted)])].flatMap((operation) => {
    const [before, after] = [committed[operation], counted[operation]];
    if (JSON.stringify(before) === JSON.stringify(after)) return [];
    const parts = [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])]
      .filter((name) => before?.[name] !== after?.[name])
      .map((name) => `${name} ${before?.[name] ?? 0} -> ${after?.[name] ?? 0}`);
    return [`${operation}: ${sum(before)} -> ${sum(after)} database reads (${parts.join(", ")})`];
  });
  expect(
    changes,
    `The database read counts changed. Run "${COMMAND}" to rewrite the file. Give the reason for a higher count in the pull request.`,
  ).toEqual([]);
}, 120_000);

/** One idle run of each scheduled function, with records that need no work. */
async function scheduled() {
  await clearEmulatorFirestore(
    `http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/demo-njpbs/databases/(default)/documents`,
    { method: "DELETE" },
    functionsDb as never,
  );
  const writer = functionsDb.bulkWriter();
  for (const collection of ["cmsPosts", "cmsPages", "media_assets", "cmsPublishQueue", "users"])
    for (let index = 0; index < 10; index += 1)
      void writer.set(functionsDb.doc(`${collection}/idle-${index}`), { id: `idle-${index}`, status: "draft" });
  await writer.close();
  // Some jobs do more at a set hour of the day.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-24T17:03:00.000Z") });
  const require = createRequire(import.meta.url);
  const functions = require("../../functions/index.js");
  const source = {};
  const confirmation = {
    firestore: asProduction(functionsDb),
    config: () => ({ zoneId: "b".repeat(32), token: "fixture" }),
    readback: () => ({ target: targets.publicationTarget("production"), headers: {} }),
  };
  // These jobs stay off or refuse the emulator project without their settings, so they get settings here.
  const firestore = functionsDb;
  const aws = { bucket: "fixture", accountId: "1", controlRoleArn: "fixture", dataRoleArn: "fixture", source };
  const audio = {
    audioEnabled: true,
    region: "us-east-2",
    accountId: "1".repeat(12),
    audioFunctionArn: `arn:aws:lambda:us-east-2:${"1".repeat(12)}:function:njpbs-boardwalk-transcript-audio-worker`,
    audioArtifactSha256: "a".repeat(64),
  };
  const operations: Record<string, () => Promise<unknown>> = {
    onNoBuildPostConfirmationRecovery: async () => {
      await require("../../functions/no-build-post-confirmation.js").recoverNoBuildPublications(confirmation);
      await require("../../functions/lib/post-background-alerts.js").checkPostBackgroundAlerts({
        firestore: confirmation.firestore,
        send: async () => {},
      });
    },
    onVideoClipTick: () => require("../../functions/video-clips.js").processClipTick({ firestore, config: {} }),
    onSourceVideoReplacementTick: () =>
      require("../../functions/source-video-replacement.js").processReplacements({ firestore, source }),
    onVideoPreviewTick: async () => {
      await functions.onVideoPreviewTick.run({ scheduleTime: new Date().toISOString() });
      await require("../../functions/video-previews.js").processPreviewTick({ firestore, config: {} });
    },
    onVideoTranscriptTick: () =>
      require("../../functions/video-transcripts.js").processTranscriptTick({
        firestore,
        config: { ...aws, ...audio, enabled: true },
      }),
  };
  const names = Object.keys(functions)
    .filter((name) => functions[name].__endpoint?.scheduleTrigger)
    .filter((name) => !LEFT_OUT.includes(name))
    .sort();
  for (const name of names) {
    const run = operations[name] ?? (() => functions[name].run({ scheduleTime: new Date().toISOString() }));
    // The first run can write a cursor or a day's notice; the second is the idle one.
    await run();
    await count(`${name}, idle`, () => readsAs(name, run));
  }
}
