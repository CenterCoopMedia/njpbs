import { execFile } from "node:child_process";
import { promisify, isDeepStrictEqual } from "node:util";
import { ComponentReceiptError } from "./lib/cms-component-receipt.mjs";
import { readFunctionsDeployInventory } from "./lib/functions-deploy-inventory.mjs";
import { faultCause, httpFault, providerJson } from "./lib/provider-call.mjs";
import { requireRetirementScope } from "./lib/functions-retirement.mjs";

const execute = promisify(execFile);
const refuse = (options) => {
  throw new ComponentReceiptError("Functions retirement original attempt or provider proof is unavailable", options);
};

export function retirementProvider(scope, readToken, fetchImpl = fetch, launch = execute, wait = undefined) {
  scope = requireRetirementScope(scope);
  const request = async (url, pageToken, method = "GET") => {
    const target = new URL(url);
    if (pageToken) target.searchParams.set("pageToken", pageToken);
    if (method === "GET") target.searchParams.set("pageSize", "100");
    try {
      const token = await readToken();
      if (!token || typeof token.access_token !== "string") throw new Error("no Google access token");
      const send = () =>
        fetchImpl(target, {
          method,
          headers: { authorization: `Bearer ${token.access_token}` },
          redirect: "error",
          signal: AbortSignal.timeout(15000),
        });
      if (method === "GET") return await providerJson(`Google ${target.pathname}`, send, { wait });
      const response = await send();
      if (!response.ok) {
        await response.body?.cancel();
        throw httpFault(response);
      }
      return {};
    } catch (error) {
      refuse(faultCause(error));
    }
  };
  return {
    listFunctions: () => readFunctionsDeployInventory(scope.projectId, request, { includeMetadata: true }),
    listSchedules: async () => {
      const jobs = [],
        seen = new Set();
      let pageToken;
      do {
        const body = await request(
          `https://cloudscheduler.googleapis.com/v1/projects/${scope.projectId}/locations/${scope.region}/jobs`,
          pageToken,
        );
        if (
          !body ||
          typeof body !== "object" ||
          !Array.isArray(body.jobs ?? []) ||
          Object.keys(body).some((key) => !["jobs", "nextPageToken"].includes(key)) ||
          (body.nextPageToken !== undefined && typeof body.nextPageToken !== "string")
        )
          refuse();
        jobs.push(...(body.jobs ?? []));
        pageToken = body.nextPageToken;
        if (jobs.length > 5000) refuse();
        if (pageToken && seen.has(pageToken)) refuse();
        seen.add(pageToken);
      } while (pageToken);
      return jobs;
    },
    deleteFunction: (name, selected) => {
      if (!/^[A-Za-z][A-Za-z0-9]{0,62}$/.test(name) || !isDeepStrictEqual(selected, scope)) refuse();
      return launch(
        "npx",
        [
          "--no-install",
          "firebase",
          "functions:delete",
          name,
          "--project",
          selected.projectId,
          "--region",
          selected.region,
          "--force",
          "--non-interactive",
        ],
        { timeout: 300000, maxBuffer: 64 * 1024 },
      );
    },
    deleteSchedule: (name) => {
      const prefix = `projects/${scope.projectId}/locations/${scope.region}/jobs/firebase-schedule-`;
      if (
        !name.startsWith(prefix) ||
        !name.endsWith(`-${scope.region}`) ||
        !/^[A-Za-z][A-Za-z0-9]{0,62}$/.test(name.slice(prefix.length, -(scope.region.length + 1)))
      )
        refuse();
      return request(`https://cloudscheduler.googleapis.com/v1/${name}`, undefined, "DELETE");
    },
  };
}
