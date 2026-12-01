// The CMS debug browser's MCP output, inline and in files, keeps header names
// and masks credential values. A local server sends synthetic values only.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import http from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { redactingTransport, redactText, redactWrittenText } from "../../scripts/cms-debug-browser-redact.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const { createConnection } = require("@playwright/mcp");
const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } = require("@modelcontextprotocol/sdk/inMemory.js");

const fake = {
  bearer: "fake-bearer-1356",
  cookie: "fake-cookie-1356",
  setCookie: "fake-set-cookie-1356",
  appCheck: "fake-appcheck-1356",
  query: "fake-query-1356",
};

test("network reads keep header names and mask credential values", async () => {
  const server = http.createServer((request, response) => {
    if (request.url === "/") {
      response.writeHead(200, { "Content-Type": "text/html" });
      response.end(`<h1>Network contract</h1><script>
        fetch("/api/read?token=${fake.query}&view=1", { method: "POST",
          headers: { Authorization: "Bearer ${fake.bearer}", "X-Firebase-AppCheck": "${fake.appCheck}",
            "Content-Type": "application/json" }, body: "{}" });
      </script>`);
      return;
    }
    response.writeHead(200, { "Content-Type": "application/json", "Set-Cookie": `sid=${fake.setCookie}; HttpOnly` });
    response.end("{}");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  const outputDir = await mkdtemp(join(tmpdir(), "cms-browser-network-"));
  const restore = redactWrittenText();
  let browser;
  let connection;
  let client;
  try {
    browser = await chromium.launch({
      headless: true,
      chromiumSandbox: true,
      ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
        ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE }
        : { channel: "chrome" }),
    });
    const context = await browser.newContext();
    await context.addCookies([{ name: "session", value: fake.cookie, url: base }]);
    const page = await context.newPage();
    const read = page.waitForResponse((response) => response.url().includes("/api/read"));
    await page.goto(base);
    await read;
    // The same server options and transport wrapper as scripts/cms-debug-browser.mjs.
    connection = await createConnection(
      { capabilities: ["core", "devtools"], outputDir, saveSession: false, webmcp: false },
      async () => context,
    );
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await connection.connect(redactingTransport(serverTransport));
    client = new Client({ name: "cms-browser-network", version: "1" });
    await client.connect(clientTransport);
    const call = (name, args = {}) => client.callTool({ name, arguments: args });

    const list = await call("browser_network_requests");
    const index = Number(/(\d+)\. \[POST\] \S*\/api\/read/.exec(JSON.stringify(list))?.[1]);
    assert.ok(index, "request list names the API read");
    const results = [list];
    for (const part of [undefined, "request-headers", "response-headers"]) {
      results.push(await call("browser_network_request", { index, part }));
    }
    results.push(await call("browser_network_request", { index, filename: join(outputDir, "read.log") }));
    const inline = JSON.stringify(results);
    const files = [];
    for (const entry of await readdir(outputDir, { recursive: true, withFileTypes: true })) {
      if (entry.isFile()) files.push(await readFile(join(entry.parentPath, entry.name), "utf8"));
    }
    const written = files.join("\n");
    assert.match(written, /authorization: \[redacted\]/, "saved network read missing");

    for (const [name, value] of Object.entries(fake)) {
      assert.ok(!inline.includes(value), `${name} value printed`);
      assert.ok(!written.includes(value), `${name} value written to a file`);
    }
    for (const kept of ["authorization: [redacted]", "x-firebase-appcheck: [redacted]",
      "content-type: application/json", "/api/read?token=[redacted]&view=1"]) {
      assert.ok(inline.includes(kept), `${kept} missing`);
    }
    // This Playwright omits Cookie and Set-Cookie from its header lists; a
    // version that prints them meets the same header rule.
    assert.equal(redactText(`    cookie: session=${fake.cookie}\n    set-cookie: sid=${fake.setCookie}; HttpOnly`),
      "    cookie: [redacted]\n    set-cookie: [redacted]");
  } finally {
    restore();
    await client?.close();
    await connection?.close();
    await browser?.close();
    server.close();
    await rm(outputDir, { recursive: true });
  }
});
