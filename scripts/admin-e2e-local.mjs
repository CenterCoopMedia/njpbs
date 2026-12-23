#!/usr/bin/env node

import { randomBytes, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { once } from "node:events";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { failureText } from "./lib/provider-call.mjs";
import { prepareEmulatorEnv } from "./prepare-emulator-env.mjs";
import { isolatedEmulatorPorts } from "./firebase-emulator-config.mjs";
import {
  adminBuildEmulatorEnv,
  assertEmulatorEnvironment,
  assertFunctionsEmulatorEnvContract,
  assertIsolatedEmulatorOutput,
  assertProductionEndpointsAbsent,
  assertSafeHostEnvironment,
  cleanupFunctionsSecretOverride,
  createFunctionsSecretOverride,
  loopbackOrigin,
  sanitizedSubprocessEnv,
} from "./lib/admin-e2e-guard.mjs";
import {
  ADMIN_E2E_POST_FIXTURE,
  ADMIN_E2E_IDENTITIES,
  closeFixtureClients,
  createFixtureClients,
  proveFixtureProjectEmpty,
  provePostPublication,
  proveRevisionRestore,
  resetFixtureProject,
  seedFixtureProject,
  waitForEditorLockRelease,
} from "./lib/admin-e2e-fixtures.mjs";
import {
  assertEditorTitleValue,
  assertHomeSnapshot,
  assertPostEditorSnapshot,
  assertRefOnlyActions,
  clickNamedCommand,
  editorTitleFillCommand,
  jsonSnapshot,
  publicationOutcome,
  runAgentBrowserBatch,
  scopedTreeRef,
  signInEmailCommand,
  signInPasswordCommand,
  signInSnapshotCommands,
  signInSubmitCommand,
} from "./lib/admin-e2e-browser.mjs";
import {
  AdminE2ETerminationError,
  createStreamOutputGuard,
  forwardSignalAndWait,
  waitForOwnedPreview,
} from "./lib/admin-e2e-process.mjs";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const adminRoot = join(repoRoot, "admin");
const adminDist = join(adminRoot, "dist");
const emulatorWrapper = join(repoRoot, "scripts", "run-firebase-emulators.mjs");
const viteEntry = join(repoRoot, "node_modules", "vite", "bin", "vite.js");
const INSIDE_FLAG = "--inside-emulators";
const HEALTH_PROBE_FLAG = "--health-probe";
const INSIDE_HEALTH_PROBE_FLAG = "--inside-health-probe";
// Every server of a run takes a free port, so two runs share a host (#1533).
// insideEmulators sets the preview origin once, before any browser step reads it.
let adminOrigin = null;
const functionsHealthUrl = (functionsPort) => `${loopbackOrigin(functionsPort)}/demo-njpbs/us-central1/health`;

function childExit(child, label) {
  return once(child, "exit").then(([status, signal]) => {
    if (status !== 0 || signal) {
      throw new Error(`${label} failed.`);
    }
  });
}

async function runInherited(executable, args, options, label, timeoutMs = null) {
  const child = spawn(executable, args, { ...options, stdio: "inherit" });
  if (timeoutMs === null) {
    await childExit(child, label);
    return;
  }
  let timer;
  const outcome = await Promise.race([
    childExit(child, label).then(() => "exit"),
    new Promise((resolveWait) => {
      timer = setTimeout(() => resolveWait("timeout"), timeoutMs);
    }),
  ]);
  clearTimeout(timer);
  if (outcome === "timeout") {
    await stopChild(child);
    throw new Error(`${label} timed out.`);
  }
}

async function runGuardedInherited(executable, args, options, label) {
  const child = spawn(executable, args, {
    ...options,
    stdio: ["inherit", "pipe", "pipe"],
  });
  let guardError = null;
  let termination = null;
  const inspectOutput = createStreamOutputGuard(assertIsolatedEmulatorOutput);
  const inspect = (stream, chunk, destination) => {
    destination.write(chunk);
    if (guardError) return;
    try {
      inspectOutput(stream, chunk);
    } catch (error) {
      guardError = error;
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    }
  };
  child.stdout.on("data", (chunk) => inspect("stdout", chunk, process.stdout));
  child.stderr.on("data", (chunk) => inspect("stderr", chunk, process.stderr));
  const forward = (signal) => {
    if (termination) return;
    termination = { signal, wait: forwardSignalAndWait(child, signal) };
  };
  const forwardSigint = () => forward("SIGINT");
  const forwardSigterm = () => forward("SIGTERM");
  process.once("SIGINT", forwardSigint);
  process.once("SIGTERM", forwardSigterm);
  try {
    const [status, signal] = await once(child, "exit");
    if (termination) {
      await termination.wait;
      throw new AdminE2ETerminationError(termination.signal);
    }
    if (guardError) throw guardError;
    if (status !== 0 || signal) throw new Error(`${label} failed.`);
  } finally {
    process.removeListener("SIGINT", forwardSigint);
    process.removeListener("SIGTERM", forwardSigterm);
  }
}

async function waitForHttp(url, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { redirect: "manual" });
      if (response.ok) return;
    } catch {
      // The loopback preview has not bound its port yet.
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 250));
  }
  throw new Error("Admin E2E preview did not become ready.");
}

