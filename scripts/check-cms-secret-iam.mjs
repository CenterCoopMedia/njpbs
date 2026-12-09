#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve } from "node:path";
import {
  loadFunctionSource,
  functionDeployManifest,
  readFunctionsDeployInventory,
  requestDeploymentInventory,
  FunctionsDeployInventoryError,
} from "./lib/functions-deploy-inventory.mjs";
import { cmsTarget } from "./lib/cms-target.mjs";
import { failureText, faultCause, providerGcloud, providerJson } from "./lib/provider-call.mjs";

const PROJECT = cmsTarget().projectId;
const DEPLOY_ACCOUNT = process.env.FIREBASE_DEPLOY_SERVICE_ACCOUNT ?? "";
const EMAIL = /^[a-z0-9-]+@[a-z0-9.-]+\.gserviceaccount\.com$/;

// Use the SDK's discovery metadata, including lazy exports and generated
// optional bindings. Commented exports and development-only secrets stay out.
export function secretRequirements(source, projectNumber) {
  if (!/^[1-9][0-9]*$/.test(projectNumber))
    throw new FunctionsDeployInventoryError("Invalid project number for runtime secret IAM");
  functionDeployManifest(Object.keys(source), source);
  const requirements = new Map();
  for (const [name, fn] of Object.entries(source)) {
    // Firebase serializes SDK ResetValue instances as null (platform default).
    const endpoint = JSON.parse(JSON.stringify(fn.__endpoint));
    const secrets = endpoint.secretEnvironmentVariables ?? [];
    if (!Array.isArray(secrets)) throw new FunctionsDeployInventoryError(`Invalid secret bindings for ${name}`);
    const runtime =
      endpoint.serviceAccountEmail ??
      (endpoint.platform === "gcfv2"
        ? `${projectNumber}-compute@developer.gserviceaccount.com`
        : `${PROJECT}@appspot.gserviceaccount.com`);
    if (typeof runtime !== "string" || !EMAIL.test(runtime))
      throw new FunctionsDeployInventoryError(`Unresolved runtime identity for ${name}`);
    for (const secret of secrets) {
      if (
        !secret ||
        !/^[A-Za-z_][A-Za-z0-9_]*$/.test(secret.key) ||
        (secret.secret !== undefined && secret.secret !== secret.key) ||
        (secret.projectId !== undefined && ![PROJECT, projectNumber].includes(secret.projectId))
      ) {
        throw new FunctionsDeployInventoryError(`Invalid secret binding for ${name}`);
      }
      if (!requirements.has(secret.key)) requirements.set(secret.key, new Set());
      requirements.get(secret.key).add(runtime);
    }
  }
  if (!requirements.size) throw new FunctionsDeployInventoryError("No deployed Functions secret bindings found");
  return requirements;
}

function gcloud(args) {
  try {
    return providerGcloud(args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30000 }).trim();
  } catch (error) {
    throw new FunctionsDeployInventoryError(
      `Could not read CMS IAM metadata: gcloud ${args.join(" ")}`,
      faultCause(error),
    );
  }
}

export function checkSecretIam(requirements, readPolicy, deployAccount = DEPLOY_ACCOUNT) {
  // Report every missing binding in one refusal; a fresh project lacks all of them.
  const missing = [];
  for (const [secret, runtimes] of requirements) {
    let policy;
    try {
      policy = JSON.parse(readPolicy(secret));
    } catch (error) {
      throw new FunctionsDeployInventoryError(`Could not read IAM policy for secret ${secret}`, faultCause(error));
    }
    if (!policy || typeof policy !== "object" || Array.isArray(policy) || !Array.isArray(policy.bindings ?? []))
      throw new FunctionsDeployInventoryError(`Invalid IAM policy for secret ${secret}`);
    const needs = [
      [deployAccount, ["roles/secretmanager.viewer", "roles/secretmanager.admin"]],
      ...[...runtimes].map((runtime) => [runtime, ["roles/secretmanager.secretAccessor"]]),
    ];
    for (const [account, roles] of needs) {
      if (
        !(policy.bindings ?? []).some(
          (binding) =>
            roles.includes(binding?.role) &&
            !binding.condition &&
            Array.isArray(binding.members) &&
            binding.members.includes(`serviceAccount:${account}`),
        )
      ) {
        missing.push(
          `Secret ${secret} needs an unconditional ${roles.join(" or ")} binding for ${account === deployAccount ? "the configured deploy identity" : "its declared runtime identity"}`,
        );
      }
    }
  }
  if (missing.length) {
    throw new FunctionsDeployInventoryError(
      `${missing.join("; ")}. Explicit provision-config grants each binding (docs/cms/functions-deploy.md#development-project-setup)`,
    );
  }
}

