#!/usr/bin/env node
import { isDevelopmentName } from "./lib/cms-target.mjs";
import { httpFault, permanentFault, readBackWrite } from "./lib/provider-call.mjs";

const expected = process.env.DEPLOY_SHA;
if (!/^[0-9a-f]{40}$/.test(expected ?? "")) {
  throw new Error("DEPLOY_SHA is not a full revision");
}
// The dev Admin admits no service token through Access, so a development run
// reads the commit of the latest dev Pages deployment instead of admin-status.json.
const development = process.env.CMS_TARGET === "development";
const pagesProject = process.env.CMS_TARGET_ADMIN_PAGES ?? "";
if (development && !isDevelopmentName(pagesProject)) {
  throw new Error("CMS_TARGET_ADMIN_PAGES must name the dev Admin Pages project");
}

// A failed or cancelled deployment of this revision is a definite answer: it ends the readback.
class DeploymentEnded extends Error {}

async function readRevision() {
  if (development) {
    const response = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}/pages/projects/${pagesProject}/deployments?env=production&per_page=1`,
      {
        redirect: "error",
        headers: { authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}` },
        signal: AbortSignal.timeout(5000),
      },
    );
    if (!response.ok) throw httpFault(response);
    const latest = (await response.json())?.result?.[0];
    const revision = latest?.deployment_trigger?.metadata?.commit_hash;
    if (revision === expected && ["failure", "canceled"].includes(latest?.latest_stage?.status)) {
      throw new DeploymentEnded(`dev Admin Pages deployment of ${expected} ended ${latest.latest_stage.status}`);
    }
    return latest?.latest_stage?.name === "deploy" && latest.latest_stage.status === "success"
      ? { revision }
      : { error: "dev Admin Pages deployment is not complete" };
  }
  const response = await fetch("https://admin.njpbs.org/admin-status.json", {
    method: "GET",
    redirect: "error",
    cache: "no-store",
    headers: {
      accept: "application/json",
      "cache-control": "no-cache",
      pragma: "no-cache",
    },
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw httpFault(response);
  const body = await response.json();
  const schema = body?.schemaVersion;
  return (schema === 1 || schema === 2) && body?.environment === "Production" && body?.status === "current"
    ? { revision: body?.build?.revision }
    : { error: "Admin status is not the current production build" };
}

const definite = (failure) => (failure instanceof DeploymentEnded ? "deployment" : permanentFault(failure));
let lastError = "Admin status was not read";
try {
  await readBackWrite(
    "Admin Pages revision",
    async () => {
      // A failed read is read again, as an answer with another revision is; each new reason is logged.
      // A refused request (a 4xx other than 408, 425 or 429) or an ended deployment is a definite
      // answer and ends the readback.
      const { revision, error } = await readRevision().catch((failure) => {
        if (definite(failure)) throw failure;
        return { error: failure instanceof Error ? failure.message : "Admin status could not be read" };
      });
      if (revision === expected) return revision;
      const reason = error ?? `live Admin revision ${revision || "missing"} != ${expected}`;
      if (reason !== lastError) process.stderr.write(`Admin Pages revision: ${reason}\n`);
      lastError = reason;
      return undefined;
    },
    { permanent: definite },
  );
  process.stdout.write(`live Admin revision ${expected}\n`);
} catch (error) {
  throw new Error(`${error.message}; last read: ${lastError}`);
}
