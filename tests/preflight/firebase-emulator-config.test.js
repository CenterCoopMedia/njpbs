import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  emulatorCliArgs,
  emulatorFolderEnv,
  firebaseEmulatorEnv,
  functionsEmulatorEnv,
  resolveFirebaseEmulatorConfig,
  shouldForwardEmulatorSignal,
  withFreeEmulatorPorts,
} from "../../scripts/firebase-emulator-config.mjs";
import { classifyPath } from "../../.github/scripts/ci-classifier.mjs";

const FIREBASE_CI_WORKFLOW = readFileSync(
  new URL("../../.github/workflows/firebase-ci.yml", import.meta.url),
  "utf8",
);

const ADMIN_VITE_CONFIG = readFileSync(
  new URL("../../admin/vite.config.ts", import.meta.url),
  "utf8",
);
const ADMIN_FIREBASE_CLIENT = readFileSync(
  new URL("../../admin/src/lib/firebase.ts", import.meta.url),
  "utf8",
);
const ADMIN_FUNCTIONS_CLIENT = readFileSync(
  new URL("../../admin/src/lib/functions.ts", import.meta.url),
  "utf8",
);
const FIRESTORE_INDEXES = JSON.parse(
  readFileSync(new URL("../../firestore.indexes.json", import.meta.url), "utf8"),
);

const BASE_CONFIG = {
  firestore: { rules: "firestore.rules", indexes: "firestore.indexes.json" },
  functions: { source: "functions" },
  emulators: {
    singleProjectMode: true,
    auth: { port: 9099 },
    firestore: { port: 8080 },
    functions: { port: 5001 },
    storage: { port: 9199 },
  },
};

describe("Firebase emulator config", () => {
  it("keeps firebase.json defaults when no Firestore override is supplied", () => {
    expect(resolveFirebaseEmulatorConfig(BASE_CONFIG, {})).toEqual(BASE_CONFIG);
  });

  it("overrides only the Firestore port without mutating firebase.json data", () => {
    const resolved = resolveFirebaseEmulatorConfig(BASE_CONFIG, {
      FIRESTORE_EMULATOR_PORT: "8180",
    });

    expect(resolved.emulators.firestore.port).toBe(8180);
    expect(resolved.emulators.auth.port).toBe(9099);
    expect(resolved.functions.source).toBe("functions");
    expect(BASE_CONFIG.emulators.firestore.port).toBe(8080);
  });

  it.each(["0", "65536", "3.5", "not-a-port"])(
    "rejects an invalid Firestore override before Firebase starts: %s",
    (port) => {
      expect(() =>
        resolveFirebaseEmulatorConfig(BASE_CONFIG, {
          FIRESTORE_EMULATOR_PORT: port,
        }),
      ).toThrow(/FIRESTORE_EMULATOR_PORT.*1.*65535/i);
    },
  );

  it.each([
    ["Admin preview", "4173"],
    ["Auth", "9099"],
    ["Functions", "5001"],
    ["Storage", "9199"],
    ["emulator hub", "4400"],
    ["logging emulator", "4500"],
  ])("rejects a Firestore port reserved by %s (%s)", (service, port) => {
    expect(() =>
      resolveFirebaseEmulatorConfig(BASE_CONFIG, {
        FIRESTORE_EMULATOR_PORT: port,
      }),
    ).toThrow(new RegExp(`FIRESTORE_EMULATOR_PORT.*${port}.*${service}`, "i"));
  });
});

