// Functions test group: unit
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { createS3MediaUploader } = require("../../functions/lib/s3-media-upload.js");
const { createAwsRoleCredentialProvider } = require("../../functions/lib/aws-workload-credentials.js");

const stsAnswer = `<AssumeRoleWithWebIdentityResponse xmlns="https://sts.amazonaws.com/doc/2011-06-15/">
<AssumeRoleWithWebIdentityResult><Credentials><AccessKeyId>AKIDEXAMPLE</AccessKeyId>
<SecretAccessKey>example</SecretAccessKey><SessionToken>example</SessionToken>
<Expiration>2099-01-01T00:00:00Z</Expiration></Credentials></AssumeRoleWithWebIdentityResult>
</AssumeRoleWithWebIdentityResponse>`;
const partsAnswer = `<ListPartsResult><IsTruncated>false</IsTruncated><Part><PartNumber>1</PartNumber>
<ETag>"part"</ETag><Size>5</Size><ChecksumSHA256>sum</ChecksumSHA256></Part></ListPartsResult>`;

let server;
let answerSignIn;
let signIns;

beforeEach(async () => {
  signIns = 0;
  server = createServer((req, res) => {
    req.resume();
    if (req.method === "GET") return res.end(partsAnswer);
    signIns += 1;
    answerSignIn(res);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  vi.stubEnv("AWS_ENDPOINT_URL_STS", origin);
  vi.stubEnv("AWS_ENDPOINT_URL_S3", origin);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

it.each([
  ["never answers", () => {}],
  ["stops after the response headers", (res) => res.writeHead(200, { "content-length": "999" }).write("<")],
])("fails every waiting request when a sign-in %s, then signs in again", async (_, hang) => {
  answerSignIn = hang;
  const log = { error: vi.fn() };
  const uploader = createS3MediaUploader(
    { region: "us-east-2", audience: "example" },
    {
      createAwsRoleCredentialProviderFn: (config) =>
        createAwsRoleCredentialProvider(config, { log, fetchImpl: async () => new Response("google-token") }),
    },
  );
  const source = { roleArn: "arn:aws:iam::123456789012:role/example", bucket: "example-bucket" };
  const session = { objectKey: "objects/example.mp4", s3UploadId: "upload" };

  const startedAt = Date.now();
  let settled = false;
  const waiting = Promise.allSettled([uploader.listParts(source, session), uploader.listParts(source, session)]);
  void waiting.then(() => (settled = true));
  let elapsed = 0;
  while (!settled && elapsed < 60_000 && Date.now() - startedAt < 4_000) {
    if (signIns > 0) {
      await vi.advanceTimersByTimeAsync(250);
      elapsed += 250;
    }
    await new Promise((resolve) => setImmediate(resolve));
  }

  expect(settled).toBe(true);
  // With the 5 s Google token read, this stays inside a 30 s function timeout.
  expect(elapsed).toBeLessThanOrEqual(25_000);
  for (const result of await waiting) expect(result.reason).toMatchObject({ status: 503 });
  expect(log.error).toHaveBeenCalledExactlyOnceWith(
    "AWS sign-in failed",
    expect.objectContaining({ step: "aws_sts", errorName: "TimeoutError" }),
  );

  vi.useRealTimers();
  answerSignIn = (res) => res.end(stsAnswer);
  await expect(uploader.listParts(source, session)).resolves.toMatchObject([{ partNumber: 1 }]);
});
