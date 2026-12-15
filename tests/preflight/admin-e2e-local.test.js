import {
  mkdirSync,
  mkdtempSync,
  chmodSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ADMIN_E2E_PROJECT_ID,
  adminBuildEmulatorEnv,
  assertEmulatorEnvironment,
  assertFunctionsEmulatorEnvContract,
  assertFunctionsSecretOverride,
  assertIsolatedEmulatorOutput,
  assertProductionEndpointsAbsent,
  assertSafeHostEnvironment,
  cleanupFunctionsSecretOverride,
  createFunctionsSecretOverride,
  productionBuildFindings,
  sanitizedSubprocessEnv,
} from "../../scripts/lib/admin-e2e-guard.mjs";
import {
  ADMIN_E2E_IDENTITIES,
  ADMIN_E2E_POST_FIXTURE,
  assertPostPublicationReceipts,
  assertRevisionRestoreReceipts,
  editorLockReleased,
  resetFixtureProject,
} from "../../scripts/lib/admin-e2e-fixtures.mjs";
import {
  agentBrowserArgs,
  assertEditorTitleValue,
  assertHomeSnapshot,
  assertPostEditorSnapshot,
  assertRefOnlyActions,
  clickNamedCommand,
  editorTitleFillCommand,
  publicationOutcome,
  scopedTreeRef,
  signInEmailCommand,
  signInPasswordCommand,
  signInSnapshotCommands,
  signInSubmitCommand,
  runAgentBrowserBatch,
} from "../../scripts/lib/admin-e2e-browser.mjs";
import {
  createStreamOutputGuard,
  forwardSignalAndWait,
  waitForOwnedPreview,
} from "../../scripts/lib/admin-e2e-process.mjs";

const temporaryDirectories = [];
const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

function temporaryDirectory() {
  const directory = mkdtempSync(join(tmpdir(), "admin-e2e-test-"));
  temporaryDirectories.push(directory);
  return directory;
}

function emulatorEnvFixture(body = "SAFE_VALUE=loopback-only\n") {
  const root = temporaryDirectory();
  const functionsDirectory = join(root, "functions");
  mkdirSync(functionsDirectory);
  writeFileSync(join(functionsDirectory, ".env.example"), "# inert template\n");
  writeFileSync(join(functionsDirectory, ".env.local"), body);
  return {
    body,
    functionsDirectory,
    root,
    sha256: createHash("sha256").update(body).digest("hex"),
  };
}