// Firebase uses the declared Gen 2 runtime identity for its Eventarc trigger,
// falling back to Compute Engine's default account. See docs/cms/functions-deploy.md#event-trigger-iam.
export function eventTriggerRequirements(source, projectNumber) {
  if (!/^[1-9][0-9]*$/.test(projectNumber))
    throw new FunctionsDeployInventoryError("Invalid project number for event trigger IAM");
  return functionDeployManifest(Object.keys(source), source)
    .filter((fn) => fn.platform === "gcfv2" && fn.eventType)
    .map((fn) => {
      const endpoint = JSON.parse(JSON.stringify(source[fn.name].__endpoint));
      const account = endpoint.serviceAccountEmail ?? `${projectNumber}-compute@developer.gserviceaccount.com`;
      if (typeof account !== "string" || !EMAIL.test(account))
        throw new FunctionsDeployInventoryError(`Unresolved event trigger identity for ${fn.name}`);
      return { name: fn.name, region: fn.region, account };
    });
}

function eventPolicy(value) {
  try {
    const policy = JSON.parse(value);
    if (!policy || typeof policy !== "object" || Array.isArray(policy) || !Array.isArray(policy.bindings ?? []))
      throw new FunctionsDeployInventoryError("policy has no binding list");
    return policy;
  } catch (error) {
    throw new FunctionsDeployInventoryError("Could not read event trigger IAM policy metadata", faultCause(error));
  }
}

function eventRole(policy, account, role) {
  return (policy.bindings ?? []).some(
    (binding) =>
      binding?.role === role &&
      !binding.condition &&
      Array.isArray(binding.members) &&
      binding.members.includes(`serviceAccount:${account}`),
  );
}

export function checkEventTriggerIam(
  requirements,
  readProjectPolicy,
  readServicePolicy,
  { allowFirstDeploy = false, project = PROJECT } = {},
) {
  const pending = [];
  if (!requirements.length) return pending;
  const projectPolicy = eventPolicy(readProjectPolicy());
  // Check every receiver before looking up invocation grants or reading secrets.
  for (const { name, account } of requirements) {
    if (!eventRole(projectPolicy, account, "roles/eventarc.eventReceiver")) {
      throw new FunctionsDeployInventoryError(
        `Event trigger ${name} needs an unconditional roles/eventarc.eventReceiver binding on ${project} for serviceAccount:${account}`,
      );
    }
  }
  for (const requirement of requirements) {
    if (eventRole(projectPolicy, requirement.account, "roles/run.invoker")) continue;
    const raw = readServicePolicy(requirement);
    if (raw === null && allowFirstDeploy) {
      pending.push(requirement);
      continue;
    }
    const servicePolicy = eventPolicy(raw);
    if (!eventRole(servicePolicy, requirement.account, "roles/run.invoker")) {
      throw new FunctionsDeployInventoryError(
        `Event trigger ${requirement.name} needs an unconditional roles/run.invoker binding for serviceAccount:${requirement.account}`,
      );
    }
  }
  return pending;
}