async function stopChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  const stopped = await Promise.race([
    once(child, "exit").then(() => true),
    new Promise((resolveWait) => setTimeout(() => resolveWait(false), 5_000)),
  ]);
  if (!stopped && child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL");
    await once(child, "exit");
  }
}

async function browserStage(label, action) {
  try {
    return await action();
  } catch {
    // Stage only. Browser values, command input, and captured output can include
    // the in-memory password and must never enter an error or log.
    throw new Error(`Admin E2E browser stage failed: ${label}.`);
  }
}

async function browserActivate({ label, snapshot, role, name, env, session }) {
  const refCommand = await browserStage(`${label} ref parse`, () => clickNamedCommand(snapshot, role, name));
  await browserActivateCommand({ label, refCommand, env, session });
}

async function browserActivateCommand({ label, refCommand, env, session }) {
  assertRefOnlyActions([refCommand]);
  await browserStage(label, () =>
    runAgentBrowserBatch(
      [
        ["focus", refCommand[1]],
        ["press", "Enter"],
        ["wait", "500"],
      ],
      {
        env,
        session,
        timeoutMs: 90_000,
      },
    ),
  );
}

async function waitForStableBrowserSnapshot({ label, text, env, session, selector = null }) {
  return browserStage(label, async () => {
    const deadline = Date.now() + 90_000;
    let previousTree = null;
    let stableCount = 0;
    while (Date.now() < deadline) {
      const snapshot = await jsonSnapshot(
        [
          ["wait", "500"],
          ["snapshot", "-c", ...(selector ? ["-s", selector] : [])],
        ],
        { env, session, timeoutMs: 90_000 },
      );
      const tree = snapshot?.snapshot;
      if (typeof tree !== "string" || !tree.includes(text)) {
        previousTree = null;
        stableCount = 0;
        continue;
      }
      if (tree === previousTree) {
        stableCount += 1;
      } else {
        previousTree = tree;
        stableCount = 1;
      }
      // Re-resolve the action from a snapshot that stayed unchanged across a
      // full second. Home completes several independent calls after its record
      // list appears, and any of those React commits invalidates earlier refs.
      if (stableCount >= 3) return snapshot;
    }
    throw new Error("The browser surface did not become stable.");
  });
}

