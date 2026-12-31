#!/usr/bin/env node
import { developmentInstallAccess } from "./lib/development-install-credentials.mjs";
import { httpFault, permanentFault, readBackWrite } from "./lib/provider-call.mjs";

const expected = process.env.DEPLOY_SHA;
if (!/^[0-9a-f]{40}$/.test(expected ?? "")) {
  throw new Error("DEPLOY_SHA is not a full revision");
}
const origin = process.env.CMS_TARGET_ADMIN_ORIGIN;
if (!origin) throw new Error("CMS_TARGET_ADMIN_ORIGIN is not set");
const development = process.env.CMS_TARGET === "development";
const environment = development ? "Development" : "Production";
const token = "the adminAccess token of CMS_PREVIEW_SMOKE_CREDENTIAL";

// The dev Admin stays behind Access and admits the service token of the signed-in smoke.
function developmentAccess() {
  try {
    return developmentInstallAccess(JSON.stringify(JSON.parse(process.env.CMS_PREVIEW_SMOKE_CREDENTIAL).adminAccess));
  } catch {
    // The parse error can quote the credential.
    throw new Error(`Cannot read ${token}`);
  }
}
const access = development ? developmentAccess() : {};

async function readRevision() {
  const response = await fetch(`${origin}/admin-status.json`, {
    method: "GET",
    // Access answers a refused token with a redirect to its sign-in page. Production answers one until its shell is public.
    redirect: development ? "manual" : "error",
    cache: "no-store",
    headers: {
      accept: "application/json",
      "cache-control": "no-cache",
      pragma: "no-cache",
      ...access,
    },
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) {
    const fault = httpFault(response);
    if (development && [301, 302, 303, 307, 401, 403].includes(response.status))
      fault.message = `The dev Admin refused ${token}: ${fault.message}`;
    throw fault;
  }
  const body = await response.json();
  const schema = body?.schemaVersion;
  return (schema === 1 || schema === 2) && body?.environment === environment && body?.status === "current"
    ? { revision: body?.build?.revision }
    : { error: `Admin status is not the current ${environment} build` };
}

let lastError = "Admin status was not read";
try {
  await readBackWrite("Admin Pages revision", async () => {
    // A failed read is read again, as an answer with another revision is; each new reason is logged.
    // A refused request (a 4xx other than 408, 425 or 429) is a definite answer and ends the readback.
    const { revision, error } = await readRevision().catch((failure) => {
      if (permanentFault(failure)) throw failure;
      return { error: failure instanceof Error ? failure.message : "Admin status could not be read" };
    });
    if (revision === expected) return revision;
    const reason = error ?? `live Admin revision ${revision || "missing"} != ${expected}`;
    if (reason !== lastError) process.stderr.write(`Admin Pages revision: ${reason}\n`);
    lastError = reason;
    return undefined;
  });
  process.stdout.write(`live Admin revision ${expected}\n`);
} catch (error) {
  throw new Error(`${error.message}; last read: ${lastError}`);
}
