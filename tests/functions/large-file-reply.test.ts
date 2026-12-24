// Functions test group: unit
import { createHash } from "node:crypto";
import { once } from "node:events";
import { request, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { gunzipSync } from "node:zlib";
import express, { type Request, type Response } from "express";
import { afterAll, beforeAll, expect, it } from "vitest";
import reply from "../../functions/lib/large-file-reply.js";

const answer = {
  kind: "background",
  bytes: "",
  // Text that looks like the place of the bytes.
  withdrawn: { revision: 1, posts: [{ postId: "a", slugs: ['"bytes":""'] }], pages: [] },
  status: 200,
  headers: { "content-type": "application/json", "x-njpbs-background-state": "current" },
};
const file = (length: number) => {
  const bytes = Buffer.alloc(length);
  for (let index = 0; index < length; index += 1) bytes[index] = (index * 31 + (index >> 8)) & 255;
  return bytes;
};
let bytes = Buffer.alloc(0);
let sent: Promise<unknown> = Promise.resolve();
let body: Record<string, unknown> = answer;
const app = express();
app.get("/", (req: Request, res: Response) => {
  sent = reply.sendLargeFile(req, res, body, bytes);
  sent.catch(() => {
    if (!res.headersSent) res.status(503).end();
  });
});
const server = app.listen(0, "127.0.0.1");
beforeAll(async () => {
  if (!server.listening) await once(server, "listening");
});
afterAll(() => new Promise((resolve) => server.close(resolve)));

const get = (gzip: boolean) =>
  new Promise<IncomingMessage>((resolve, reject) => {
    request(
      {
        host: "127.0.0.1",
        port: (server.address() as AddressInfo).port,
        headers: gzip ? { "accept-encoding": "gzip" } : {},
      },
      resolve,
    )
      .on("error", reject)
      .end();
  });
async function read(gzip: boolean) {
  const response = await get(gzip);
  const chunks: Buffer[] = [];
  for await (const chunk of response) chunks.push(chunk as Buffer);
  const wire = Buffer.concat(chunks);
  return {
    response,
    size: wire.length,
    text: (response.headers["content-encoding"] === "gzip" ? gunzipSync(wire) : wire).toString(),
  };
}
const digest = (text: string) => createHash("sha256").update(text).digest("hex");

it.each([true, false])("sends the same JSON text as a normal reply (gzip %s)", async (gzip) => {
  for (const length of [
    0,
    1,
    reply.PART_BYTES - 1,
    reply.PART_BYTES,
    reply.PART_BYTES + 1,
    reply.LARGE_FILE_BYTES,
    5_270_347,
    16 * 1024 * 1024,
  ]) {
    bytes = file(length);
    const { response, text, size } = await read(gzip);
    await sent;
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toBe("application/json; charset=utf-8");
    expect(response.headers["content-encoding"]).toBe(gzip ? "gzip" : undefined);
    // With a length the reply is not a stream, so the 10 MB limit for streams does not apply.
    expect(response.headers["transfer-encoding"]).toBeUndefined();
    expect(Number(response.headers["content-length"])).toBe(size);
    expect(response.headers.vary).toBe("Accept-Encoding");
    expect(digest(text), String(length)).toBe(digest(JSON.stringify({ ...answer, bytes: bytes.toString("base64") })));
  }
});

it("refuses an answer of another shape before it sends anything", async () => {
  bytes = file(10);
  for (const wrong of [
    { kind: "record", bytes: "" },
    { status: 200, ...answer },
    { ...answer, bytes: "AA==" },
  ]) {
    body = wrong;
    const { response } = await read(true);
    await expect(sent).rejects.toThrow("Invalid large file reply");
    expect(response.statusCode).toBe(503);
  }
  body = answer;
});

it("stops when the reader leaves", async () => {
  bytes = file(16 * 1024 * 1024);
  const response = await get(false);
  await once(response, "data");
  response.destroy();
  await expect(sent).rejects.toMatchObject({ code: "ERR_STREAM_PREMATURE_CLOSE" });
});
