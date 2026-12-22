// The check that plugin repositories run from this repository. Each case is a plugin a real author can write.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkPluginScreens } from "../../scripts/check-plugin-screen.mjs";

const { chromium } = createRequire(import.meta.url)("playwright-core");
const NONCE = `const nonce = document.querySelector('meta[name="boardwalk-nonce"]').content;
const ready = { type: "boardwalk:ready", hostApi: "2026-12", nonce };`;
const CONNECTS = `${NONCE}
const { port1, port2 } = new MessageChannel();
parent.postMessage(ready, "*", [port2]);`;

async function check(script) {
  const folder = mkdtempSync(join(tmpdir(), "plugin-screen-"));
  try {
    mkdirSync(join(folder, "screens"));
    writeFileSync(join(folder, "boardwalk-plugin.json"), JSON.stringify({ id: "sample", version: "1.0.0",
      screens: script === null ? [] : [{ id: "editor", title: "Editor", entry: "screens/editor.html", icon: "file" }] }));
    writeFileSync(join(folder, "screens/editor.html"), '<!doctype html><title>Editor</title><script type="module" src="editor.js"></script>');
    writeFileSync(join(folder, "screens/editor.js"), script ?? "");
    return (await checkPluginScreens(folder, chromium)).problems;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

test("a screen that sends its own port passes, and so does a plugin with no screens", async () => {
  assert.deepEqual(await check(`${CONNECTS}
port1.onmessage = ({ data }) => { if (!data.ok || data.result.pluginId !== "sample") throw new Error("Bad reply"); };
port1.postMessage({ id: "1", method: "context.get" });`), []);
  assert.deepEqual(await check(null), []);
});

test("a screen that waits for Boardwalk to send the port fails with the repair", async () => {
  const [problem] = await check(`${NONCE}
addEventListener("message", (event) => event.ports[0].start());
parent.postMessage(ready, "*");`);
  assert.match(problem, /^editor: The screen did not connect to Boardwalk/);
  assert.match(problem, /It came with 0 message ports\. Make a MessageChannel in the screen/);
});

test("a screen that reloads or throws after it connects fails", async () => {
  assert.match((await check(`${CONNECTS} addEventListener("load", () => setTimeout(() => location.reload(), 100));`))[0], /Boardwalk closed it/);
  assert.match((await check(`${CONNECTS} missing();`))[0], /script error[^]*missing is not defined/);
});
