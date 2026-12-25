#!/usr/bin/env node

import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import {
  emulatorCliArgs,
  emulatorFolderEnv,
  firebaseEmulatorEnv,
  functionsEmulatorEnv,
  resolveFirebaseEmulatorConfig,
  shouldForwardEmulatorSignal,
  withFreeEmulatorPorts,
} from "./firebase-emulator-config.mjs";
import { prepareEmulatorEnv } from "./prepare-emulator-env.mjs";
import { faultText, repeatNetworkFault } from "./lib/network-fault.mjs";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const sourceConfigPath = join(repoRoot, "firebase.json");
const firebaseEntry = join(repoRoot, "node_modules", "firebase-tools", "lib", "bin", "firebase.js");

function invocation(argv) {
  const [mode, only, command, ...extra] = argv;
  if (extra.length > 0) {
    throw new Error("The Firebase emulator wrapper received unexpected arguments.");
  }
  if (mode === "start") return { mode };
  if (mode === "exec") return { mode, only, command };
  throw new Error('Usage: run-firebase-emulators.mjs start | exec <only> "<command>"');
}

// A cache miss downloads an emulator jar from Google's storage once, and one refused download fails the run.
// Firebase skips a jar already in the cache; a lost connection or a 5xx repeats under the deploy's network rule.
const DOWNLOADED_EMULATORS = new Set(["database", "firestore", "pubsub", "storage", "ui"]);
/** The emulators this run starts: the requested ones, or every enabled one in the config. */
export function emulatorsToFetch(requested, config) {
  return requested.mode === "exec"
    ? requested.only.split(",")
    : Object.entries(config.emulators ?? {})
        .filter(([, value]) => typeof value === "object" && value?.enabled !== false)
        .map(([name]) => name);
}
export async function fetchEmulators(names, { download, wait } = {}) {
  download ??= createRequire(import.meta.url)(
    join(repoRoot, "node_modules/firebase-tools/lib/emulator/downloadableEmulators.js"),
  ).downloadIfNecessary;
  for (const name of names.filter((item) => DOWNLOADED_EMULATORS.has(item))) {
    await repeatNetworkFault(`Firebase ${name} emulator download`, () => download(name), {
      // Firebase names a refused download "download failed, status 503"; the rule reads HTTP statuses.
      text: (error) => faultText(error).replace(/download failed, status (\d{3})/g, "HTTP $1"),
      ...(wait ? { wait } : {}),
    });
  }
}

async function run() {
  const requested = invocation(process.argv.slice(2));
  // Set before firebase-tools loads: it reads the folder once, here for the download and again in the child.
  Object.assign(process.env, emulatorFolderEnv());
  if (requested.mode === "start" || requested.only?.split(",").includes("functions")) {
    prepareEmulatorEnv();
  }
  if (!existsSync(firebaseEntry)) {
    throw new Error("firebase-tools is not installed. Run npm install at the repository root.");
  }

  const sourceConfig = JSON.parse(readFileSync(sourceConfigPath, "utf8"));
  const fixedConfig = resolveFirebaseEmulatorConfig(sourceConfig);
  // Known race (coordinator ruling, Dec. 14, 2026): a picked port is free only
  // when probed, so a concurrent run can take it before Firebase binds it.
  // That run fails loudly with "port taken" (about 0.1% per concurrent pair).
  // If CI or a worker ever hits it, claim ports host-wide in isolatedEmulatorPorts.
  const resolvedConfig = requested.mode === "exec" ? await withFreeEmulatorPorts(fixedConfig) : fixedConfig;
  const hasOverride = resolvedConfig !== sourceConfig;
  const generatedConfigPath = hasOverride
    ? join(repoRoot, `.firebase-emulator-${process.pid}-${randomUUID()}.json`)
    : null;
  const configPath = generatedConfigPath ?? sourceConfigPath;
  await fetchEmulators(emulatorsToFetch(requested, resolvedConfig));

  try {
    if (generatedConfigPath) {
      writeFileSync(generatedConfigPath, `${JSON.stringify(resolvedConfig, null, 2)}\n`, {
        encoding: "utf8",
        flag: "wx",
        mode: 0o600,
      });
    }

    const child = spawn(process.execPath, [firebaseEntry, ...emulatorCliArgs({ ...requested, configPath })], {
      cwd: repoRoot,
      env: { ...firebaseEmulatorEnv(), ...functionsEmulatorEnv(resolvedConfig) },
      stdio: "inherit",
    });

    const forwardSignal = (signal) => {
      if (shouldForwardEmulatorSignal() && child.exitCode === null && child.signalCode === null) {
        child.kill(signal);
      }
    };
    const forwardSigint = () => forwardSignal("SIGINT");
    const forwardSigterm = () => forwardSignal("SIGTERM");
    process.once("SIGINT", forwardSigint);
    process.once("SIGTERM", forwardSigterm);

    try {
      const [status, signal] = await once(child, "exit");
      if (signal === "SIGINT") {
        process.exitCode = 130;
      } else if (signal === "SIGTERM") {
        process.exitCode = 143;
      } else if (signal) {
        throw new Error(`Firebase emulator command stopped by signal ${signal}.`);
      } else if (typeof status === "number") {
        process.exitCode = status;
      } else {
        throw new Error("Firebase emulator command exited without a status.");
      }
    } finally {
      process.removeListener("SIGINT", forwardSigint);
      process.removeListener("SIGTERM", forwardSigterm);
    }
  } finally {
    if (generatedConfigPath) rmSync(generatedConfigPath, { force: true });
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    await run();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
