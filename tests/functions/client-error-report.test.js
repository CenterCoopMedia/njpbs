import { createRequire } from "node:module";
import { clearEmulatorFirestore, isolatedFirestore } from "../helpers/emulator-firestore.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import adminPkg from "../helpers/firebase-admin.js";

// The handler checks errors with instanceof, so load its modules from the same CommonJS cache.
const require = createRequire(import.meta.url);
const intake = require("../../functions/client-error-report.js");
const notification = require("../../functions/lib/staff-access-notification.js");
const { AuthError } = require("../../functions/lib/auth.js");

const admin = adminPkg;
const PROJECT = "demo-njpbs";
const FIRESTORE_HOST = process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";
const START = new Date("2026-12-03T17:00:00.000Z").getTime();
let db;

const report = {
  kind: "route_crash",
  message: "TypeError: Cannot destructure property 'committed' of 'undefined' as it is undefined.",
  stack:
    "TypeError: Cannot destructure property 'committed'\n at at (https://admin.njpbs.org/assets/media-preview-CnIwmYjs.js:1:12148)\n at Oo (x)\n at Ho (y)\n at Ul (z)",
  route: "/media/videos",
  build: "1d81ab1",
};

function response() {
  return {
    statusCode: 0,
    body: null,
    headers: {},
    set(name, value) {
      this.headers[name] = value;
      return this;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

function handlerFor({ minutes = 0, environment = "production", staff = {}, appCheck = async () => ({}) } = {}) {
  return intake.createCmsReportClientErrorHandler({
    firestore: db,
    now: () => new Date(START + minutes * 60_000),
    deploymentEnvironment: () => environment,
    verifyAppCheckFn: appCheck,
    requirePrincipalFn: async () => ({ uid: "staff-1", emailVerified: true, approvedActive: true, ...staff }),
  });
}

async function send(body = report, options = {}) {
  const res = response();
  await handlerFor(options)({ method: "POST", headers: { "x-firebase-appcheck": "token" }, body }, res);
  return res;
}

async function alerts() {
  const snapshot = await db.collection(notification.STAFF_ACCESS_NOTIFICATION_COLLECTION).get();
  return snapshot.docs.map((document) => ({ id: document.id, ...document.data() }));
}

async function groups() {
  return (await db.collection(intake.CLIENT_ERROR_GROUPS).get()).docs.map((document) => document.data());
}

beforeAll(() => {
  if (!admin.apps.length) admin.initializeApp({ projectId: PROJECT });
  db = isolatedFirestore("client-error-report.test.js");
});

beforeEach(async () => {
  await clearEmulatorFirestore(
    `http://${FIRESTORE_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`,
    { method: "DELETE" },
    db,
  );
});

afterAll(async () => {
  await Promise.all(admin.apps.map((app) => app.delete()));
});

describe("Boardwalk client error reports", () => {
  it("alerts once for a new error, then counts repeats from the same person", async () => {
    expect((await send()).statusCode).toBe(200);
    expect((await send(report, { minutes: 1 })).statusCode).toBe(200);

    const [group] = await groups();
    expect(group).toMatchObject({
      kind: "route_crash",
      route: "/media/videos",
      build: "1d81ab1",
      count: 2,
      userCount: 1,
    });
    expect(group.stackTop.split("\n")).toHaveLength(4);
    const queued = await alerts();
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({
      eventType: "client_error",
      reason: "new",
      count: 1,
      userCount: 1,
      state: "for_coordinator",
    });
  });

  it("alerts once more when a second person hits it within 10 minutes", async () => {
    await send(report, { minutes: 0 });
    await send(report, { minutes: 30, staff: { uid: "staff-2" } });
    expect((await alerts()).map((alert) => alert.reason)).toEqual(["new"]);

    await send(report, { minutes: 35, staff: { uid: "staff-3" } });
    await send(report, { minutes: 36, staff: { uid: "staff-4" } });
    const queued = await alerts();
    expect(queued.map((alert) => alert.reason).sort()).toEqual(["new", "spreading"]);
    expect(queued.find((alert) => alert.reason === "spreading")).toMatchObject({
      count: 3,
      userCount: 3,
      recentUserCount: 2,
    });
    expect((await groups())[0]).toMatchObject({ count: 4, userCount: 4 });
  });

  it("records a lost connection without an alert until 2 staff hit it within 10 minutes", async () => {
    for (const message of [
      "FirebaseError: Firebase: Error (auth/network-request-failed).",
      "TypeError: Failed to fetch",
      "TypeError: NetworkError when attempting to fetch resource.",
      "TypeError: Load failed",
    ]) {
      await send({ ...report, kind: "unhandled_rejection", message });
    }
    expect((await groups()).map((group) => group.count)).toEqual([4]);
    expect(await alerts()).toHaveLength(0);

    // A second person on another route and browser is the same outage.
    const drop = { ...report, kind: "window_error", route: "/content/posts", message: "TypeError: Load failed" };
    await send(drop, { minutes: 1, staff: { uid: "staff-2" } });
    const queued = await alerts();
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ reason: "spreading", count: 5, userCount: 2 });
  });

  it("alerts again for a second lost-connection outage in the same build", async () => {
    const drop = { ...report, kind: "unhandled_rejection", message: "TypeError: Failed to fetch" };
    await send(drop, { minutes: 0 });
    await send(drop, { minutes: 1, staff: { uid: "staff-2" } });
    await send(drop, { minutes: 2, staff: { uid: "staff-3" } });
    expect((await alerts()).map((alert) => alert.reason)).toEqual(["spreading"]);

    await send(drop, { minutes: 60 });
    await send(drop, { minutes: 61, staff: { uid: "staff-2" } });
    expect((await alerts()).map((alert) => alert.reason)).toEqual(["spreading", "spreading"]);
  });

  it("still alerts on a new failed page file load", async () => {
    await send({
      ...report,
      message: "TypeError: Failed to fetch dynamically imported module: https://admin.njpbs.org/assets/a.js",
    });
    expect((await alerts()).map((alert) => alert.reason)).toEqual(["new"]);
  });

  it("groups one fault across record IDs in the route", async () => {
    await send({ ...report, route: "/content/posts/8f2c1a9e-1d2b-4c3d-9e8f-0a1b2c3d4e5f" });
    await send(
      { ...report, route: "/content/posts/1b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e" },
      { staff: { uid: "staff-2" } },
    );
    expect(await groups()).toHaveLength(1);
  });

  it("stores development reports without an alert", async () => {
    await send(report, { environment: "development" });
    expect(await groups()).toHaveLength(1);
    expect(await alerts()).toEqual([]);
  });

  it("refuses a report without App Check, from an inactive account, or with extra fields", async () => {
    const noAppCheck = await send(report, {
      appCheck: async () => {
        throw new AuthError("Missing App Check token", "app_check_failed");
      },
    });
    expect(noAppCheck.statusCode).toBe(401);
    expect((await send(report, { staff: { approvedActive: false } })).statusCode).toBe(403);
    expect((await send({ ...report, email: "someone@example.org" })).statusCode).toBe(400);
    expect((await send({ ...report, route: "https://elsewhere.example/x" })).statusCode).toBe(400);
    expect(await groups()).toEqual([]);
  });

  it("leaves the alert for the coordinator, without staff identity, and never sends it", async () => {
    await send(report);
    const [alert] = await alerts();
    expect(alert).toMatchObject({ route: "/media/videos", build: "1d81ab1", fingerprint: expect.any(String) });
    expect(JSON.stringify(alert)).not.toContain("staff-1");

    const telegramClient = { sendMessage: vi.fn() };
    const deps = { firestore: db, now: () => new Date(START + 86_400_000), telegramClient, chatId: "12345" };
    expect(await notification.deliverStaffAccessNotification(alert.id, deps)).toEqual({ state: "skipped" });
    expect(await notification.processPendingStaffAccessNotifications(deps)).toEqual([]);
    expect(await notification.recoverExpiredStaffAccessNotifications(deps)).toEqual([]);
    expect(telegramClient.sendMessage).not.toHaveBeenCalled();
    expect((await alerts())[0]).toEqual(alert);
  });
});