async function waitForNamedControlSnapshot({ label, role, name, env, session, selector = null }) {
  return browserStage(label, async () => {
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      const snapshot = await jsonSnapshot(
        [
          ["wait", "500"],
          ["snapshot", "-c", ...(selector ? ["-s", selector] : [])],
        ],
        { env, session, timeoutMs: 90_000 },
      );
      if (typeof snapshot?.snapshot !== "string") continue;
      try {
        clickNamedCommand(snapshot, role, name);
        return snapshot;
      } catch {
        // The editor lock or a preceding React commit can leave a visible
        // control disabled or its ref stale for one snapshot. Re-snapshot
        // until the exact named control has a current actionable ref.
      }
    }
    throw new Error("The required browser control did not become actionable.");
  });
}

async function waitForPostEditor({ label, title, env, session }) {
  return browserStage(label, async () => {
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      const snapshot = await jsonSnapshot(
        [
          ["wait", "500"],
          ["snapshot", "-c"],
        ],
        { env, session, timeoutMs: 90_000 },
      );
      try {
        assertPostEditorSnapshot(snapshot, {
          origin: adminOrigin,
          route: ADMIN_E2E_POST_FIXTURE.route,
        });
        const titleRef = scopedTreeRef(snapshot, "textbox", "Headline");
        const value = await jsonSnapshot([["get", "value", titleRef]], {
          env,
          session,
          timeoutMs: 90_000,
        });
        assertEditorTitleValue(value, title);
        return snapshot;
      } catch {
        // The editor mounts its form before the record read fills the Headline
        // field. Re-snapshot until the field carries the expected title.
      }
    }
    throw new Error("The Post editor did not show the expected title.");
  });
}

async function waitForPublication({ label, env, session }) {
  return browserStage(label, async () => {
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      const snapshot = await jsonSnapshot(
        [
          ["wait", "500"],
          ["snapshot", "-c"],
        ],
        { env, session, timeoutMs: 90_000 },
      );
      const outcome = publicationOutcome(snapshot);
      if (outcome === "started") return snapshot;
      if (outcome === "failed") throw new Error("Publication did not start.");
    }
    throw new Error("The publication receipt did not appear.");
  });
}

async function signInBrowser({ env, password, session, homeTitle }) {
  const signInSnapshot = await browserStage("initial form snapshot", () =>
    jsonSnapshot(signInSnapshotCommands(adminOrigin), {
      env,
      session,
    }),
  );
  const superAdmin = ADMIN_E2E_IDENTITIES.find((identity) => identity.id === "superAdmin");
  const emailCommand = await browserStage("initial form ref parse", () =>
    signInEmailCommand(signInSnapshot, superAdmin.email),
  );
  const passwordCommand = await browserStage("password ref parse", () =>
    signInPasswordCommand(signInSnapshot, password),
  );
  const submitCommand = await browserStage("submit ref parse", () => signInSubmitCommand(signInSnapshot));
  assertRefOnlyActions([emailCommand, passwordCommand, submitCommand]);
  // Resolve form refs before filling credentials. The password subprocess
  // receives one JSON command on stdin and discards its output.
  await browserStage("email fill", () => runAgentBrowserBatch([emailCommand], { env, session }));
  await browserStage("password fill", () => runAgentBrowserBatch([passwordCommand], { env, session }));
  // agent-browser does not scroll before a click, and the submit button sits
  // below the fold. Focus plus Enter scrolls it into view and submits the form.
  await browserActivateCommand({
    label: "form submit",
    refCommand: submitCommand,
    env,
    session,
  });
  // The fixture appears only on signed-in Home, after the form unmounts.
  await browserStage("signed-in fixture wait", () =>
    runAgentBrowserBatch([["wait", "--text", homeTitle]], { env, session }),
  );

  return browserStage("Home wait", async () => {
    const snapshot = await waitForStableBrowserSnapshot({
      label: "stable Home wait",
      text: homeTitle,
      env,
      session,
    });
    assertHomeSnapshot(snapshot, { origin: adminOrigin, expectedTitle: homeTitle });
    return snapshot;
  });
}

