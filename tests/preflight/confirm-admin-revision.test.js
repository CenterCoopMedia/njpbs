import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { afterEach, describe, expect, it } from "vitest";

const sha = "a".repeat(40), id = `${"1".repeat(32)}.access`, secret = "f".repeat(64);
const credential = JSON.stringify({ adminAccess: { "CF-Access-Client-Id": id, "CF-Access-Client-Secret": secret } });
const status = (environment, revision = sha) => ({ schemaVersion: 2, status: "current", environment, build: { revision } });
let server;
afterEach(() => new Promise(done => server.close(done)));

async function confirm(answer, env) {
  const requests = [];
  server = createServer((request, response) => {
    requests.push(request);
    const { code = 200, headers = {}, body } = answer(request);
    response.writeHead(code, headers).end(JSON.stringify(body));
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  const child = spawn(process.execPath, ["scripts/confirm-admin-revision.mjs"], {
    env: { PATH: process.env.PATH, DEPLOY_SHA: sha, CMS_TARGET_ADMIN_ORIGIN: `http://127.0.0.1:${server.address().port}`, ...env } });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { output += chunk; });
  const code = await new Promise(done => child.on("close", done));
  return { code, output, requests };
}

describe("live Admin revision", () => {
  it("reads the development Admin itself with the Access token of the smoke", async () => {
    const { code, output, requests } = await confirm(({ headers }) =>
      headers["cf-access-client-id"] === id && headers["cf-access-client-secret"] === secret ? { body: status("Development") } : { code: 403 },
    { CMS_TARGET: "development", CMS_PREVIEW_SMOKE_CREDENTIAL: credential });
    expect(output).toBe(`live Admin revision ${sha}\n`);
    expect(code).toBe(0);
    expect(requests.map(({ url }) => url)).toEqual(["/admin-status.json"]);
  });

  it("sends no token to the production Admin", async () => {
    const { code, requests } = await confirm(() => ({ body: status("Production") }), { CMS_TARGET: "production", CMS_PREVIEW_SMOKE_CREDENTIAL: credential });
    expect(code).toBe(0);
    expect(requests[0].headers).not.toHaveProperty("cf-access-client-id");
  });

  it.each([["no credential", undefined], ["a credential that is not JSON", `{"${secret}`]])("fails before any read with %s, and names the token", async (_, value) => {
    const { code, output, requests } = await confirm(() => ({ body: status("Development") }), { CMS_TARGET: "development", CMS_PREVIEW_SMOKE_CREDENTIAL: value });
    expect(code).toBe(1);
    expect(output).toContain("Cannot read the adminAccess token of CMS_PREVIEW_SMOKE_CREDENTIAL");
    expect(output).not.toContain(secret);
    expect(requests).toEqual([]);
  });

  it("fails at once when Access refuses the token, and names it", async () => {
    const { code, output, requests } = await confirm(() => ({ code: 302, headers: { location: "/sign-in" } }), { CMS_TARGET: "development", CMS_PREVIEW_SMOKE_CREDENTIAL: credential });
    expect(code).toBe(1);
    expect(output).toContain("The dev Admin refused the adminAccess token of CMS_PREVIEW_SMOKE_CREDENTIAL: HTTP 302");
    expect(requests).toHaveLength(1);
  });
});