describe("free emulator ports", () => {
  const pick = async (count) => Array.from({ length: count }, (_, index) => 21_000 + index);

  it("moves every emulator and support port of a run to a picked port", async () => {
    const resolved = await withFreeEmulatorPorts(BASE_CONFIG, {}, pick);
    const { auth, firestore, functions, storage, hub, logging, eventarc, tasks } = resolved.emulators;
    const ports = [auth.port, firestore.port, functions.port, storage.port, hub.port, logging.port, eventarc.port,
      tasks.port, firestore.websocketPort];
    expect(new Set(ports).size).toBe(9);
    expect(ports.every((port) => port >= 21_000 && port < 21_009)).toBe(true);
    expect(resolved.emulators.singleProjectMode).toBe(true);
    expect(BASE_CONFIG.emulators.auth.port).toBe(9099);
    expect(functionsEmulatorEnv(resolved)).toEqual({ FUNCTIONS_EMULATOR_HOST: `127.0.0.1:${functions.port}` });
  });

  it("keeps each port a <NAME>_EMULATOR_PORT pins and never picks it for another", async () => {
    const env = { FIRESTORE_EMULATOR_PORT: "8180", AUTH_EMULATOR_PORT: "21000", FUNCTIONS_EMULATOR_PORT: "5001" };
    const resolved = await withFreeEmulatorPorts(resolveFirebaseEmulatorConfig(BASE_CONFIG, env), env, pick);
    const { auth, firestore, functions, storage, hub } = resolved.emulators;
    expect([firestore.port, auth.port, functions.port]).toEqual([8180, 21000, 5001]);
    expect([storage.port, hub.port]).not.toContain(21000);
  });

  it("refuses a pinned port that another emulator uses", () => {
    expect(() => resolveFirebaseEmulatorConfig(BASE_CONFIG, { AUTH_EMULATOR_PORT: "5001" })).toThrow(
      /AUTH_EMULATOR_PORT 5001 conflicts with the Functions port/,
    );
    expect(() => resolveFirebaseEmulatorConfig(BASE_CONFIG, { STORAGE_EMULATOR_PORT: "x" })).toThrow(
      /STORAGE_EMULATOR_PORT must be an integer/,
    );
  });
});

describe("Firestore index manifest", () => {
  it.each(["nextAttemptAt", "leaseUntil"])(
    "supports the external bug report autofix worker ordered by %s",
    (orderedField) => {
      expect(FIRESTORE_INDEXES.indexes).toContainEqual({
        collectionGroup: "bugReportAutofixOutbox",
        queryScope: "COLLECTION",
        fields: [
          { fieldPath: "state", order: "ASCENDING" },
          { fieldPath: orderedField, order: "ASCENDING" },
        ],
      });
    },
  );
});

describe("Firebase emulator CLI arguments", () => {
  it("starts the full interactive suite with the derived config", () => {
    expect(
      emulatorCliArgs({
        mode: "start",
        configPath: "/repo/firebase.emulator.json",
      }),
    ).toEqual([
      "emulators:start",
      "--project",
      "demo-njpbs",
      "--config",
      "/repo/firebase.emulator.json",
    ]);
  });

  it("passes one test command and the requested emulator set to emulators:exec", () => {
    expect(
      emulatorCliArgs({
        mode: "exec",
        only: "auth,firestore,functions",
        command: "vitest run tests/functions",
        configPath: "/repo/firebase.emulator.json",
      }),
    ).toEqual([
      "emulators:exec",
      "--project",
      "demo-njpbs",
      "--only",
      "auth,firestore,functions",
      "--config",
      "/repo/firebase.emulator.json",
      "vitest run tests/functions",
    ]);
  });
});