function emulatorEnvironment(overrides = {}) {
  return {
    GCLOUD_PROJECT: ADMIN_E2E_PROJECT_ID,
    GOOGLE_CLOUD_PROJECT: ADMIN_E2E_PROJECT_ID,
    FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:21099",
    FIRESTORE_EMULATOR_HOST: "127.0.0.1:8180",
    FUNCTIONS_EMULATOR: "true",
    FUNCTIONS_EMULATOR_HOST: "127.0.0.1:21001",
    ...overrides,
  };
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("Admin E2E fail-closed guard", () => {

  it("refuses ADC, production config, and pre-existing emulator routing", () => {
    expect(() =>
      assertSafeHostEnvironment({
        PATH: "/usr/bin",
        GOOGLE_APPLICATION_CREDENTIALS: "/not/read.json",
      }),
    ).toThrow(/credential environment keys/);
    expect(() =>
      assertSafeHostEnvironment({
        PATH: "/usr/bin",
        VITE_FIREBASE_PROJECT_ID: "njpbs-site",
      }),
    ).toThrow(/production-config environment keys/);
    expect(() =>
      assertSafeHostEnvironment({
        PATH: "/usr/bin",
        FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
      }),
    ).toThrow(/pre-existing emulator environment keys/);
    expect(() =>
      assertSafeHostEnvironment({
        PATH: "/usr/bin",
        GOOGLE_CLOUD_PROJECT: "njpbs-site",
      }),
    ).toThrow(/project selection/);
  });

  it("requires the fixed demo project and reads each port from its loopback emulator host", () => {
    expect(assertEmulatorEnvironment(emulatorEnvironment())).toEqual({
      authPort: 21099,
      firestorePort: 8180,
      functionsPort: 21001,
    });
    expect(
      assertEmulatorEnvironment(emulatorEnvironment({ FUNCTIONS_EMULATOR_HOST: undefined })).functionsPort,
    ).toBeNull();
    expect(() =>
      assertEmulatorEnvironment(emulatorEnvironment({ FUNCTIONS_EMULATOR_HOST: undefined }), {
        requireFunctions: true,
      }),
    ).toThrow(/Functions emulator must be exactly/);
    expect(adminBuildEmulatorEnv(assertEmulatorEnvironment(emulatorEnvironment()))).toEqual({
      AUTH_EMULATOR_PORT: "21099",
      FIRESTORE_EMULATOR_PORT: "8180",
      FUNCTIONS_EMULATOR_PORT: "21001",
    });
    expect(() =>
      assertEmulatorEnvironment(
        emulatorEnvironment({ GOOGLE_CLOUD_PROJECT: "njpbs-site" }),
      ),
    ).toThrow(/requires project demo-njpbs/);
    expect(() =>
      assertEmulatorEnvironment(
        emulatorEnvironment({ FIREBASE_AUTH_EMULATOR_HOST: "localhost:21099" }),
      ),
    ).toThrow(/Auth emulator must be exactly/);
    expect(() =>
      assertEmulatorEnvironment(
        emulatorEnvironment({ FIRESTORE_EMULATOR_HOST: "10.0.0.1:8180" }),
      ),
    ).toThrow(/Firestore emulator must be exactly/);
    expect(() =>
      assertEmulatorEnvironment(
        emulatorEnvironment({ FUNCTIONS_EMULATOR_HOST: "10.0.0.1:21001" }),
      ),
    ).toThrow(/Functions emulator must be exactly/);
    expect(() =>
      assertEmulatorEnvironment(
        emulatorEnvironment({ FIRESTORE_EMULATOR_HOST: "127.0.0.1:70000" }),
      ),
    ).toThrow(/Firestore emulator port must be an integer/);
  });

  it("builds a minimal subprocess environment without tokens or production inputs", () => {
    const safe = sanitizedSubprocessEnv(
      {
        PATH: "/usr/bin",
        HOME: "/tmp/example-home",
        FIREBASE_TOKEN: "secret",
        GITHUB_TOKEN: "secret",
        VITE_FUNCTIONS_BASE_URL: "https://cms-api.njpbs.org",
        GOOGLE_APPLICATION_CREDENTIALS: "/not/read.json",
        AUTH_EMULATOR_PORT: "9099",
        FIRESTORE_EMULATOR_PORT: "8080",
        FUNCTIONS_EMULATOR_PORT: "5001",
      },
      { runtimeDirectory: "/tmp/admin-e2e-runtime" },
    );
    expect(safe).toMatchObject({
      PATH: "/usr/bin",
      HOME: "/tmp/example-home",
      ADMIN_E2E_RUNTIME_DIR: "/tmp/admin-e2e-runtime",
      CMS_EDGE_ORIGIN_SECRET: "local-cms-edge-only",
      METADATA_SERVER_DETECTION: "none",
    });
    for (const key of [
      "FIREBASE_TOKEN",
      "GITHUB_TOKEN",
      "VITE_FUNCTIONS_BASE_URL",
      "GOOGLE_APPLICATION_CREDENTIALS",
      // No emulator port pin: the emulator run picks a free port for each (#1533).
      "AUTH_EMULATOR_PORT",
      "FIRESTORE_EMULATOR_PORT",
      "FUNCTIONS_EMULATOR_PORT",
    ]) {
      expect(safe).not.toHaveProperty(key);
    }
  });

  it("allows only approved dispatch repository values while retaining production endpoint refusal", () => {
    const original = readFileSync(join(repoRoot, "scripts/fixtures/functions-emulator.env.example"), "utf8");
    for (const repository of ["CenterCoopMedia/njpbs", "other/repo"]) {
      const body = original.replace("CMS_PUBLISH_GITHUB_REPOSITORY=CenterCoopMedia/njpbs", `CMS_PUBLISH_GITHUB_REPOSITORY=${repository}`);
      const fixture = emulatorEnvFixture(body);
      const check = () => assertFunctionsEmulatorEnvContract(fixture.root, { approvedSha256: fixture.sha256 });
      if (repository === "other/repo") expect(check).toThrow(/unsafe emulator environment content/);
      else expect(check).not.toThrow();
    }
    const fixture = emulatorEnvFixture(original + "UNRELATED_TARGET=https://admin.njpbs.org\n");
    expect(() => assertFunctionsEmulatorEnvContract(fixture.root, { approvedSha256: fixture.sha256 }))
      .toThrow(/unsafe emulator environment content/);
  });

  it("requires the exact tracked emulator dotenv contract", () => {
    const approved = emulatorEnvFixture(readFileSync(join(repoRoot, "scripts/fixtures/functions-emulator.env.example"), "utf8"));
    expect(() => assertFunctionsEmulatorEnvContract(approved.root)).not.toThrow();

    const fixture = emulatorEnvFixture();
    expect(() =>
      assertFunctionsEmulatorEnvContract(fixture.root, {
        approvedSha256: fixture.sha256,
      }),
    ).not.toThrow();
    writeFileSync(
      join(fixture.functionsDirectory, ".env.local"),
      `${fixture.body}ANOTHER_SAFE_VALUE=changed\n`,
    );
    expect(() =>
      assertFunctionsEmulatorEnvContract(fixture.root, {
        approvedSha256: fixture.sha256,
      }),
    ).toThrow(/modified emulator environment content/);
  });

  it("refuses the retired GitHub preview environment with the default approval", () => {
    const body = readFileSync(join(repoRoot, "scripts/fixtures/functions-emulator.env.example"), "utf8");
    const fixture = emulatorEnvFixture(body);
    expect(() => assertFunctionsEmulatorEnvContract(fixture.root)).not.toThrow();

    writeFileSync(
      join(fixture.functionsDirectory, ".env.local"),
      body.replace(
        "CMS_PREVIEW_TRANSPORT=serializer\n",
        "CMS_PREVIEW_WRITEBACK_CONFIGURED=true\nCMS_PREVIEW_TRANSPORT=github\n",
      ),
    );
    expect(() => assertFunctionsEmulatorEnvContract(fixture.root)).toThrow(
      /modified emulator environment content/,
    );
  });

  it("refuses alternate dotenv files and symlinks before Firebase starts", () => {
    const alternate = emulatorEnvFixture();
    writeFileSync(join(alternate.functionsDirectory, ".env.demo-njpbs"), "");
    expect(() =>
      assertFunctionsEmulatorEnvContract(alternate.root, {
        approvedSha256: alternate.sha256,
      }),
    ).toThrow(/unexpected Functions environment files/);

    const linked = emulatorEnvFixture();
    rmSync(join(linked.functionsDirectory, ".env.local"));
    symlinkSync(".env.example", join(linked.functionsDirectory, ".env.local"));
    expect(() =>
      assertFunctionsEmulatorEnvContract(linked.root, {
        approvedSha256: linked.sha256,
      }),
    ).toThrow(/unsafe Functions environment file/);
  });

  it("creates and removes one verified inert Functions secret override", () => {
    const fixture = emulatorEnvFixture();
    const receipt = createFunctionsSecretOverride(fixture.root);
    expect(receipt.removed).toBe(false);
    expect(() => assertFunctionsSecretOverride(receipt)).not.toThrow();
    expect(readFileSync(receipt.path, "utf8")).toContain(
      "CMS_STAFF_EMAIL_API_TOKEN=local-emulator-staff-email-api-token-value\n",
    );
    cleanupFunctionsSecretOverride(receipt);
    expect(receipt.removed).toBe(true);
    const secondReceipt = createFunctionsSecretOverride(fixture.root);
    cleanupFunctionsSecretOverride(secondReceipt);
  });

  it("resolves private video mounts offline through the real Firebase secret resolver", async () => {
    const require = createRequire(import.meta.url);
    const secretManager = require("firebase-tools/lib/gcp/secretManager");
    const network = vi.spyOn(secretManager, "accessSecretVersion")
      .mockRejectedValue(new Error("External secret access is refused in this test"));
    const { FunctionsEmulator } = require("firebase-tools/lib/emulator/functionsEmulator");
    const fixture = emulatorEnvFixture();
    const receipt = createFunctionsSecretOverride(fixture.root);
    // These names are the approved private-delivery secret contract (#3760).
    const keys = ["CMS_PRIVATE_VIDEO_R2_READ_ACCESS_KEY_ID", "CMS_PRIVATE_VIDEO_R2_READ_SECRET_ACCESS_KEY",
      "CMS_PRIVATE_VIDEO_R2_WRITE_ACCESS_KEY_ID", "CMS_PRIVATE_VIDEO_R2_WRITE_SECRET_ACCESS_KEY"];
    try {
      await FunctionsEmulator.prototype.resolveSecretEnvs.call({
        args: { projectDir: fixture.root }, getProjectId: () => ADMIN_E2E_PROJECT_ID,
        logger: { logLabeled() {} },
      }, { functionsDir: fixture.functionsDirectory }, {
        secretEnvironmentVariables: keys.map(key => ({ key, secret: key })),
      });
      expect(network).not.toHaveBeenCalled();
    } finally {
      network.mockRestore();
      cleanupFunctionsSecretOverride(receipt);
    }
  });

  it("refuses a pre-existing Functions secret entry or symlink", () => {
    const existing = emulatorEnvFixture();
    writeFileSync(
      join(existing.functionsDirectory, ".secret.local"),
      "CMS_EDGE_ORIGIN_SECRET=local-cms-edge-only\n",
    );
    expect(() => createFunctionsSecretOverride(existing.root)).toThrow(
      /pre-existing Functions secret file/,
    );

    const linked = emulatorEnvFixture();
    symlinkSync(
      ".env.example",
      join(linked.functionsDirectory, ".secret.local"),
    );
    expect(() => createFunctionsSecretOverride(linked.root)).toThrow(
      /pre-existing Functions secret file/,
    );
  });

  it("refuses unsafe secret replacement, mode, key, content, and production values", () => {
    const mutations = [
      (path) => chmodSync(path, 0o644),
      (path) => writeFileSync(path, "OTHER_KEY=loopback-only\n"),
      (path) =>
        writeFileSync(
          path,
          "CMS_EDGE_ORIGIN_SECRET=https://cms-api.njpbs.org\n",
        ),
      (path) => {
        const replacement = `${path}.replacement`;
        writeFileSync(
          replacement,
          "CMS_EDGE_ORIGIN_SECRET=local-cms-edge-only\n",
          { mode: 0o600 },
        );
        renameSync(replacement, path);
      },
    ];
    for (const mutate of mutations) {
      const fixture = emulatorEnvFixture();
      const receipt = createFunctionsSecretOverride(fixture.root);
      mutate(receipt.path);
      expect(() => assertFunctionsSecretOverride(receipt)).toThrow(
        /unsafe Functions secret override/,
      );
      expect(() => cleanupFunctionsSecretOverride(receipt)).toThrow(
        /unsafe Functions secret override/,
      );
      expect(receipt.removed).toBe(false);
    }
  });

  it("refuses ambiguous, credential-shaped, and production dotenv content", () => {
    for (const body of [
      "SAFE_VALUE=one\nSAFE_VALUE=two\n",
      "export SAFE_VALUE=loopback-only\n",
      "CMS_EDGE_ORIGIN_SECRET=not-a-production-secret\n",
      "CMS_TRANSCRIPTION_CREDENTIAL_KEY_VERSION=1\n",
      "CMS_TRANSCRIPTION_CREDENTIAL_KEY=\n",
      "SAFE_VALUE=github_pat_exampleonly\n",
      "SAFE_VALUE=https://cms-api.njpbs.org\n",
      "SAFE_VALUE=njpbs-site\n",
    ]) {
      const fixture = emulatorEnvFixture(body);
      expect(() =>
        assertFunctionsEmulatorEnvContract(fixture.root, {
          approvedSha256: fixture.sha256,
        }),
      ).toThrow(/ambiguous|unsafe emulator environment content/);
    }
  });

  it("fails closed on secret resolution, auth attempts, and production endpoints", () => {
    expect(() =>
      assertIsolatedEmulatorOutput(
        "Functions health probe: loopback response received.",
      ),
    ).not.toThrow();
    for (const output of [
      "Trying to access secret CMS_EDGE_ORIGIN_SECRET@latest",
      "Unable to access secret environment variables",
      "Google Cloud Secret Manager request",
      "Unable to refresh auth: not yet authenticated",
      "request https://cms-api.njpbs.org/health",
      "request https://admin.njpbs.org/",
    ]) {
      expect(() => assertIsolatedEmulatorOutput(output)).toThrow(
        /external secret resolution or a production endpoint/,
      );
    }
  });

  it("keeps forbidden-output tails independent across stdout and stderr", () => {
    const inspect = createStreamOutputGuard(assertIsolatedEmulatorOutput);
    inspect("stdout", "Trying to access se");
    inspect("stderr", "an unrelated local warning");
    expect(() =>
      inspect("stdout", "cret CMS_EDGE_ORIGIN_SECRET@latest"),
    ).toThrow(/external secret resolution/);
  });

  it("forwards a termination signal and waits for the child exit", async () => {
    const child = new EventEmitter();
    child.exitCode = null;
    child.signalCode = null;
    let exited = false;
    child.kill = vi.fn((signal) => {
      setTimeout(() => {
        exited = true;
        child.signalCode = signal;
        child.emit("exit", null, signal);
      }, 5);
      return true;
    });
    await forwardSignalAndWait(child, "SIGTERM");
    expect(child.kill).toHaveBeenCalledWith("SIGTERM");
    expect(exited).toBe(true);
  });

  it("requires spawned-preview readiness and exact build-specific bytes", async () => {
    const child = new EventEmitter();
    child.pid = 1234;
    child.exitCode = null;
    child.signalCode = null;
    child.stdout = new PassThrough();
    const fetchFn = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => "exact-build-status\n",
    }));
    const ready = waitForOwnedPreview({
      child,
      origin: "http://127.0.0.1:4173",
      expectedStatusBody: "exact-build-status\n",
      fetchFn,
      timeoutMs: 100,
    });
    // Vite's line under CI=true, which the harness sets.
    child.stdout.write("  \x1b[1mLocal\x1b[22m:   \x1b[36mhttp://127.0.0.1:\x1b[1m4173\x1b[22m/\x1b[39m\n");
    await expect(ready).resolves.toBeUndefined();
    expect(fetchFn).toHaveBeenCalledTimes(1);

    const foreign = new EventEmitter();
    foreign.pid = 5678;
    foreign.exitCode = null;
    foreign.signalCode = null;
    foreign.stdout = new PassThrough();
    const notCalled = vi.fn();
    const refused = waitForOwnedPreview({
      child: foreign,
      origin: "http://127.0.0.1:4173",
      expectedStatusBody: "exact-build-status\n",
      fetchFn: notCalled,
      timeoutMs: 100,
    });
    foreign.exitCode = 1;
    foreign.emit("exit", 1, null);
    await expect(refused).rejects.toThrow(/exited before readiness/);
    expect(notCalled).not.toHaveBeenCalled();
  });

  it("terminates and awaits an agent-browser command that exceeds its deadline", async () => {
    const child = new EventEmitter();
    child.exitCode = null;
    child.signalCode = null;
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    let exited = false;
    child.kill = vi.fn((signal) => {
      setTimeout(() => {
        exited = true;
        child.signalCode = signal;
        child.emit("exit", null, signal);
      }, 5);
      return true;
    });
    await expect(
      runAgentBrowserBatch([["snapshot", "-c"]], {
        env: {},
        session: "timeout-test",
        spawnFn: () => child,
        timeoutMs: 1,
        terminateGraceMs: 50,
      }),
    ).rejects.toThrow(/timed out/);
    expect(child.kill).toHaveBeenCalledWith("SIGTERM");
    expect(exited).toBe(true);
  });

  it("fails a built artifact that contains a production service endpoint", () => {
    const directory = temporaryDirectory();
    mkdirSync(join(directory, "assets"));
    writeFileSync(join(directory, "index.html"), "<main>loopback only</main>");
    writeFileSync(
      join(directory, "assets", "app.js"),
      'fetch("https://cms-api.njpbs.org/cmsListContent")',
    );
    expect(productionBuildFindings(directory)).toEqual([
      { file: "assets/app.js", marker: "cms-api.njpbs.org" },
    ]);
    expect(() => assertProductionEndpointsAbsent(directory)).toThrow(
      /assets\/app.js/,
    );
  });

  it("permits only the named inert Admin URLs and refuses every other one", () => {
    const findings = (file, text) => {
      const directory = temporaryDirectory();
      mkdirSync(join(directory, "guide-content/pages"), { recursive: true });
      writeFileSync(join(directory, file), text);
      return productionBuildFindings(directory);
    };
    for (const [file, text] of [
      ["index.html", '<meta property="og:url" content="https://admin.njpbs.org/" /><link rel="preconnect" href="https://api.example.org" />'],
      ["guide-content/pages/overview.md", 'Open <a href="https://admin.njpbs.org/" rel="noopener">Boardwalk</a> at `https://admin.njpbs.org`.'],
      ["guide-content/search.json", '{"text":"accepted from https://admin.njpbs.org and"}'],
      ["app.js", "var help='a blocker is on for admin.njpbs.org',i=[`https://admin.njpbs.org`,`x`]"],
      ["guide.js", "n=new URL(e,`https://admin.njpbs.org/guide/${t}/`)"],
    ]) expect(findings(file, text), text).toEqual([]);
    for (const [file, text] of [
      ["index.html", '<link rel="stylesheet" href="https://admin.njpbs.org/app.css">'],
      ["index.html", '<script src="//admin.njpbs.org/app.js"></script>'],
      ["guide-content/pages/overview.md", '<img src="https://admin.njpbs.org/a.png">'],
      ["app.js", 'import "https://admin.njpbs.org/app.js"'],
      ["app.js", "import(`https://admin.njpbs.org/app.js`)"],
      ["app.js", 'fetch("https://admin.njpbs.org/")'],
      ["app.js", 'const base="https:\\/\\/admin.njpbs.org"'],
      ["app.css", "a{background:url(https://admin.njpbs.org/a.png)}"],
    ]) expect(findings(file, text), text).toEqual([{ file, marker: "admin.njpbs.org" }]);
  });
});

