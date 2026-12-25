import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";

const DEFAULT_PROJECT = "demo-njpbs";
const MIN_PORT = 1;
const MAX_PORT = 65_535;
const FIREBASE_INTERNAL_PORTS = [
  { name: "Admin preview", port: 4173 },
  { name: "emulator hub", port: 4400 },
  { name: "logging emulator", port: 4500 },
];

// One variable per emulator pins its port: <NAME>_EMULATOR_PORT.
const PINNABLE = ["auth", "firestore", "functions", "storage"];
const pinVariable = (name) => `${name.toUpperCase()}_EMULATOR_PORT`;
const label = (name) => `${name[0].toUpperCase()}${name.slice(1)}`;

function pinnedPort(env, name) {
  const variable = pinVariable(name);
  // config-input: AUTH_EMULATOR_PORT, FIRESTORE_EMULATOR_PORT, FUNCTIONS_EMULATOR_PORT, STORAGE_EMULATOR_PORT
  const raw = env[variable];
  if (raw === undefined || String(raw).trim() === "") return null;

  const value = String(raw).trim();
  const port = /^\d+$/.test(value) ? Number(value) : NaN;
  if (!(port >= MIN_PORT && port <= MAX_PORT)) {
    throw new Error(`${variable} must be an integer from ${MIN_PORT} to ${MAX_PORT}.`);
  }
  return port;
}

const pinnedPorts = (env) =>
  new Map(PINNABLE.map((name) => [name, pinnedPort(env, name)]).filter(([, port]) => port !== null));

/** firebase.json with each pinned emulator port applied. */
export function resolveFirebaseEmulatorConfig(config, env = process.env) {
  const pinned = pinnedPorts(env);
  if (pinned.size === 0) return config;

  const emulators = { ...config?.emulators };
  for (const [name, port] of pinned) {
    const others = [
      ...Object.entries(emulators)
        .filter(([other, value]) => other !== name && typeof value?.port === "number")
        .map(([other, value]) => ({ name: label(other), port: pinned.get(other) ?? value.port })),
      ...FIREBASE_INTERNAL_PORTS,
    ];
    const conflict = others.find((entry) => entry.port === port);
    if (conflict) throw new Error(`${pinVariable(name)} ${port} conflicts with the ${conflict.name} port.`);
    emulators[name] = { ...emulators[name], port };
  }
  return { ...config, emulators };
}

// Ports firebase-tools binds besides each emulator's own: without a config
// entry it checks a default, then binds later, so two runs can take the same one.
const SUPPORT_PORTS = [["hub"], ["logging"], ["eventarc"], ["tasks"], ["firestore", "websocketPort"]];

/**
 * Gives every emulator of an exec run that no <NAME>_EMULATOR_PORT pins its
 * own free port, so runs on one host never collide (another worker's emulator
 * held 9099 and 4400 on shitbox, Dec. 14, 2026).
 */
export async function withFreeEmulatorPorts(config, env = process.env, pick = isolatedEmulatorPorts) {
  const pinned = pinnedPorts(env);
  const slots = [
    ...Object.entries(config?.emulators ?? {})
      .filter(([name, value]) => typeof value?.port === "number" && !pinned.has(name))
      .map(([name]) => [name, "port"]),
    ...SUPPORT_PORTS.map(([name, key = "port"]) => [name, key]),
  ];
  const taken = new Set(pinned.values());
  const ports = (await pick(slots.length + taken.size)).filter((port) => !taken.has(port));
  const emulators = structuredClone(config?.emulators ?? {});
  slots.forEach(([name, key], index) => {
    emulators[name] = { ...emulators[name], host: "127.0.0.1", [key]: ports[index] };
  });
  return { ...config, emulators };
}

/** FUNCTIONS_EMULATOR_HOST for the child; emulators:exec exports every other emulator host itself. */
export function functionsEmulatorEnv(config) {
  const port = config?.emulators?.functions?.port;
  return typeof port === "number" ? { FUNCTIONS_EMULATOR_HOST: `127.0.0.1:${port}` } : {};
}

export function shouldForwardEmulatorSignal(platform = process.platform) {
  return platform !== "win32";
}

/**
 * The folder for this repository's emulator files. In its default folder, which every project of an account shares,
 * firebase-tools deletes each other version after a download, so two projects with different pins would download
 * about 130 MB at every switch. A GitHub job has one project and caches the default folder. `CI` is no test for that:
 * the local Admin run and the restore drills set it too.
 */
export function emulatorFolderEnv(env = process.env) {
  if (env.FIREBASE_EMULATORS_PATH) return { FIREBASE_EMULATORS_PATH: env.FIREBASE_EMULATORS_PATH };
  if (env.GITHUB_ACTIONS) return {};
  return { FIREBASE_EMULATORS_PATH: join(homedir(), ".cache", "firebase", "emulators-njpbs") };
}

export function firebaseEmulatorEnv(env = process.env) {
  return {
    ...env,
    // Emulator subprocesses never need Compute Engine metadata. Firebase Admin
    // 14 otherwise probes it on non-GCP hosts, which adds avoidable latency and
    // can push the first emulator assertion past the default test timeout.
    METADATA_SERVER_DETECTION: String(env.METADATA_SERVER_DETECTION ?? "").trim() || "none",
  };
}

export function emulatorCliArgs({ mode, only, command, configPath, project = DEFAULT_PROJECT }) {
  if (typeof configPath !== "string" || configPath.length === 0) {
    throw new Error("The Firebase emulator config path is required.");
  }
  if (typeof project !== "string" || project.length === 0) {
    throw new Error("The Firebase project id is required.");
  }

  if (mode === "start") {
    return ["emulators:start", "--project", project, "--config", configPath];
  }

  if (mode === "exec") {
    if (typeof only !== "string" || only.length === 0) {
      throw new Error("The emulator list is required for exec mode.");
    }
    if (typeof command !== "string" || command.length === 0) {
      throw new Error("The test command is required for exec mode.");
    }
    return ["emulators:exec", "--project", project, "--only", only, "--config", configPath, command];
  }

  throw new Error('The emulator mode must be either "start" or "exec".');
}

// Ports for an isolated emulator suite must sit below every operating system's
// ephemeral range (Linux 32768 and up, macOS and Windows 49152 and up). A port
// taken from listen(0) is ephemeral: once the probe closes it, an outgoing
// connection can use it as its local port. firebase-tools checks the Logging
// port, starts Firestore, then binds the Logging WebSocket with no error
// listener, so that collision ends the CLI with "An unexpected error has
// occurred" (#549). Below the ephemeral range only a listener can hold a port.
function firstEphemeralPort() {
  try {
    return Number(readFileSync("/proc/sys/net/ipv4/ip_local_port_range", "utf8").trim().split(/\s+/)[0]);
  } catch {
    return 32_768;
  }
}

function listenable(port) {
  const server = createServer();
  return new Promise((resolve) => {
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });
}

export async function isolatedEmulatorPorts(count) {
  const first = 20_000;
  const end = Math.min(firstEphemeralPort(), 32_768);
  if (end - first < count)
    throw new Error(
      `The ephemeral port range starts at ${end}; isolated emulator ports need ${first} to ${first + count}.`,
    );
  const ports = [];
  const start = first + Math.floor(Math.random() * (end - first));
  for (let offset = 0; offset < end - first && ports.length < count; offset++) {
    const port = first + ((start - first + offset) % (end - first));
    if (await listenable(port)) ports.push(port);
  }
  if (ports.length < count)
    throw new Error(`Found ${ports.length} of ${count} free ports from ${first} to ${end - 1}.`);
  return ports;
}