async function saveEditedTitle({ label, from, to, env, session }) {
  const editorSnapshot = await waitForPostEditor({
    label: `${label} editor wait`,
    title: from,
    env,
    session,
  });
  const titleFill = await browserStage(`${label} Headline ref parse`, () => editorTitleFillCommand(editorSnapshot, to));
  assertRefOnlyActions([titleFill]);
  await browserStage(`${label} Headline fill`, () => runAgentBrowserBatch([titleFill], { env, session }));
  await waitForPostEditor({
    label: `${label} edited Headline wait`,
    title: to,
    env,
    session,
  });
  const saveSnapshot = await waitForNamedControlSnapshot({
    label: `${label} Save draft wait`,
    role: "button",
    name: "Save draft",
    env,
    session,
  });
  await browserActivate({
    label: `${label} Save draft`,
    snapshot: saveSnapshot,
    role: "button",
    name: "Save draft",
    env,
    session,
  });
}

async function activateWhenReady({ label, role, name, env, session }) {
  const snapshot = await waitForNamedControlSnapshot({
    label: `${label} wait`,
    role,
    name,
    env,
    session,
  });
  await browserActivate({ label, snapshot, role, name, env, session });
}

// This smoke checks the publishing and restore receipts at the point each
// operation completes, before a subsequent edit or session changes the draft.
async function runBrowserSmoke({ env, firestore, password }) {
  const fixture = ADMIN_E2E_POST_FIXTURE;
  await runInherited(
    "agent-browser",
    ["doctor", "--offline", "--quick"],
    { cwd: repoRoot, env },
    "agent-browser doctor",
    30_000,
  );
  let session = `njpbs-admin-e2e-${process.pid}-${randomUUID()}`;
  try {
    const homeSnapshot = await signInBrowser({
      env,
      password,
      session,
      homeTitle: fixture.title,
    });
    console.log("Browser smoke: signed in through snapshot refs and opened Home.");

    await browserActivate({
      label: "fixture link activation",
      snapshot: homeSnapshot,
      role: "link",
      name: fixture.title,
      env,
      session,
    });
    await saveEditedTitle({
      label: "publish edit",
      from: fixture.title,
      to: fixture.editedTitle,
      env,
      session,
    });
    await activateWhenReady({
      label: "publishing menu open",
      role: "button",
      name: "Review & publish",
      env,
      session,
    });
    // Publish stays disabled while the edit is unsaved or the save is still
    // running, so an enabled Publish item is the saved-draft signal.
    await activateWhenReady({
      label: "Publish",
      role: "button",
      name: "Publish",
      env,
      session,
    });
    await waitForPublication({ label: "publication receipt wait", env, session });
    console.log("Browser publish flow: opened the Post, saved an edited title, and published it.");
    const publishProof = await provePostPublication({ firestore });
    console.log(
      `Publish receipts: Post version ${publishProof.contentVersion} published ` +
        `with the edited title, ${publishProof.transport} queue row pending, ` +
        `${publishProof.publishSnapshotAuditRecords} publish audit row.`,
    );

    // Restore is disabled while the Post is published. A draft save starts a
    // revision, as staff would, and an enabled Restore item is its saved signal.
    await saveEditedTitle({
      label: "revision edit",
      from: fixture.editedTitle,
      to: fixture.draftTitle,
      env,
      session,
    });
    await activateWhenReady({
      label: "revision history open",
      role: "button",
      name: "Revision history",
      env,
      session,
    });
    for (const [label, name] of [
      ["revision inspect", `Inspect version ${fixture.version}`],
      ["revision restore", `Restore version ${fixture.version}`],
      ["revision restore confirm", `Confirm restore of version ${fixture.version}`],
    ]) {
      await activateWhenReady({ label, role: "button", name, env, session });
    }
    await waitForPostEditor({
      label: "restored Headline wait",
      title: fixture.title,
      env,
      session,
    });
    console.log(`Browser restore flow: restored version ${fixture.version} and the Headline shows the original title.`);
    const restoreProof = await proveRevisionRestore({
      firestore,
      publishedVersion: publishProof.contentVersion,
    });
    console.log(
      `Restore receipts: Post version ${restoreProof.contentVersion} has the ` +
        `original title, ${restoreProof.restoreHistoryRecords} restore history row ` +
        `from ${restoreProof.sourceRevisionId}, ` +
        `${restoreProof.restoreAuditRecords} restore audit row.`,
    );

    // Closing the browser on the editor would keep its editing lock until the
    // lease expires, and the new session would only offer "Take over editing".
    await activateWhenReady({
      label: "leave restored editor",
      role: "link",
      name: "Back to newsroom home",
      env,
      session,
    });
    await waitForEditorLockRelease({ firestore });
    await browserStage("close browser before cold reload", () => runAgentBrowserBatch([["close"]], { env, session }));
    session = `njpbs-admin-e2e-reload-${process.pid}-${randomUUID()}`;
    await signInBrowser({ env, password, session, homeTitle: fixture.title });
    await browserStage("cold reload editor open", () =>
      runAgentBrowserBatch(
        [
          ["open", `${adminOrigin}${fixture.route}`],
          ["wait", "500"],
        ],
        { env, session, timeoutMs: 90_000 },
      ),
    );
    await waitForPostEditor({
      label: "cold reload Headline wait",
      title: fixture.title,
      env,
      session,
    });
    console.log("Browser cold reload: a new session signed in and the Post editor shows the restored title.");
  } finally {
    await runAgentBrowserBatch([["close"]], { env, session }).catch(() => {});
  }
}

