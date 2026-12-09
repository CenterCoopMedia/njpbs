#!/usr/bin/env node

import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { failureText, providerCall, providerWrite } from "./lib/provider-call.mjs";

const CLOUDFLARE_API = "https://api.cloudflare.com/client/v4";
const ADMIN_DOMAIN = "admin.njpbs.org";
const POLICY_NAME = "Public Admin authentication shell";

function cloudflareRequest(fetchFn, apiToken, url, init = {}, options = {}) {
  return providerCall(
    `Cloudflare Access ${init.method ?? "GET"}`,
    () => cloudflareTransport(fetchFn, apiToken, url, init),
    options,
  );
}

async function cloudflareTransport(fetchFn, apiToken, url, init) {
  const response = await fetchFn(url, {
    ...init,
    headers: {
      authorization: `Bearer ${apiToken}`,
      "content-type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || body?.success !== true) {
    const detail = Array.isArray(body?.errors)
      ? body.errors
          .map((error) => error?.message)
          .filter(Boolean)
          .join("; ")
      : "";
    throw Object.assign(
      new Error(`Cloudflare Access request failed (${response.status})${detail ? `: ${detail}` : ""}`),
      response.ok ? {} : { response },
    );
  }
  return body.result;
}

export async function configureAdminPublicShell({ accountId, apiToken, fetchFn = fetch, wait } = {}) {
  if (!/^[a-f0-9]{32}$/.test(accountId ?? "")) {
    throw new Error("CLOUDFLARE_ACCOUNT_ID is invalid");
  }
  if (typeof apiToken !== "string" || apiToken.trim().length < 20) {
    throw new Error("CLOUDFLARE_API_TOKEN is missing or invalid");
  }

  const accountUrl = `${CLOUDFLARE_API}/accounts/${accountId}`;
  const applications = await cloudflareRequest(
    fetchFn,
    apiToken,
    `${accountUrl}/access/apps?per_page=100`,
    {},
    { wait },
  );
  const matches = Array.isArray(applications)
    ? applications.filter(
        (application) =>
          application?.type === "self_hosted" &&
          [
            application?.domain,
            ...(Array.isArray(application?.self_hosted_domains) ? application.self_hosted_domains : []),
          ].some((domain) => domain?.toLowerCase() === ADMIN_DOMAIN),
      )
    : [];
  if (matches.length !== 1 || typeof matches[0]?.id !== "string") {
    throw new Error(
      `Expected one self-hosted Cloudflare Access application for ${ADMIN_DOMAIN}; found ${matches.length}`,
    );
  }

  const application = matches[0];
  const policiesUrl = `${accountUrl}/access/apps/${application.id}/policies`;
  const namedPolicy = async () => {
    const policies = await cloudflareRequest(fetchFn, apiToken, `${policiesUrl}?per_page=100`, {}, { wait });
    return Array.isArray(policies) ? policies.find((policy) => policy?.name === POLICY_NAME) : undefined;
  };
  const existing = await namedPolicy();
  const payload = {
    name: POLICY_NAME,
    decision: "bypass",
    precedence: 1,
    include: [{ everyone: {} }],
    exclude: [],
    require: [],
  };
  const method = existing?.id ? "PUT" : "POST";
  // A lost creation is recovered by the policy name, before its fields show: a repeated POST would add a second
  // policy. An update is repeated until the policy shows its fields.
  const written = await providerWrite(
    `Cloudflare Access ${method} ${POLICY_NAME}`,
    () =>
      cloudflareTransport(fetchFn, apiToken, existing?.id ? `${policiesUrl}/${existing.id}` : policiesUrl, {
        method,
        body: JSON.stringify(payload),
      }),
    async () => {
      const policy = await namedPolicy();
      return policy?.decision === payload.decision &&
        policy.precedence === payload.precedence &&
        isDeepStrictEqual(policy.include, payload.include) &&
        !policy.exclude?.length &&
        !policy.require?.length
        ? policy
        : undefined;
    },
    { wait, landed: existing?.id ? undefined : namedPolicy },
  );

  return {
    applicationId: application.id,
    policyId: written.id ?? existing?.id ?? null,
    operation: existing?.id ? "updated" : "created",
  };
}

async function main() {
  const result = await configureAdminPublicShell({
    accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
    apiToken: process.env.CLOUDFLARE_API_TOKEN,
  });
  console.log(`Cloudflare Access ${result.operation} the public Admin authentication shell policy.`);
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(failureText(error));
    process.exitCode = 1;
  });
}