function readEventServicePolicy(
  { name, region, account },
  { allowFirstDeploy = false, existingNames, postDeploy = false } = {},
) {
  if (allowFirstDeploy) {
    if (!(existingNames instanceof Set) || !existingNames.size)
      throw new FunctionsDeployInventoryError("Complete nonempty Functions inventory required");
    if (!existingNames.has(`projects/${PROJECT}/locations/${region}/functions/${name}`)) return null;
  }
  const service = gcloud([
    "functions",
    "describe",
    name,
    "--gen2",
    `--region=${region}`,
    `--project=${PROJECT}`,
    "--format=value(serviceConfig.service)",
  ]);
  const prefix = `projects/${PROJECT}/locations/${region}/services/`;
  const serviceName = service.startsWith(prefix) ? service.slice(prefix.length) : "";
  if (!/^[a-z][a-z0-9-]{0,62}$/.test(serviceName))
    throw new FunctionsDeployInventoryError(`Could not identify the Cloud Run service for event trigger ${name}`);
  const policy = gcloud([
    "run",
    "services",
    "get-iam-policy",
    serviceName,
    `--region=${region}`,
    `--project=${PROJECT}`,
    "--format=json",
  ]);
  return policy;
}

async function firstDeployFunctionNames() {
  // Keep the full API envelopes: formatted gcloud rows discard unreachable regions.
  const token = gcloud(["auth", "print-access-token"]);
  try {
    const client = {
      request: async ({ url, params }) => {
        const target = new URL(url);
        target.searchParams.set(
          "fields",
          url.includes("/v1/")
            ? "functions(name,labels,eventTrigger),nextPageToken,unreachable"
            : "functions(name,labels,environment,eventTrigger),nextPageToken,unreachable",
        );
        for (const [key, value] of Object.entries(params)) target.searchParams.set(key, value);
        const response = await fetch(target, {
          headers: { Authorization: `Bearer ${token}` },
          redirect: "error",
          signal: AbortSignal.timeout(30_000),
        });
        if (!response.ok) {
          await response.body?.cancel();
          throw Object.assign(new Error(), { response: { status: response.status } });
        }
        return { data: await response.json() };
      },
    };
    const inventory = await readFunctionsDeployInventory(PROJECT, (url, pageToken) =>
      requestDeploymentInventory(client, url, pageToken),
    );
    if (
      !inventory.length ||
      inventory.some(
        (fn) =>
          typeof fn.name !== "string" ||
          !new RegExp(`^projects/${PROJECT}/locations/[a-z]+-[a-z]+\\d/functions/[A-Za-z][A-Za-z0-9-]*$`).test(fn.name),
      )
    )
      throw new FunctionsDeployInventoryError("inventory is empty or names another project");
    return new Set(inventory.map((fn) => fn.name));
  } catch (error) {
    throw new FunctionsDeployInventoryError(
      "Complete nonempty Functions inventory required for first deployment",
      faultCause(error),
    );
  }
}

// The post-deploy step grants invocation on new trigger services. Without this
// permission it fails after Functions deploy, leaving Functions new and Admin old.
const INVOKER_GRANT_PERMISSIONS = ["run.services.getIamPolicy", "run.services.setIamPolicy"];
async function requireInvokerGrantPermission() {
  const token = gcloud(["auth", "print-access-token"]);
  let granted = [],
    fault;
  try {
    granted =
      (
        await providerJson("deploy identity permission test", () =>
          fetch(`https://cloudresourcemanager.googleapis.com/v1/projects/${PROJECT}:testIamPermissions`, {
            method: "POST",
            headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
            body: JSON.stringify({ permissions: INVOKER_GRANT_PERMISSIONS }),
            redirect: "error",
            signal: AbortSignal.timeout(30_000),
          }),
        )
      ).permissions ?? [];
  } catch (error) {
    fault = faultCause(error);
  }
  if (!INVOKER_GRANT_PERMISSIONS.every((permission) => granted.includes(permission))) {
    throw new FunctionsDeployInventoryError(
      `New event trigger services need an invoker grant after deployment; the deploy identity needs ${INVOKER_GRANT_PERMISSIONS.join(" and ")} on ${PROJECT}`,
      fault,
    );
  }
}

