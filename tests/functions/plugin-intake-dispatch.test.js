// Functions test group: unit
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

// Synthetic App, repository and key.
const HOST = "example-org/boardwalk-host";
const PLUGIN = { id: "intake-demo", repository: "example-org/intake-demo-plugin" };
let dispatch;

beforeAll(async () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  for (const [name, value] of Object.entries({
    PLUGIN_INTAKE_DISPATCH_ENABLED: "true",
    PLUGIN_INTAKE_REPOSITORY: HOST,
    PLUGIN_INTAKE_REPOSITORY_ID: "777",
    CMS_DEPLOYMENT_ENVIRONMENT: "development",
    CMS_PUBLISH_GITHUB_REPOSITORY: HOST,
    CMS_PUBLISH_GITHUB_INSTALLATION_ID: "12",
    CMS_PUBLISH_GITHUB_APP_ID: "34",
    CMS_DEV_PUBLISH_APP_ID: "34",
    CMS_DEV_PUBLISH_APP_PRIVATE_KEY: privateKey.export({ type: "pkcs8", format: "pem" }),
  }))
    vi.stubEnv(name, value);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ token: "synthetic", expires_at: new Date(Date.now() + 3_600_000).toISOString() })),
  );
  dispatch = (await import("../../functions/lib/plugin-intake-dispatch.js")).default;
});
afterAll(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("starts and stops a build with events the intake workflow listens for", async () => {
  const sent = [];
  const github = async (url, { body }) => {
    sent.push([url, JSON.parse(body)]);
    return new Response(null, { status: 204 });
  };
  const start = await dispatch.prepareIntakeDispatch({ plugin: PLUGIN, commit: "a".repeat(40), request: "one", fetchImpl: github });
  expect(await start()).toBe("requested");
  expect(await dispatch.cancelIntakeRun({ plugin: PLUGIN.id, request: "one", fetchImpl: github })).toBe("requested");
  const url = `https://api.github.com/repos/${HOST}/dispatches`;
  expect(sent).toEqual([
    [url, { event_type: "plugin-intake", client_payload: { target: "development", plugin: PLUGIN.id, repository: PLUGIN.repository,
      commit: "a".repeat(40), request: "one" } }],
    // The concurrency group of the workflow needs the target, the plugin and the request.
    [url, { event_type: "plugin-intake-stop", client_payload: { target: "development", plugin: PLUGIN.id, request: "one" } }],
  ]);
  const workflow = readFileSync(new URL("../../.github/workflows/plugin-intake.yml", import.meta.url), "utf8");
  expect(workflow).toContain(`types: [${sent.map(([, body]) => body.event_type).join(", ")}]`);
  // The request keeps a late stop away from a build that started after it.
  // The actor keeps out a stop from any other sender.
  expect(workflow).toMatch(/^ {2}group: plugin-intake-.*format\('\{0\}-\{1\}', github\.event\.client_payload\.request, github\.actor\) \|\| 'by hand' \}\}$/m);
});

it("does not fail a stop when GitHub cannot take the event", async () => {
  const lost = async () => { throw new Error("network"); };
  expect(await dispatch.cancelIntakeRun({ plugin: PLUGIN.id, request: "one", fetchImpl: lost })).toBe("unknown");
});
