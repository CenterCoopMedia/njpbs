"use strict";

const logger = require("firebase-functions/logger");
const { fromWebToken } = require("@aws-sdk/credential-providers");
const { SIGN_IN_CLIENT_CONFIG, SIGN_IN_MS, withinLimit } = require("./cloud-client-limits");
const { safeStorageDiagnostic } = require("./source-original-state");

const METADATA_IDENTITY_URL =
  "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity";
const MAX_IDENTITY_TOKEN_BYTES = 32 * 1024;

// The message reaches staff. The cause goes to the log and not on the error: the
// SDK would read a timeout there and repeat the whole sign-in for each attempt.
class AwsSignInError extends Error {
  constructor() {
    super("Video storage is not available right now. Try again.");
    this.name = "AwsSignInError";
    this.status = 503;
  }
}

async function readGoogleIdentityToken(audience, deps = {}) {
  if (typeof audience !== "string" || !audience.trim() || audience.length > 512) {
    throw new Error("AWS workload identity audience is not configured");
  }
  const fetchImpl = deps.fetchImpl ?? fetch;
  const response = await fetchImpl(
    `${METADATA_IDENTITY_URL}?audience=${encodeURIComponent(audience)}&format=full&licenses=FALSE`,
    {
      headers: { "Metadata-Flavor": "Google" },
      signal: AbortSignal.timeout(5_000),
    },
  );
  if (!response.ok) {
    throw new Error("Google workload identity token request failed");
  }
  const token = (await response.text()).trim();
  if (!token || Buffer.byteLength(token, "utf8") > MAX_IDENTITY_TOKEN_BYTES) {
    throw new Error("Google workload identity token response is invalid");
  }
  return token;
}

function failedAt(step) {
  return (error) => {
    error.signInStep = step;
    throw error;
  };
}

async function createAwsRoleCredentials({ roleArn, audience, region }, deps = {}) {
  const webIdentityToken = await readGoogleIdentityToken(audience, deps).catch(failedAt("google_token"));
  const provider = (deps.fromWebTokenFn ?? fromWebToken)({
    roleArn,
    roleSessionName: "boardwalk-source-media",
    webIdentityToken,
    clientConfig: { ...SIGN_IN_CLIENT_CONFIG, region },
  });
  return withinLimit(provider(), SIGN_IN_MS, "AWS STS did not answer").catch(failedAt("aws_sts"));
}

function createAwsRoleCredentialProvider(config, deps = {}) {
  let cached = null;
  let pending = null;
  return async () => {
    const expiresAt = cached?.expiration instanceof Date ? cached.expiration.valueOf() : 0;
    if (cached && expiresAt > Date.now() + 5 * 60 * 1000) return cached;
    if (!pending) {
      pending = createAwsRoleCredentials(config, deps)
        .then((credentials) => {
          cached = credentials;
          return credentials;
        })
        .catch((error) => {
          (deps.log ?? logger).error("AWS sign-in failed", { step: error.signInStep, ...safeStorageDiagnostic(error) });
          throw new AwsSignInError();
        })
        .finally(() => {
          pending = null;
        });
    }
    return pending;
  };
}

module.exports = {
  MAX_IDENTITY_TOKEN_BYTES,
  METADATA_IDENTITY_URL,
  createAwsRoleCredentialProvider,
  createAwsRoleCredentials,
  readGoogleIdentityToken,
};