function requirePostDeployCredential(project, development) {
  let valid = false,
    fault;
  try {
    const credential = JSON.parse(readFileSync(process.env.GOOGLE_APPLICATION_CREDENTIALS, "utf8"));
    valid = development
      ? DEPLOY_ACCOUNT.endsWith(`@${project}.iam.gserviceaccount.com`) &&
        credential.type === "external_account" &&
        credential.service_account_impersonation_url ===
          `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${DEPLOY_ACCOUNT}:generateAccessToken`
      : credential.type === "service_account" &&
        credential.project_id === project &&
        credential.client_email === DEPLOY_ACCOUNT;
  } catch (error) {
    fault = faultCause(error);
  }
  if (!valid) throw new FunctionsDeployInventoryError("Invalid Firebase IAM read credential", fault);
  process.env.CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE = process.env.GOOGLE_APPLICATION_CREDENTIALS;
}

export async function main(
  sourceRoot = new URL("../", import.meta.url),
  { preDeploy = false, postDeploy = false, development = false } = {},
) {
  if (development && (!postDeploy || preDeploy))
    throw new FunctionsDeployInventoryError("Development supports post-deploy IAM verification only");
  const project = development ? "njpbs-site-dev" : PROJECT;
  if (!EMAIL.test(DEPLOY_ACCOUNT))
    throw new FunctionsDeployInventoryError("Configure FIREBASE_DEPLOY_SERVICE_ACCOUNT as a Google service account");
  if (preDeploy || postDeploy) {
    const head = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: sourceRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    if (!/^[a-f0-9]{40}$/.test(head) || head !== process.env.DEPLOY_SHA)
      throw new FunctionsDeployInventoryError("Event deployment source differs from its pin");
  }
  if (preDeploy) {
    const environment = process.env.CLOUD_PUBLICATION_WAKE_ENVIRONMENT;
    const decision = process.env.CLOUD_PUBLICATION_WAKE_ENABLED;
    if (environment !== cmsTarget().environment || !["true", "false"].includes(decision)) {
      throw new FunctionsDeployInventoryError("An explicit cloud wake decision for the selected target is required");
    }
    const { prepareCloudPublicationWake } = await import("./prepare-cloud-publication-wake.mjs");
    const { default: wakeDeployment } = await import("../functions/lib/cloud-publication-wake-deployment.js");
    const path = new URL("functions/cloud-publication-wake.generated.json", sourceRoot);
    const enabled = decision === "true";
    await prepareCloudPublicationWake({ environment, enabled, path });
    const deployment = wakeDeployment.readCloudPublicationWakeDeployment({ path, env: { GCLOUD_PROJECT: PROJECT } });
    if (!existsSync(path) || deployment.environment !== environment || deployment.enabled !== enabled) {
      throw new FunctionsDeployInventoryError("Cloud wake artifact differs from its selected decision");
    }
  }
  if (postDeploy) {
    // Reuse the key already validated and installed for Firebase, without a
    // second authentication step or persistent gcloud configuration.
    requirePostDeployCredential(project, development);
  } else if (gcloud(["auth", "list", "--filter=status:ACTIVE", "--format=value(account)"]) !== DEPLOY_ACCOUNT) {
    throw new FunctionsDeployInventoryError(`FIREBASE_SERVICE_ACCOUNT must authenticate ${DEPLOY_ACCOUNT}`);
  }
  const read = async (args) => gcloud(args);
  const number = await read(["projects", "describe", project, "--format=value(projectNumber)"]);
  const source = loadFunctionSource(project, sourceRoot);
  const events = eventTriggerRequirements(source, number);
  if (postDeploy) {
    const projectPolicy = await read(["projects", "get-iam-policy", project, "--format=json"]);
    const policies = new Map();
    for (const { name, region, account } of events) {
      const actual =
        (await read([
          "functions",
          "describe",
          name,
          "--gen2",
          `--region=${region}`,
          `--project=${project}`,
          "--format=value(eventTrigger.serviceAccountEmail)",
        ])) || `${number}-compute@developer.gserviceaccount.com`;
      if (actual !== account)
        throw new FunctionsDeployInventoryError(`Event trigger ${name} differs from its selected source identity`);
      if (eventRole(eventPolicy(projectPolicy), account, "roles/run.invoker")) continue;
      const service = await read([
        "functions",
        "describe",
        name,
        "--gen2",
        `--region=${region}`,
        `--project=${project}`,
        "--format=value(serviceConfig.service)",
      ]);
      const prefix = `projects/${project}/locations/${region}/services/`;
      const serviceName = service.startsWith(prefix) ? service.slice(prefix.length) : "";
      if (!/^[a-z][a-z0-9-]{0,62}$/.test(serviceName))
        throw new FunctionsDeployInventoryError(`Could not identify the Cloud Run service for event trigger ${name}`);
      let policy = await read([
        "run",
        "services",
        "get-iam-policy",
        serviceName,
        `--region=${region}`,
        `--project=${project}`,
        "--format=json",
      ]);
      if (!eventRole(eventPolicy(policy), account, "roles/run.invoker")) {
        // A new trigger's service exists only after this deploy, so the release
        // grants the account its reviewed source declares. The binding is additive,
        // so a repeat after a lost answer changes nothing.
        try {
          policy = providerGcloud(
            [
              "run",
              "services",
              "add-iam-policy-binding",
              serviceName,
              `--member=serviceAccount:${account}`,
              "--role=roles/run.invoker",
              "--condition=None",
              `--region=${region}`,
              `--project=${project}`,
              "--format=json",
            ],
            { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30000 },
          );
        } catch (error) {
          throw new FunctionsDeployInventoryError(
            `Could not grant roles/run.invoker on ${serviceName} to serviceAccount:${account} for event trigger ${name}; the deploy identity needs run.services.setIamPolicy`,
            faultCause(error),
          );
        }
        console.log(`Granted roles/run.invoker on ${serviceName} for event trigger ${name}`);
      }
      policies.set(`${name}:${region}`, policy);
    }
    checkEventTriggerIam(
      events,
      () => projectPolicy,
      ({ name, region }) => policies.get(`${name}:${region}`),
      { project },
    );
    console.log(`Verified receiver and invocation IAM after deployment for ${events.length} Functions event triggers`);
    return;
  }
  const existingNames = preDeploy ? await firstDeployFunctionNames() : undefined;
  const pending = checkEventTriggerIam(
    events,
    () => gcloud(["projects", "get-iam-policy", PROJECT, "--format=json"]),
    (requirement) => readEventServicePolicy(requirement, { allowFirstDeploy: preDeploy, existingNames, postDeploy }),
    { allowFirstDeploy: preDeploy },
  );
  if (pending.length) await requireInvokerGrantPermission();
  console.log(
    `Verified event receiver IAM for ${events.length} Functions; ${pending.length} new service invocation grants require post-deploy verification`,
  );
  const requirements = secretRequirements(source, number);
  checkSecretIam(requirements, (secret) =>
    gcloud(["secrets", "get-iam-policy", secret, `--project=${PROJECT}`, "--format=json"]),
  );
  console.log(`Verified deploy and runtime IAM for ${requirements.size} deployed Functions secrets`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [source, mode, ...extra] = process.argv.slice(2);
    if (extra.length || (mode && !["--pre-deploy", "--post-deploy", "--post-deploy-development"].includes(mode))) {
      throw new FunctionsDeployInventoryError("Expected a source root and a supported IAM verification mode");
    }
    await main(source ? pathToFileURL(`${resolve(source)}/`) : undefined, {
      preDeploy: mode === "--pre-deploy",
      postDeploy: mode?.startsWith("--post-deploy"),
      development: mode === "--post-deploy-development",
    });
  } catch (error) {
    console.error(failureText(error));
    process.exitCode = 1;
  }
}