describe("Firebase emulator process handling", () => {
  it("disables GCP metadata probes for emulator subprocesses", () => {
    expect(firebaseEmulatorEnv({ PATH: "/usr/bin" })).toEqual({
      PATH: "/usr/bin",
      METADATA_SERVER_DETECTION: "none",
    });
    expect(
      firebaseEmulatorEnv({ METADATA_SERVER_DETECTION: "ping-only" }),
    ).toMatchObject({ METADATA_SERVER_DETECTION: "ping-only" });
  });

  it("keeps this repository's emulator files apart from other projects, and leaves the folder of a GitHub job alone", () => {
    const own = { FIREBASE_EMULATORS_PATH: join(homedir(), ".cache", "firebase", "emulators-njpbs") };
    expect(emulatorFolderEnv({})).toEqual(own);
    // The local Admin run and the restore drills set CI themselves.
    expect(emulatorFolderEnv({ CI: "true" })).toEqual(own);
    expect(emulatorFolderEnv({ CI: "true", GITHUB_ACTIONS: "true" })).toEqual({});
    expect(emulatorFolderEnv({ GITHUB_ACTIONS: "true", FIREBASE_EMULATORS_PATH: "/chosen" })).toEqual({
      FIREBASE_EMULATORS_PATH: "/chosen",
    });
  });

  it("gives that folder to every script that starts Firebase", () => {
    const starters = execFileSync("git", ["grep", "-lE", "firebase-tools.*bin.*firebase\\.js", "--", "scripts"], {
      encoding: "utf8",
    })
      .trim()
      .split("\n");
    expect(starters).toContain("scripts/run-firebase-emulators.mjs");
    for (const path of starters) expect(readFileSync(path, "utf8"), path).toContain("emulatorFolderEnv()");
  });

  it("lets the inherited Windows console signal reach Firebase without force-killing it", () => {
    expect(shouldForwardEmulatorSignal("win32")).toBe(false);
    expect(shouldForwardEmulatorSignal("linux")).toBe(true);
  });

  it.each([
    "scripts/firebase-emulator-config.mjs",
    "scripts/run-firebase-emulators.mjs",
  ])("runs Firebase CI when %s changes", (path) => {
    expect(classifyPath(path)?.firebase).toBe(true);
  });

  // A cache miss downloads a jar; one refused download must not fail the run (#954).
  it("repeats a lost emulator download and skips emulators without a jar", async () => {
    const { emulatorsToFetch, fetchEmulators } = await import("../../scripts/run-firebase-emulators.mjs");
    // The interactive suite starts every enabled emulator; the disabled UI is not downloaded.
    expect(emulatorsToFetch({ mode: "start" }, JSON.parse(readFileSync("firebase.json", "utf8"))))
      .toEqual(["auth", "firestore", "functions", "storage"]);
    expect(emulatorsToFetch({ mode: "exec", only: "auth,firestore" }, {})).toEqual(["auth", "firestore"]);
    const calls = [];
    let refusals = 1;
    await fetchEmulators(["auth", "firestore", "functions", "storage"], { wait: async () => {}, download: async (name) => {
      calls.push(name);
      if (name === "firestore" && refusals-- > 0) throw new Error("download failed, status 503: Service Unavailable");
    } });
    expect(calls).toEqual(["firestore", "firestore", "storage"]);
    // A refusal that a repeat cannot fix ends the run at once.
    let missing = 0;
    await expect(fetchEmulators(["firestore"], { wait: async () => {}, download: async () => {
      missing += 1;
      throw new Error("download failed, status 404: Not Found");
    } })).rejects.toThrow("status 404");
    expect(missing).toBe(1);
    // The Firebase CLI wraps a lost connection and keeps it in `original`.
    let wrapped = 1;
    await fetchEmulators(["storage"], { wait: async () => {}, download: async () => {
      if (wrapped-- > 0) throw Object.assign(new Error("Failed to make request to https://storage.googleapis.com/x.jar"),
        { original: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }) });
    } });
    expect(wrapped).toBe(-1);
  });

  it("keys each emulator cache to the Firebase CLI version its job reads from the lockfile", () => {
    const jobs = FIREBASE_CI_WORKFLOW.split(/^jobs:\n/m)[1].split(/^ {2}(?=[\w-]+:\n)/m);
    const cachedJobs = jobs.filter((job) => job.includes("~/.cache/firebase/emulators"));
    expect(cachedJobs.length).toBeGreaterThan(0);
    for (const job of cachedJobs) {
      const reader = job.indexOf("id: firebase-cli");
      const key = job.indexOf(
        "key: ${{ runner.os }}-firebase-emulators-${{ steps.firebase-cli.outputs.version }}",
      );
      expect(reader).toBeGreaterThan(-1);
      expect(key).toBeGreaterThan(reader);
      expect(job).toContain(
        `require('./package-lock.json').packages['node_modules/firebase-tools'].version`,
      );
      expect(job.match(/firebase-emulators-/g)).toHaveLength(1);
    }
  });

  it("passes the shared emulator port overrides into the interactive admin client", () => {
    expect(ADMIN_VITE_CONFIG).toContain("resolveFirebaseEmulatorConfig");
    for (const key of ["VITE_AUTH_EMULATOR_PORT", "VITE_FIRESTORE_EMULATOR_PORT", "VITE_FUNCTIONS_EMULATOR_PORT"]) {
      expect(ADMIN_VITE_CONFIG).toContain(`"import.meta.env.${key}"`);
    }
    for (const emulator of ["auth", "firestore"]) {
      expect(ADMIN_FIREBASE_CLIENT).toContain(`resolveEmulatorPort(firebaseEnv, "${emulator}")`);
    }
    expect(ADMIN_FIREBASE_CLIENT).not.toMatch(/127\.0\.0\.1:(9099|8080)/);
    expect(ADMIN_FUNCTIONS_CLIENT).toContain(
      "{ VITE_FUNCTIONS_EMULATOR_PORT: import.meta.env.VITE_FUNCTIONS_EMULATOR_PORT }",
    );
    expect(ADMIN_FUNCTIONS_CLIENT).not.toContain("127.0.0.1:5001");
  });

  it.each([
    "firebase.json",
    "scripts/firebase-emulator-config.mjs",
    "scripts/firebase-emulator-config.d.mts",
    "site/src/styles/design-tokens.css",
  ])("runs Admin CI when %s changes", (path) => {
    expect(classifyPath(path)?.admin).toBe(true);
  });
});