async function insideEmulators() {
  const ports = assertEmulatorEnvironment(process.env, { requireFunctions: true });
  const runtimeDirectory = process.env.ADMIN_E2E_RUNTIME_DIR;
  if (!runtimeDirectory) {
    throw new Error("Admin E2E runtime directory is missing.");
  }
  const childEnv = sanitizedSubprocessEnv(process.env, { runtimeDirectory });
  const buildEnv = {
    ...childEnv,
    ...adminBuildEmulatorEnv(ports),
    VITE_USE_EMULATORS: "true",
  };
  const [previewPort] = await isolatedEmulatorPorts(1);
  adminOrigin = loopbackOrigin(previewPort);
  const clients = createFixtureClients();
  const password = randomBytes(32).toString("base64url");
  let preview = null;
  let primaryError = null;
  let cleanupProof = null;

  try {
    await waitForHttp(functionsHealthUrl(ports.functionsPort));
    await resetFixtureProject();
    console.log("Initial reset: Auth and Firestore emulator data cleared.");
    const seeded = await seedFixtureProject({
      auth: clients.auth,
      firestore: clients.firestore,
      password,
    });
    console.log(
      `Fixtures: ${seeded.authUsers} Auth users, ${seeded.approvedProfiles} approved profiles, ` +
        `${seeded.pendingProfiles} pending profile, ${seeded.sections} sections, ` +
        `${seeded.contentRecords} content record, and ` +
        `${seeded.versionHistoryRecords} revision row.`,
    );

    await runInherited(
      "npm",
      ["run", "admin:build"],
      { cwd: repoRoot, env: { ...buildEnv, BOARDWALK_PRIVATE_RESOURCES: "optional" } },
      "Admin E2E build",
    );
    assertProductionEndpointsAbsent(adminDist);
    console.log("Build scan: no production Admin, API, Firebase, or Functions endpoint.");

    preview = spawn(
      process.execPath,
      [viteEntry, "preview", "--host", "127.0.0.1", "--port", String(previewPort), "--strictPort"],
      {
        cwd: adminRoot,
        env: childEnv,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    preview.stderr.resume();
    await waitForOwnedPreview({
      child: preview,
      origin: adminOrigin,
      expectedStatusBody: readFileSync(join(adminDist, "admin-status.json"), "utf8"),
    });
    await runBrowserSmoke({
      env: childEnv,
      firestore: clients.firestore,
      password,
    });
  } catch (error) {
    primaryError = error;
  } finally {
    await stopChild(preview);
    try {
      await resetFixtureProject();
      cleanupProof = await proveFixtureProjectEmpty(clients);
      console.log(
        `Cleanup proof: ${cleanupProof.authUsers} Auth users and ` +
          `${cleanupProof.firestoreDocuments} Firestore documents remain.`,
      );
    } catch (cleanupError) {
      primaryError = primaryError
        ? new AggregateError([primaryError, cleanupError], "Admin E2E run and cleanup failed.")
        : cleanupError;
    }
    await closeFixtureClients(clients);
  }

  if (primaryError) throw primaryError;
  if (!cleanupProof) throw new Error("Admin E2E cleanup proof is missing.");
}

async function insideHealthProbe() {
  const { functionsPort } = assertEmulatorEnvironment(process.env, { requireFunctions: true });
  await waitForHttp(functionsHealthUrl(functionsPort));
  console.log("Functions health probe: loopback response received.");
}

async function outsideEmulators({ healthProbe = false } = {}) {
  assertSafeHostEnvironment(process.env);
  prepareEmulatorEnv(repoRoot);
  assertFunctionsEmulatorEnvContract(repoRoot);
  const runtimeDirectory = mkdtempSync(join(tmpdir(), "njpbs-admin-e2e-"));
  chmodSync(runtimeDirectory, 0o700);
  mkdirSync(join(runtimeDirectory, "config"), { mode: 0o700 });
  const env = sanitizedSubprocessEnv(process.env, { runtimeDirectory });
  // Firebase CLI resolves declared Functions secrets only from this exact
  // source-relative file. It contains one public emulator handshake value,
  // never a credential, and must not exist before or after this process.
  let secretOverride;
  try {
    secretOverride = createFunctionsSecretOverride(repoRoot);
  } catch (error) {
    rmSync(runtimeDirectory, { recursive: true, force: true });
    throw error;
  }
  let runError = null;
  let cleanupError = null;
  try {
    await runGuardedInherited(
      process.execPath,
      [
        emulatorWrapper,
        "exec",
        "auth,firestore,functions",
        healthProbe
          ? `node scripts/admin-e2e-local.mjs ${INSIDE_HEALTH_PROBE_FLAG}`
          : `node scripts/admin-e2e-local.mjs ${INSIDE_FLAG}`,
      ],
      { cwd: repoRoot, env },
      "Admin E2E emulator suite",
    );
  } catch (error) {
    runError = error;
  } finally {
    try {
      cleanupFunctionsSecretOverride(secretOverride);
    } catch (error) {
      cleanupError = error;
    } finally {
      rmSync(runtimeDirectory, { recursive: true, force: true });
    }
  }
  if (runError && cleanupError) {
    throw new AggregateError([runError, cleanupError], "Admin E2E run and secret cleanup failed.");
  }
  if (runError) throw runError;
  if (cleanupError) throw cleanupError;
}

const args = process.argv.slice(2);
const supportedFlags = new Set([INSIDE_FLAG, HEALTH_PROBE_FLAG, INSIDE_HEALTH_PROBE_FLAG]);
if (args.length > 1 || (args.length === 1 && !supportedFlags.has(args[0]))) {
  console.error("Usage: npm run admin:e2e:local [-- --health-probe]");
  process.exitCode = 1;
} else {
  try {
    if (args[0] === INSIDE_FLAG) await insideEmulators();
    else if (args[0] === INSIDE_HEALTH_PROBE_FLAG) await insideHealthProbe();
    else await outsideEmulators({ healthProbe: args[0] === HEALTH_PROBE_FLAG });
  } catch (error) {
    if (error instanceof AdminE2ETerminationError) {
      process.exitCode = error.signal === "SIGINT" ? 130 : 143;
    } else {
      console.error(error instanceof Error ? failureText(error) : String(error));
      process.exitCode = 1;
    }
  }
}
