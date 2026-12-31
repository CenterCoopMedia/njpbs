import { spawnSync } from "node:child_process";
import { request as httpRequest } from "node:http";
import { fileURLToPath } from "node:url";
import { inspect } from "node:util";
import { describe, expect, it, vi } from "vitest";
import { ABSENT_EXIT, CALLER_REFUSED, failureKind, failureText, faultCause, faultKind, faultLine, kindCause, httpFault, main, permanentFailure, providerCall, providerCallSync, providerGcloud, providerJson, providerWrite, readBackWrite } from "../../scripts/lib/provider-call.mjs";

const options = () => ({ wait: vi.fn().mockResolvedValue(), log: vi.fn() });
const http = (status, headers = {}) => httpFault(new Response(null, { status, headers }));
const command = stderr => Object.assign(new Error("Command failed"), { status: 1, stderr });
// Recorded from dev run 45429859229 (Nov. 24, 2026).
const secretManager503 = "Error: Request to https://secretmanager.googleapis.com/v1/projects/example-project/secrets/EXAMPLE_SECRET had HTTP Error: 503, Authentication backend unavailable.";

describe("provider call rule", () => {
  it.each([
    ["HTTP 500", http(500)], ["HTTP 503", http(503)], ["HTTP 530", http(530)], ["HTTP 408", http(408)],
    // One live smoke request of an earlier release answered 429.
    ["the smoke 429", http(429)],
    ["a rate limit sent as 403", http(403, { "retry-after": "1" })],
    ["a reset", Object.assign(new Error("reset"), { code: "ECONNRESET" })],
    ["a fetch failure", new TypeError("fetch failed", { cause: Object.assign(new Error(), { code: "ENOTFOUND" }) })],
    ["an abort", new DOMException("timed out", "TimeoutError")],
    ["an unreadable body", new SyntaxError("Unexpected end of JSON input")],
    ["the recorded Secret Manager 503", command(secretManager503)],
    ["a rate quota", command("Error: Quota exceeded for quota metric 'Requests' and limit 'Requests per minute'")],
    ["the Cloud Run regional CPU allocation", command("Quota exceeded for total allowable CPU per project per region.")],
    ["an unknown quota", command("Error: Quota exceeded for a quota this test has never seen.")],
    ["an unknown command failure", command("something new")],
  ])("repeats %s and answers the next success", async (_name, fault) => {
    const call = vi.fn().mockRejectedValueOnce(fault).mockResolvedValue("answer");
    const o = options();
    expect(await providerCall("label", call, o)).toBe("answer");
    expect(o.wait.mock.calls).toEqual([[2000]]);
    expect(o.log).not.toHaveBeenCalled();
  });

  it.each([
    ["request", http(400)], ["request", http(401)], ["request", http(403)], ["request", http(404)], ["request", http(200)], ["request", http(302)],
    ["request", Object.assign(new Error(), { $metadata: { httpStatusCode: 403 } })],
    ["permission", command("Error: Request had HTTP Error: 403, Permission 'secretmanager.secrets.get' denied on resource")],
    ["build", command("Build failed with status: FAILURE")],
    ["quota", command("Quota exceeded: daily limit")],
    ["quota", command("Error: HTTP Error: 429, Quota exceeded for quota metric 'Functions' and limit 'Functions per project'")],
    ["request", command("gh: Not Found (HTTP 404)")],
  ])("ends at once on a permanent %s fault and names it", async (kind, fault) => {
    const call = vi.fn().mockRejectedValue(fault);
    const o = options();
    await expect(providerCall("label", call, o)).rejects.toBe(fault);
    expect(call).toHaveBeenCalledTimes(1);
    expect(o.log.mock.calls[0][0]).toContain(`Provider call failed: label, class ${kind}, 1 of 5 attempts, last provider line: `);
  });

  it("ends on the fifth provider answer, waits 2, 4, 8 and 16 s, and prints the last line", async () => {
    const call = vi.fn().mockRejectedValue(command(`first line\n${secretManager503}`));
    const o = options();
    await expect(providerCall("label", call, o)).rejects.toThrow("Command failed");
    expect(o.wait.mock.calls).toEqual([[2000], [4000], [8000], [16000]]);
    expect(o.log.mock.calls).toEqual([[`Provider call failed: label, class transient, 5 of 5 attempts, last provider line: ${secretManager503}`]]);
  });

  it.each([["20", 20_000], ["900", 60_000], ["1", 2_000], ["Tue, 24 Nov 2026", 2_000]])("waits for Retry-After %s", async (value, ms) => {
    const call = vi.fn().mockRejectedValueOnce(http(429, { "retry-after": value })).mockResolvedValue(1);
    const o = options();
    await providerCall("label", call, o);
    expect(o.wait.mock.calls).toEqual([[ms]]);
  });

  it("reads a write back before each repeat and after the last attempt", async () => {
    const landedSecond = { ...options(), readBack: vi.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce("landed") };
    const write = vi.fn().mockRejectedValue(http(502));
    expect(await providerCall("write", write, landedSecond)).toBe("landed");
    expect(write).toHaveBeenCalledTimes(2);

    const last = { ...options(), readBack: vi.fn().mockResolvedValue(undefined) };
    await expect(providerCall("write", write, last)).rejects.toThrow("HTTP 502");
    expect(last.readBack).toHaveBeenCalledTimes(5);
  });

  it("completes a write only when its result reads back", async () => {
    const o = options();
    const write = vi.fn().mockResolvedValue({ id: "p" });
    const read = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined).mockResolvedValue("shown");
    expect(await providerWrite("grant", write, read, o)).toBe("shown");
    expect(write).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(3);
    expect(o.wait.mock.calls).toEqual([[5_000], [5_000]]);
  });

  it("reads an accepted write until the provider shows it, naming the wait once", async () => {
    const o = options();
    const read = vi.fn();
    for (let miss = 0; miss < 40; miss++) read.mockResolvedValueOnce(undefined);
    read.mockResolvedValue("shown");
    expect(await providerWrite("run.invoker on svc", vi.fn().mockResolvedValue({}), read, o)).toBe("shown");
    expect(read).toHaveBeenCalledTimes(41);
    expect(o.log.mock.calls).toEqual([["run.invoker on svc: the write was sent and the provider does not show it yet; reading again every 5 s"]]);
  });

  it("does not send a write again when its lost answer reads back", async () => {
    const write = vi.fn().mockRejectedValue(http(502));
    expect(await providerWrite("policy", write, vi.fn().mockResolvedValue("shown"), options())).toBe("shown");
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("recovers a lost answer through its landed read and still waits for the full result", async () => {
    const write = vi.fn().mockRejectedValueOnce(http(502)).mockResolvedValue({});
    const landed = vi.fn().mockResolvedValue({ id: "p" });
    const read = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValue("complete");
    expect(await providerWrite("policy", write, read, { ...options(), landed })).toBe("complete");
    expect(write).toHaveBeenCalledTimes(1);
    expect(landed).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("retries a transient read fault and stops on a permanent one", async () => {
    const read = vi.fn().mockRejectedValueOnce(http(503)).mockResolvedValue("shown");
    expect(await readBackWrite("rules", read, options())).toBe("shown");
    await expect(readBackWrite("rules", vi.fn().mockRejectedValue(http(403)), options())).rejects.toThrow("HTTP 403");
  });

  it("keeps response bodies, headers and command output out of the final line", async () => {
    const o = options();
    const fault = Object.assign(new Error("private message"), { response: { status: 503, data: "private body", headers: { authorization: "private" } } });
    await expect(providerCall("label", () => { throw fault; }, o)).rejects.toBe(fault);
    const child = Object.assign(new Error("private arguments"), { status: 1, stdout: "private secret value", stderr: "" });
    await expect(providerCall("label", () => { throw child; }, o)).rejects.toBe(child);
    expect(o.log.mock.calls.flat().join("\n")).not.toContain("private");
  });

  it("ends at once on a caller's own refusal and prints its message", async () => {
    const fault = Object.assign(new Error("method HEAD not allowed by the caller's request callback"), { code: CALLER_REFUSED });
    const o = options(), call = vi.fn().mockRejectedValue(fault);
    await expect(providerCall("label", call, o)).rejects.toBe(fault);
    expect(call).toHaveBeenCalledTimes(1);
    expect(o.wait).not.toHaveBeenCalled();
    expect(o.log.mock.calls).toEqual([[`Provider call failed: label, class caller, 1 of 5 attempts, last provider line: CALLER_REFUSED: ${fault.message}`]]);
  });

  // The last three are thrown by google-auth-library 9.15.1 and gcp-metadata 6.1.1 after a provider answered.
  it.each([
    ["an unmarked error", new Error("something new")],
    ["a refused token refresh", new Error("Could not refresh access token.")],
    ["an unreadable subject token", new Error("Unable to parse the subject_token from the credential_source URL")],
    ["a metadata answer without its header", new Error("Invalid response from metadata service: incorrect Metadata-Flavor header.")],
  ])("repeats %s and keeps its message in the final line", async (_name, fault) => {
    const o = options(), call = vi.fn().mockRejectedValue(fault);
    await expect(providerCall("label", call, o)).rejects.toBe(fault);
    expect(call).toHaveBeenCalledTimes(5);
    expect(o.log.mock.calls[0][0]).toContain("class transient, 5 of 5 attempts");
    expect(o.log.mock.calls[0][0]).toContain(fault.message);
  });

  it("repeats a TypeError and keeps its message without what it quotes", async () => {
    const o = options(), call = vi.fn().mockRejectedValue(new TypeError("Cannot read properties of null (reading 'expires_in')"));
    await expect(providerCall("label", call, o)).rejects.toThrow("expires_in");
    expect(call).toHaveBeenCalledTimes(5);
    expect(o.log.mock.calls[0][0]).toContain("last provider line: TypeError: Cannot read properties of null (reading [withheld])");
  });

  // Each one throws an error the platform wrote, most of them with the value in it.
  it.each([
    ["a header value", value => new Headers({ "CF-Access-Client-Secret": `${value}\nz` })],
    ["a header name", value => new Headers({ [`${value} x`]: "x" })],
    ["a fetch header", value => fetch("http://127.0.0.1:1", { headers: { "CF-Access-Client-Secret": `${value}\nz` } })],
    ["a URL with credentials", value => fetch(`https://user:${value}@example.org/`)],
    ["a URL that does not parse", value => fetch(value)],
    ["a URL host that does not parse", value => new Request(`https://${value} x/`)],
    ["a URL base", value => new URL("x", value)],
    ["a method", value => fetch("http://127.0.0.1:1", { method: `${value} x` })],
    ["an encoding", value => Buffer.from("x", value)],
    ["a Buffer source", value => Buffer.from(Symbol(value))],
    ["an HTTP request header", value => httpRequest("http://127.0.0.1:1", { headers: { [`${value} b`]: "x" } })],
    ["a command argument", value => spawnSync("true", [`${value}\0`])],
    ["a command environment", value => spawnSync("true", [], { env: { SECRET: `${value}\0` } })],
    ["a JSON text", value => JSON.parse(value)],
    ["a pattern", value => new RegExp(`${value}(`)],
  ])("keeps %s the platform refused out of every line", async (_name, use) => {
    const value = "shortsecret";
    const error = await (async () => use(value))().catch(error => error);
    expect(error).toBeInstanceOf(Error);
    const wrapped = new Error("What failed", faultCause(new Error("outer", { cause: error })));
    for (const text of [faultLine(error), failureText(error), failureText(wrapped), inspect(wrapped, { depth: 9 })]) {
      expect(text).not.toContain(value);
      expect(text).not.toBe("none");
    }
  });

  // The log is public, so this is the boundary: none of these may reach a line.
  const opaque = "Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MEFCQ0RFRkdISUo";
  const hex = "0123456789abcdef0123456789abcdef";
  const account = { type: "service_account", project_id: "example-project", private_key_id: hex,
    private_key: "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----\n", client_email: "deploy@example-project.iam.gserviceaccount.com" };
  it.each([
    ["a bearer token", `refused authorization: Bearer ${opaque}`, [opaque]],
    ["a short bearer token", "refused Bearer abc.def", ["abc.def"]],
    ["a JWT", "token eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlMTIzNDU2Nzg5", ["eyJ", "c2lnbmF0"]],
    ["a GitHub token", "refused ghp_abcdefghijklmnopqrst0123456789", ["ghp_"]],
    ["a signed URL", `GET https://bucket.example.org/object?X-Amz-Credential=AKIAEXAMPLE&X-Amz-Signature=${hex} refused`, ["AKIA", hex, "X-Amz"]],
    ["URL credentials", "GET https://user:pass@example.org/path refused", ["user:pass"]],
    ["a service account", `bad credential ${JSON.stringify(account)}`, [hex, "BEGIN PRIVATE", "MIIE", "deploy@"]],
    ["a service account fragment", JSON.stringify(account).slice(20, 250).replaceAll("{", ""), [hex, "BEGIN PRIVATE", "MIIE"]],
    ["base64 with slashes", "bad MIIEvQIBADAN/BgkqhkiG9w0/BAQEFAASC", ["MIIE", "BAQE"]],
    ["a later line", `first\n${opaque}`, [opaque]],
    ["secret assignments", "api_key=hunter2&password: two words", ["hunter2", "two", "words"]],
    ["a cookie", "refused Cookie: a=first; b=second", ["first;", "second"]],
    ["another authorization scheme", "refused Authorization: Custom abc def", ["abc", "def"]],
  ])("keeps %s out of every line about a fault", (_name, message, secrets) => {
    const wrapped = new Error("What failed", faultCause(new Error("outer", { cause: new Error(message) })));
    for (const text of [faultLine(new Error(message)), faultLine(Object.assign(new Error(message), { code: "ENOENT" })), failureText(wrapped), inspect(wrapped, { depth: 9 }),
      faultLine({ stderr: `error ${message}`, status: 1 })]) {
      for (const secret of secrets) expect(text).not.toContain(secret);
    }
  });

  it("reports the kind, not the text, of an error that can quote private input", () => {
    const parse = () => { try { JSON.parse("private"); } catch (error) { return error; } };
    const sdk = Object.assign(new Error("private"), { code: "ECONNRESET", config: { headers: { authorization: "private" } } });
    const child = Object.assign(new Error("Command failed: tool private"), { status: 2, stdout: "private", stderr: "" });
    expect([parse(), sdk, child, http(503)].map(faultLine)).toEqual(["SyntaxError", "ECONNRESET", "exit 2", "HTTP 503"]);
  });

  it("names only the category of a fault whose message can quote private input", () => {
    const faults = [http(503), Object.assign(new Error("private"), { code: "ENOENT" }), Object.assign(new Error("private"), { code: 7 }),
      ...["provider-http-refused", "auth/invalid-credential", "private provider text", "https://private.invalid/x"].map(code => Object.assign(new Error("private"), { code })),
      Object.assign(new Error("private"), { status: 2, stderr: "private" }), new TypeError("private"), new (class ReferencedRecordError extends Error {})("private")];
    expect(faults.map(faultKind)).toEqual(["HTTP 503", "ENOENT", "code 7", "provider-http-refused", "auth/invalid-credential", "Error", "Error", "exit 2", "TypeError", "Error"]);
    expect(failureText(new Error("Fixed sentence", kindCause(new Error("private", { cause: new Error("private") }))))).toBe("Fixed sentence; cause: Error");
  });

  it("keeps the first cause through each wrap, and withholds a message that is not ours", () => {
    const first = new Error("step_failed", kindCause(Object.assign(new Error("private"), { code: "ECONNRESET" })));
    const last = new Error("Command refused", kindCause(first));
    expect(failureKind(last)).toBe("Command refused; cause: ECONNRESET");
    expect(failureKind(Object.assign(last, { code: "preflight-refused" }))).toBe("preflight-refused; cause: ECONNRESET");
    expect(failureKind(new Error("dev_target_required"))).toBe("dev_target_required");
    expect(failureKind(new Error("private text for someone@example.org"))).toBe("Error");
  });

  it("names Git's own failure line, and the exit code of a command that named none", () => {
    const git = Object.assign(new Error("Command failed: git show private"), { status: 128,
      stderr: "fatal: path 'config/example.json' exists on disk, but not in 'example'\n" });
    expect(faultLine(git)).toBe("fatal: path 'config/example.json' exists on disk, but not in 'example'");
    expect(faultLine(Object.assign(new Error("Command failed: private"), { status: 3, stderr: "note" }))).toBe("exit 3");
  });

  it("carries a caught error's message, code and cause into the replacing error", () => {
    const missing = Object.assign(new Error("ENOENT: no such file, open 'config/example.json'"), { code: "ENOENT" });
    const replaced = new Error("Could not read it", faultCause(new Error("step two", { cause: missing })));
    expect(failureText(replaced)).toBe("Could not read it; cause: step two; cause: ENOENT: no such file, open 'config/example.json'");
    expect(failureText(new Error("Plain", { cause: new Error("not from faultCause") }))).toBe("Plain");
  });

  it("repeats a JSON read on an unaccepted status and on an unreadable body", async () => {
    const send = vi.fn().mockResolvedValueOnce(new Response(null, { status: 503 })).mockResolvedValueOnce(new Response("{"))
      .mockResolvedValue(Response.json({ ok: 1 }));
    expect(await providerJson("read", send, options())).toEqual({ ok: 1 });
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("applies the same rule without promises, and an absent gcloud resource is final", () => {
    const wait = vi.fn();
    expect(providerCallSync("label", vi.fn().mockImplementationOnce(() => { throw http(503); }).mockReturnValue("ok"), { wait })).toBe("ok");
    expect(wait.mock.calls).toEqual([[2000]]);
    const execute = vi.fn(() => { throw command("ERROR: (gcloud.secrets) NOT_FOUND: Secret version not found"); });
    const log = vi.fn();
    expect(() => providerGcloud(["secrets", "versions", "describe"], {}, execute, { wait, log })).toThrow();
    expect(execute).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toContain("gcloud secrets versions describe, class absent");
  });

  it("writes one answer to stdout from a workflow step", () => {
    const launch = vi.fn().mockReturnValueOnce({ status: 1, stdout: "partial", stderr: secretManager503 }).mockReturnValue({ status: 0, stdout: "answer\n", stderr: "" });
    vi.spyOn(process.stderr, "write").mockReturnValue(true);
    expect(main(["label", "--", "gh", "api", "path"], launch, { wait: () => {} })).toBe("answer\n");
    expect(launch.mock.calls[1].slice(0, 2)).toEqual(["gh", ["api", "path"]]);
    vi.restoreAllMocks();
    const script = fileURLToPath(new URL("../../scripts/lib/provider-call.mjs", import.meta.url));
    const run = text => spawnSync(process.execPath, [script, "label", "--", "bash", "-c", text], { encoding: "utf8" });
    expect(run("printf answer")).toMatchObject({ status: 0, stdout: "answer" });
    expect(run("echo 'NOT_FOUND: absent' >&2; exit 1")).toMatchObject({ status: ABSENT_EXIT, stdout: "" });
    expect(run("echo 'PERMISSION_DENIED' >&2; echo partial; exit 1")).toMatchObject({ status: 1, stdout: "" });
  });

  it("does not read a rate limit as a permanent request fault", () => {
    expect(permanentFailure("gh: API rate limit exceeded (HTTP 403)")).toBeNull();
    expect(permanentFailure("gh: Resource not accessible by integration (HTTP 403)")).toBe("request");
  });

  it.each([
    ["build", "functions predeploy error: Command terminated with non-zero exit code 2"],
    ["config", "Error: Failed to load function definition from source"],
    ["config", "Request to https://cloudscheduler.googleapis.com/v1/projects/p/jobs/j had HTTP Error: 400, URL cannot be empty"],
    ["permission", "had HTTP Error: 403, Permission denied"],
  ])("ends on a permanent %s failure beside a transient one", (kind, line) => {
    expect(permanentFailure(`had HTTP Error: 503, unavailable\n${line}\n`)).toBe(kind);
  });
});
