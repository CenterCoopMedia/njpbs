import { readFileSync } from "node:fs";
import { createServer } from "node:net";

const DEFAULT_PROJECT = "demo-njpbs";
const MIN_PORT = 1;
const MAX_PORT = 65_535;
const FIREBASE_INTERNAL_PORTS = [
  { name: "Admin preview", port: 4173 },
  { name: "emulator hub", port: 4400 },
  { name: "logging emulator", port: 4500 },
];

function firestorePort(env) {
  const raw = env.FIRESTORE_EMULATOR_PORT;
  if (raw === undefined || String(raw).trim() === "") return null;

  const value = String(raw).trim();
  if (!/^\d+$/.test(value)) {
    throw new Error(
      `FIRESTORE_EMULATOR_PORT must be an integer from ${MIN_PORT} to ${MAX_PORT}.`,
    );
  }

  const port = Number(value);
  if (port < MIN_PORT || port > MAX_PORT) {
    throw new Error(
      `FIRESTORE_EMULATOR_PORT must be an integer from ${MIN_PORT} to ${MAX_PORT}.`,
    );
  }
  return port;
}

export function resolveFirebaseEmulatorConfig(config, env = process.env) {
  const port = firestorePort(env);
  if (port === null) return config;

  const declaredPorts = Object.entries(config?.emulators ?? {})
    .filter(([name, value]) => name !== "firestore" && typeof value?.port === "number")
    .map(([name, value]) => ({
      name: `${name[0].toUpperCase()}${name.slice(1)}`,
      port: value.port,
    }));
  const conflict = [...declaredPorts, ...FIREBASE_INTERNAL_PORTS].find(
    (entry) => entry.port === port,
  );
  if (conflict) {
    throw new Error(
      `FIRESTORE_EMULATOR_PORT ${port} conflicts with the ${conflict.name} port.`,
    );
  }

  return {
    ...config,
    emulators: {
      ...config?.emulators,
      firestore: {
        ...config?.emulators?.firestore,
        port,
      },
    },
  };
}

export function shouldForwardEmulatorSignal(platform = process.platform) {
  return platform !== "win32";
}

export function firebaseEmulatorEnv(env = process.env) {
  return {
    ...env,
    // Emulator subprocesses never need Compute Engine metadata. Firebase Admin
    // 14 otherwise probes it on non-GCP hosts, which adds avoidable latency and
    // can push the first emulator assertion past the default test timeout.
    METADATA_SERVER_DETECTION:
      String(env.METADATA_SERVER_DETECTION ?? "").trim() || "none",
  };
}

export function emulatorCliArgs({
  mode,
  only,
  command,
  configPath,
  project = DEFAULT_PROJECT,
}) {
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
    return [
      "emulators:exec",
      "--project",
      project,
      "--only",
      only,
      "--config",
      configPath,
      command,
    ];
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
  return new Promise(resolve => {
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });
}

export async function isolatedEmulatorPorts(count) {
  const first = 20_000;
  const end = Math.min(firstEphemeralPort(), 32_768);
  if (end - first < count) throw new Error(`The ephemeral port range starts at ${end}; isolated emulator ports need ${first} to ${first + count}.`);
  const ports = [];
  const start = first + Math.floor(Math.random() * (end - first));
  for (let offset = 0; offset < end - first && ports.length < count; offset++) {
    const port = first + ((start - first + offset) % (end - first));
    if (await listenable(port)) ports.push(port);
  }
  if (ports.length < count) throw new Error(`Found ${ports.length} of ${count} free ports from ${first} to ${end - 1}.`);
  return ports;
}