describe("Admin E2E fixture and browser contracts", () => {
  it("uses deterministic reserved identities across the minimal role matrix", () => {
    expect(ADMIN_E2E_IDENTITIES.map((identity) => identity.uid)).toEqual([
      "admin-e2e-super-admin",
      "admin-e2e-section-editor",
      "admin-e2e-pending",
    ]);
    expect(
      ADMIN_E2E_IDENTITIES.every((identity) =>
        identity.email.endsWith(".invalid"),
      ),
    ).toBe(true);
    expect(
      ADMIN_E2E_IDENTITIES.map((identity) => identity.profile?.accessTier ?? null),
    ).toEqual(["owner", "publisher", null]);
    expect(ADMIN_E2E_IDENTITIES[2].profile).toBeNull();
  });

  it("keeps the publish and restore proofs on one deterministic disposable Post", () => {
    expect(ADMIN_E2E_POST_FIXTURE).toEqual({
      collection: "cmsPosts",
      documentId: "admin-e2e-draft",
      route: "/content/post/admin-e2e-draft/edit",
      title: "Loopback newsroom fixture",
      editedTitle: "Loopback newsroom edit",
      draftTitle: "Loopback newsroom revision",
      revisionId: "admin-e2e-revision-v1",
      version: 1,
    });
    // No title may contain another, so a text wait for one can never match
    // a different one.
    const titles = [
      ADMIN_E2E_POST_FIXTURE.title,
      ADMIN_E2E_POST_FIXTURE.editedTitle,
      ADMIN_E2E_POST_FIXTURE.draftTitle,
    ];
    for (const title of titles) {
      for (const other of titles) {
        if (title !== other) expect(title.includes(other)).toBe(false);
      }
    }
  });

  it("resets only the fixed demo project on the supplied loopback hosts", async () => {
    const requests = [];
    const fetchFn = vi.fn(async (url, options) => {
      requests.push({ url, options });
      return { ok: true, status: 200 };
    });
    await resetFixtureProject({
      authHost: "127.0.0.1:9099",
      firestoreHost: "127.0.0.1:8180",
      fetchFn,
    });
    expect(requests).toEqual([
      {
        url: "http://127.0.0.1:8180/emulator/v1/projects/demo-njpbs/databases/(default)/documents",
        options: { method: "DELETE" },
      },
      {
        url: "http://127.0.0.1:9099/emulator/v1/projects/demo-njpbs/accounts",
        options: { method: "DELETE" },
      },
    ]);
  });

  it("builds sign-in actions only from snapshot refs and keeps the secret off argv", () => {
    const secret = "random-in-memory-password";
    const snapshot = {
      refs: {
        e0: { role: "button", name: "Sign in" },
        e1: { role: "textbox", name: "Email" },
        e2: { role: "textbox", name: "Password" },
        e3: { role: "button", name: "Sign in" },
      },
      snapshot:
        '- textbox "Email" [required, ref=e1]\n- textbox "Password" [required, ref=e2]\n- button "Sign in" [ref=e3]',
    };
    const commands = [
      signInEmailCommand(snapshot, "super-admin@admin-e2e.njpbs.invalid"),
      signInPasswordCommand(snapshot, secret),
      signInSubmitCommand(snapshot),
    ];
    expect(() => assertRefOnlyActions(commands)).not.toThrow();
    expect(commands.map((command) => command[1])).toEqual([
      "@e1",
      "@e2",
      "@e3",
    ]);
    expect(agentBrowserArgs("admin-e2e-session").join(" ")).not.toContain(
      secret,
    );
    expect(() => assertRefOnlyActions([["click", "#sign-in"]])).toThrow(
      /snapshot element refs/,
    );
    expect(scopedTreeRef(snapshot, "button", "Sign in")).toBe("@e3");
  });

  it("builds editor actions from named snapshot refs", () => {
    const snapshot = {
      snapshot:
        '- link "Loopback newsroom fixture" [ref=e11]\n' +
        '- button "Save draft" [ref=e12]\n' +
        '- button "Review & publish" [expanded=false, ref=e13]\n' +
        '- button "Publish" [ref=e14]\n' +
        '- button "Publish" [ref=e14]',
    };
    const commands = [
      clickNamedCommand(snapshot, "link", "Loopback newsroom fixture"),
      clickNamedCommand(snapshot, "button", "Save draft"),
      clickNamedCommand(snapshot, "button", "Review & publish"),
      clickNamedCommand(snapshot, "button", "Publish"),
    ];
    expect(commands).toEqual([
      ["click", "@e11"],
      ["click", "@e12"],
      ["click", "@e13"],
      ["click", "@e14"],
    ]);
    expect(() => assertRefOnlyActions(commands)).not.toThrow();
    expect(() =>
      scopedTreeRef(
        {
          snapshot:
            '- button "Publish" [ref=e13]\n' + '- button "Publish" [ref=e14]',
        },
        "button",
        "Publish",
      ),
    ).toThrow(/exactly one required control/);
    expect(() =>
      clickNamedCommand(
        {
          snapshot:
            '- button "Publish" [disabled, ref=e15]\n' +
            '- button "Publish" [disabled, ref=e15]',
        },
        "button",
        "Publish",
      ),
    ).toThrow(/disabled/);
    expect(() =>
      clickNamedCommand(
        { snapshot: '- button "Publish" [aria-disabled=true, ref=e16]' },
        "button",
        "Publish",
      ),
    ).toThrow(/disabled/);
    const revisionSnapshot = {
      snapshot:
        '- button "Revision history" [ref=e30]\n' +
        '- button "Inspect version 2" [expanded=false, ref=e31]\n' +
        '- button "Inspect version 2" [expanded=false, ref=e32]\n' +
        '- button "Inspect version 1" [expanded=true, ref=e33]\n' +
        '- button "Restore version 1" [ref=e34]\n' +
        '- button "Confirm restore of version 1" [ref=e35]',
    };
    expect(
      [
        "Revision history",
        "Inspect version 1",
        "Restore version 1",
        "Confirm restore of version 1",
      ].map((name) => clickNamedCommand(revisionSnapshot, "button", name)[1]),
    ).toEqual(["@e30", "@e33", "@e34", "@e35"]);
    expect(() =>
      clickNamedCommand(
        { snapshot: '- button "Restore version 1" [disabled, ref=e36]' },
        "button",
        "Restore version 1",
      ),
    ).toThrow(/disabled/);
    expect(() =>
      clickNamedCommand(
        { snapshot: '- button "Publishing…" [ref=e17]' },
        "button",
        "Publish",
      ),
    ).toThrow(/exactly one required control/);
  });

  it("fills the Headline by ref and keeps the title off failure messages", () => {
    const snapshot = {
      snapshot:
        '- textbox "Headline" [required, ref=e21]: Loopback newsroom fixture\n' +
        '- textbox "Summary" [ref=e22]',
    };
    const command = editorTitleFillCommand(snapshot, "Loopback newsroom edit");
    expect(command).toEqual(["fill", "@e21", "Loopback newsroom edit"]);
    expect(() => assertRefOnlyActions([command])).not.toThrow();
    let message = "";
    try {
      editorTitleFillCommand(
        { snapshot: '- textbox "Post title" [ref=e23]' },
        "never-log-this-title",
      );
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toMatch(/exactly one required control/);
    expect(message).not.toContain("never-log-this-title");
  });

  it("keeps navigation waits separate from ref-only DOM actions", () => {
    expect(signInSnapshotCommands("http://127.0.0.1:4173")).toEqual([
      ["open", "http://127.0.0.1:4173"],
      ["wait", "--text", "Sign in to Boardwalk"],
      ["snapshot", "-i", "-s", ".auth-form"],
    ]);
    expect(() =>
      assertRefOnlyActions([["wait", "--text", "Sign in to Boardwalk"]]),
    ).toThrow(/permits only fill and click/);
  });

  it("can re-resolve each controlled-input action from a new scoped snapshot", () => {
    const initial = {
      refs: {
        e7: { role: "textbox", name: "Email" },
        e8: { role: "textbox", name: "Password" },
        e9: { role: "button", name: "Sign in" },
      },
      snapshot:
        '- textbox "Email" [required, ref=e7]\n- textbox "Password" [required, ref=e8]\n- button "Sign in" [ref=e9]',
    };
    const afterEmail = {
      refs: {
        e20: { role: "textbox", name: "Email" },
        e21: { role: "textbox", name: "Password" },
        e22: { role: "button", name: "Sign in" },
      },
      snapshot:
        '- textbox "Email" [disabled, required, ref=e20]: super-admin@admin-e2e.njpbs.invalid\n- textbox "Password" [required, ref=e21]\n- button "Sign in" [ref=e22]',
    };
    const afterPassword = {
      snapshot:
        '- textbox "Email" [required, ref=e30]: super-admin@admin-e2e.njpbs.invalid\n- textbox "Password" [required, ref=e31]: random-in-memory-password\n- button "Sign in" [ref=e32]',
    };
    expect(signInEmailCommand(initial, "address.invalid")[1]).toBe("@e7");
    expect(signInPasswordCommand(afterEmail, "secret")[1]).toBe("@e21");
    expect(signInSubmitCommand(afterPassword)[1]).toBe("@e32");
  });

  it("ignores a session-wide duplicate that is absent from the scoped tree", () => {
    const snapshot = {
      refs: {
        e1: { role: "button", name: "Sign in" },
        e2: { role: "button", name: "Sign in" },
        e3: { role: "textbox", name: "Email" },
        e4: { role: "textbox", name: "Password" },
      },
      snapshot:
        '- textbox "Email" [ref=e3]\n- textbox "Password" [ref=e4]\n- button "Sign in" [ref=e2]',
    };
    expect(scopedTreeRef(snapshot, "button", "Sign in")).toBe("@e2");
  });

  it("accepts the native serializer's supported ref attribute orders", () => {
    expect(
      scopedTreeRef(
        { snapshot: '- textbox "Email" [required, ref=e31]' },
        "textbox",
        "Email",
      ),
    ).toBe("@e31");
    expect(
      scopedTreeRef(
        { snapshot: '- textbox "Email" [ref=e32, required]' },
        "textbox",
        "Email",
      ),
    ).toBe("@e32");
    expect(
      scopedTreeRef(
        { snapshot: '- textbox "Email" [disabled, required, ref=e33]' },
        "textbox",
        "Email",
      ),
    ).toBe("@e33");
  });

  it("accepts filled email and password value suffixes without returning them", () => {
    const secret = "never-return-this-secret";
    expect(
      scopedTreeRef(
        {
          snapshot:
            '- textbox "Email" [required, ref=e41]: super-admin@admin-e2e.njpbs.invalid',
        },
        "textbox",
        "Email",
      ),
    ).toBe("@e41");
    expect(
      scopedTreeRef(
        { snapshot: `- textbox "Password" [required, ref=e42]: ${secret}` },
        "textbox",
        "Password",
      ),
    ).toBe("@e42");
  });

  it("rejects missing, malformed, duplicated, or ambiguous scoped-tree refs", () => {
    for (const tree of [
      '- textbox "Email" [required]',
      '- textbox "Email" [required, ref=x1]',
      '- textbox "Email" [required, ref=e1x]',
      '- textbox "Email" [ref=e1, required, ref=e2]',
    ]) {
      expect(() =>
        scopedTreeRef({ snapshot: tree }, "textbox", "Email"),
      ).toThrow(/invalid scoped-tree ref/);
    }
    expect(() =>
      scopedTreeRef(
        {
          snapshot:
            '- textbox "Email" [required, ref=e1]\n- textbox "Email" [required, ref=e2]',
        },
        "textbox",
        "Email",
      ),
    ).toThrow(/exactly one required control/);
  });

  it("keeps every parser and ref-action failure free of tree values", () => {
    const secret = "never-log-this-parser-secret";
    const failures = [
      () => scopedTreeRef(null, "textbox", "Email"),
      () => scopedTreeRef({ value: secret }, "textbox", "Email"),
      () =>
        scopedTreeRef(
          { snapshot: `- textbox "Other" [ref=e1]: ${secret}` },
          "textbox",
          "Email",
        ),
      () =>
        scopedTreeRef(
          { snapshot: `- textbox "Email" [required, ref=bad]: ${secret}` },
          "textbox",
          "Email",
        ),
      () =>
        scopedTreeRef(
          {
            snapshot:
              `- textbox "Email" [ref=e1]: ${secret}\n` +
              `- textbox "Email" [ref=e2]: ${secret}`,
          },
          "textbox",
          "Email",
        ),
      () => assertRefOnlyActions([["press", "@e1", secret]]),
      () => assertRefOnlyActions([["fill", "#email", secret]]),
    ];
    for (const fail of failures) {
      let message = "";
      try {
        fail();
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message).not.toBe("");
      expect(message).not.toContain(secret);
    }
  });

  // The preview origin this run chose; another run's preview is refused.
  const previewOrigin = "http://127.0.0.1:21173";

  it("requires the representative content record in the Home snapshot", () => {
    expect(() =>
      assertHomeSnapshot(
        {
          origin: previewOrigin,
          snapshot:
            'heading "Newsroom home"\nregion "Newsroom banner"\ntext "Loopback newsroom fixture"',
        },
        { origin: previewOrigin },
      ),
    ).not.toThrow();
    expect(() =>
      assertHomeSnapshot(
        {
          origin: previewOrigin,
          snapshot: 'link "Loopback newsroom edit"',
        },
        { origin: previewOrigin, expectedTitle: ADMIN_E2E_POST_FIXTURE.editedTitle },
      ),
    ).not.toThrow();
    expect(() =>
      assertHomeSnapshot(
        {
          origin: previewOrigin,
          snapshot: 'heading "Newsroom home"',
        },
        { origin: previewOrigin },
      ),
    ).toThrow(/fixture record/);
    for (const origin of ["https://admin.njpbs.org", "http://127.0.0.1:4173"]) {
      expect(() =>
        assertHomeSnapshot(
          {
            origin,
            snapshot: 'region "Newsroom banner"\ntext "Loopback newsroom fixture"',
          },
          { origin: previewOrigin },
        ),
      ).toThrow(/loopback Home origin/);
    }
  });

  it("requires the exact Post editor route, Headline field, and title value", () => {
    const editorSnapshot = {
      origin: `${previewOrigin}/content/post/admin-e2e-draft/edit`,
      snapshot: '- textbox "Headline" [ref=e1]: Loopback newsroom fixture',
    };
    const expected = { origin: previewOrigin, route: ADMIN_E2E_POST_FIXTURE.route };
    expect(() => assertPostEditorSnapshot(editorSnapshot, expected)).not.toThrow();
    for (const origin of [
      "https://admin.njpbs.org/",
      `${previewOrigin}/`,
      "http://127.0.0.1:4173/content/post/admin-e2e-draft/edit",
    ]) {
      expect(() => assertPostEditorSnapshot({ ...editorSnapshot, origin }, expected)).toThrow(
        /loopback Post editor route/,
      );
    }
    expect(() =>
      assertPostEditorSnapshot(
        { ...editorSnapshot, snapshot: '- textbox "Post title" [ref=e1]' },
        expected,
      ),
    ).toThrow(/editor snapshot is incomplete/);
    expect(() =>
      assertEditorTitleValue(
        { value: ADMIN_E2E_POST_FIXTURE.editedTitle },
        ADMIN_E2E_POST_FIXTURE.editedTitle,
      ),
    ).not.toThrow();
    for (const value of [
      { value: ADMIN_E2E_POST_FIXTURE.title },
      null,
      [ADMIN_E2E_POST_FIXTURE.editedTitle],
      ADMIN_E2E_POST_FIXTURE.editedTitle,
    ]) {
      expect(() =>
        assertEditorTitleValue(value, ADMIN_E2E_POST_FIXTURE.editedTitle),
      ).toThrow(/unexpected title/);
    }
  });

  it("reads the publication outcome from the editor snapshot", () => {
    expect(publicationOutcome({ snapshot: 'heading "Publication started"' })).toBe(
      "started",
    );
    expect(
      publicationOutcome({
        snapshot:
          'status: Publication requested. The saved version is queued for a public build.',
      }),
    ).toBe("started");
    expect(
      publicationOutcome({
        snapshot: "status: The saved version is published. Post is confirmed.",
      }),
    ).toBe("started");
    expect(
      publicationOutcome({
        snapshot:
          '- status "The saved copy is queued"\n' +
          '  - StaticText "Waiting for the publish service to pick up the job"',
      }),
    ).toBe("started");
    expect(
      publicationOutcome({ snapshot: 'StaticText "Reserved a slot in the publish queue"' }),
    ).toBeNull();
    expect(
      publicationOutcome({
        snapshot: "alert: Publication did not start. Try again.",
      }),
    ).toBe("failed");
    expect(publicationOutcome({ snapshot: 'button "Publishing…"' })).toBeNull();
    expect(() => publicationOutcome(null)).toThrow(/invalid editor snapshot/);
  });

  it("accepts only a published edited Post with a pending build-free queue row and audit", () => {
    const fixture = ADMIN_E2E_POST_FIXTURE;
    const receipts = () => ({
      post: {
        title: fixture.editedTitle,
        status: "published",
        publiclyVisible: true,
        published: { metadata: { title: fixture.editedTitle }, sourceVersion: 3 },
        publishBuildPending: true,
        publishBuildQueueId: "queue-1",
        version: 3,
      },
      queue: {
        status: "pending",
        transport: "post-no-build-v1",
        changes: [{ collection: "cmsPosts", id: "admin-e2e-draft", sourceVersion: 3 }],
      },
      auditRows: [
        { action: "cms.save", target: "cmsPosts/admin-e2e-draft" },
        { action: "cms.publish", target: "queue-1" },
        { action: "cms.publish-snapshot", target: "cmsPosts/admin-e2e-draft" },
      ],
    });
    expect(assertPostPublicationReceipts(receipts())).toEqual({
      contentVersion: 3,
      transport: "post-no-build-v1",
      publishSnapshotAuditRecords: 1,
    });
    const mutations = [
      [(value) => { value.post = null; }, /edited Post/],
      [(value) => { value.post.title = fixture.title; }, /edited Post/],
      [(value) => { value.post.status = "draft"; }, /edited Post/],
      [(value) => { value.post.published.metadata.title = fixture.title; }, /edited Post/],
      [(value) => { value.post.published = { title: fixture.editedTitle }; }, /edited Post/],
      [(value) => { delete value.post.publishBuildQueueId; }, /queue receipt/],
      [(value) => { value.queue = null; }, /invalid queue row/],
      [(value) => { value.queue.status = "completed"; }, /invalid queue row/],
      [(value) => { value.queue.transport = "serializer"; }, /invalid queue row/],
      [(value) => { value.queue.changes = [{ collection: "cmsPosts", id: "other" }]; }, /invalid queue row/],
      [(value) => { value.auditRows = value.auditRows.slice(0, 2); }, /publish audit row/],
      [(value) => { value.auditRows[2].target = "cmsPosts/other"; }, /publish audit row/],
    ];
    for (const [mutate, message] of mutations) {
      const value = receipts();
      mutate(value);
      expect(() => assertPostPublicationReceipts(value)).toThrow(message);
    }
  });

  it("accepts only a restored working title with restore history, audit, and an untouched public snapshot", () => {
    const fixture = ADMIN_E2E_POST_FIXTURE;
    const receipts = () => ({
      post: {
        title: fixture.title,
        status: "draft",
        version: 5,
        published: { metadata: { title: fixture.editedTitle }, sourceVersion: 3 },
      },
      historyRows: [
        { collection: "cmsPosts", documentId: "admin-e2e-draft", action: "create" },
        {
          collection: "cmsPosts",
          documentId: "admin-e2e-draft",
          action: "restore",
          sourceRevisionId: "admin-e2e-revision-v1",
        },
      ],
      auditRows: [
        { action: "cms.publish-snapshot", target: "cmsPosts/admin-e2e-draft" },
        { action: "cms.restore-revision", target: "cmsPosts/admin-e2e-draft" },
      ],
      publishedVersion: 3,
    });
    expect(assertRevisionRestoreReceipts(receipts())).toEqual({
      contentVersion: 5,
      sourceRevisionId: "admin-e2e-revision-v1",
      restoreHistoryRecords: 1,
      restoreAuditRecords: 1,
    });
    const mutations = [
      [(value) => { value.post = null; }, /restored Post/],
      [(value) => { value.post.title = fixture.draftTitle; }, /restored Post/],
      [(value) => { value.post.version = 3; }, /restored Post/],
      [(value) => { value.post.version = "5"; }, /restored Post/],
      [(value) => { value.publishedVersion = undefined; }, /restored Post/],
      [(value) => { value.post.published.metadata.title = fixture.title; }, /published snapshot/],
      [(value) => { value.historyRows = value.historyRows.slice(0, 1); }, /restore history row/],
      [(value) => { value.historyRows[1].sourceRevisionId = "other-revision"; }, /restore history row/],
      [(value) => { value.historyRows[1].documentId = "other"; }, /restore history row/],
      [(value) => { value.auditRows = value.auditRows.slice(0, 1); }, /restore audit row/],
      [(value) => { value.auditRows[1].target = "cmsPosts/other"; }, /restore audit row/],
    ];
    for (const [mutate, message] of mutations) {
      const value = receipts();
      mutate(value);
      expect(() => assertRevisionRestoreReceipts(value)).toThrow(message);
    }
  });

  it("treats only a lock with a release time as released", () => {
    expect(editorLockReleased({ ownerId: "a", releasedAt: { seconds: 1 } })).toBe(true);
    for (const lock of [null, undefined, "released", {}, { releasedAt: null }]) {
      expect(editorLockReleased(lock)).toBe(false);
    }
  });
});
