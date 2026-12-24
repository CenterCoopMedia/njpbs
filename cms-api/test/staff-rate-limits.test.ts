import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RATE_POLICIES } from "../src/config";
import { FirebaseTokenError } from "../src/firebase-auth";
import { createCmsApiHandler, type CmsApiEnv } from "../src/index";
import { leaveRateTokens } from "./rate-budget-fixture";

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});

const bindings: CmsApiEnv = {
  ...env,
  PREVIEW_RENDERER: undefined,
  ALLOW_LOCAL_ORIGINS: "false",
  CMS_EDGE_ORIGIN_SECRET: "test-edge-secret",
};

function newsroom() {
  let now = 1_000;
  const ip = crypto.randomUUID();
  const worker = createCmsApiHandler({
    now: () => now,
    verifyToken: async (token) => {
      if (token === "forged") throw new FirebaseTokenError();
      return { uid: token };
    },
    fetchOrigin: async () => Response.json({ success: true }),
  });
  return {
    ip,
    now: () => now,
    advance: (seconds: number) => {
      now += seconds * 1_000;
    },
    send: async (endpoint: string, person: string | null, body: Record<string, unknown> = {}) => {
      const response = await worker.fetch(
        new Request(`https://api.example.org/${endpoint}`, {
          method: "POST",
          headers: {
            ...(person ? { authorization: `Bearer ${person}` } : {}),
            "cf-connecting-ip": ip,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        }),
        bindings,
      );
      await response.arrayBuffer();
      return response;
    },
  };
}

describe("staff rate limits", () => {
  it("pins the approved limit for one person in every signed-in class", () => {
    const actor = Object.fromEntries(
      Object.entries(RATE_POLICIES).map(([name, policy]) => [
        name,
        [policy.actor.capacity, policy.actor.refillPerSecond],
      ]),
    );
    expect(actor).toEqual({
      liveProductionConnect: [30, 1 / 2],
      liveProduction: [600, 20],
      staffSite: [2_400, 80],
      read: [600, 20],
      sourcePosters: [3_000, 20],
      videoSearchManifest: [30, 1 / 5],
      mutation: [300, 10],
      metadata: [200, 5],
      usage: [120, 5],
      usageReport: [30, 1 / 5],
      transcription: [20, 1 / 10],
      lifecycle: [120, 2],
      upload: [200, 2],
      imageUpload: [1_000, 10],
      multipartControl: [400, 40],
      report: [30, 1 / 30],
      preview: [60, 1],
      publish: [60, 1],
      unverified: [120, 2],
      pluginFile: [240, 8],
      desktopPairingPoll: [60, 1],
      worker: [10, 0.5],
      accountRequest: [5, 1 / 86_400],
      accountRecovery: [2, 1 / 900],
      spotlightSearch: [60, 1],
    });
  });

  it("fits 50 people behind one address and keeps the other rows strict", () => {
    const strict: Record<string, [number, number]> = {
      unverified: [120, 2],
      pluginFile: [960, 32],
      desktopPairingPoll: [60, 1],
      worker: [10, 0.5],
      accountRequest: [5, 1 / 21_600],
      accountRecovery: [5, 1 / 180],
      spotlightSearch: [60, 1],
    };
    for (const [name, { actor, ip }] of Object.entries(RATE_POLICIES)) {
      expect([ip.capacity, ip.refillPerSecond], name).toEqual(
        strict[name] ?? [actor.capacity * 50, actor.refillPerSecond * 50],
      );
    }
  });

  // 30 people send three rounds: 90 requests of each class at one address. The rows are
  // moved to the last person's rounds, so the machine's speed does not decide the result.
  it("admits a newsroom of 30 people who preview and publish at once from one address", async () => {
    const office = newsroom();
    const classes = [
      ["cmsPreview", "preview"],
      ["cmsPublish", "publish"],
    ] as const;
    for (const [endpoint, rateClass] of classes) {
      expect((await office.send(endpoint, "person-0")).status).toBe(200);
      const { capacity } = RATE_POLICIES[rateClass].ip;
      await leaveRateTokens("ip", rateClass, office.ip, capacity - 1, office.now(), capacity - 29 * 3);
    }
    const statuses: number[] = [];
    for (let round = 0; round < 3; round++) {
      for (const [endpoint] of classes) statuses.push((await office.send(endpoint, "person-29")).status);
    }
    expect(statuses).toEqual(Array(6).fill(200));
    for (const [, rateClass] of classes) {
      const { actor, ip } = RATE_POLICIES[rateClass];
      await leaveRateTokens("actor", rateClass, "person-29", actor.capacity - 3, office.now(), 0);
      await leaveRateTokens("ip", rateClass, office.ip, ip.capacity - 90, office.now(), 0);
    }
  });

  // Every row is full again when the next round starts, so each round is the same as the
  // first and the editor can go on all night.
  it("admits one editor on election night: a save, a preview and a live update every 5 seconds", async () => {
    const office = newsroom();
    const spent = { mutation: 2, preview: 1, publish: 1 } as const;
    for (let round = 0; round < 3; round++) {
      const post = { collection: "cmsPosts", id: "results", baseVersion: round };
      const responses = [
        await office.send("cmsSaveContent", "editor", { ...post, document: {} }),
        await office.send("cmsPreview", "editor"),
        await office.send("cmsSaveContent", "editor", { ...post, publish: true, liveBlogUpdate: true }),
      ];
      expect(responses.map(({ status }) => status)).toEqual([200, 200, 200]);
      for (const rateClass of ["mutation", "preview", "publish"] as const) {
        for (const [scope, subject] of [
          ["actor", "editor"],
          ["ip", office.ip],
        ] as const) {
          const left = RATE_POLICIES[rateClass][scope].capacity - spent[rateClass];
          await leaveRateTokens(scope, rateClass, subject, left, office.now(), left);
        }
      }
      office.advance(5);
    }
  });

  it("stops callers without a valid token and leaves the newsroom at that address alone", async () => {
    const office = newsroom();
    expect((await office.send("cmsPublish", null)).status).toBe(401);
    expect((await office.send("cmsPublish", "forged")).status).toBe(401);
    // Both callers spent the address's 120 requests. Move to the last two.
    await leaveRateTokens("ip", "unverified", office.ip, 118, office.now(), 2);
    expect((await office.send("cmsPublish", null)).status).toBe(401);
    expect((await office.send("cmsPublish", "forged")).status).toBe(401);
    for (const caller of [null, "forged"]) {
      const refused = await office.send("cmsPublish", caller);
      expect(refused.status).toBe(429);
      expect(refused.headers.get("retry-after")).toBe("1");
      expect(refused.headers.get("x-rate-limit-scope")).toBe("ip");
    }
    expect((await office.send("cmsPublish", "editor")).status).toBe(200);
  });
});
