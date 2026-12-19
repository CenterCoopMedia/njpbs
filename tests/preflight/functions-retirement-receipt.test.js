import { expect, it } from "vitest";
import { retirementProvider } from "../../scripts/retire-cms-functions.mjs";

const scope = { projectId: "njpbs-site", region: "us-central1", codebase: "default" };

it("uses the same credential only on the scoped Google APIs and never puts it in delete arguments", async () => {
  const requests = [], launches = [];
  const provider = retirementProvider(scope, async () => ({ access_token: "synthetic-private-token" }), async (url, options) => {
    requests.push({ url: String(url), ...options });
    return new Response(JSON.stringify(options.method === "DELETE" ? {} : { jobs: [] }));
  }, async (program, args) => { launches.push({ program, args }); });
  await provider.listSchedules();
  await provider.deleteSchedule("projects/njpbs-site/locations/us-central1/jobs/firebase-schedule-oldHandler-us-central1", scope);
  await provider.deleteFunction("oldHandler", scope);
  expect(requests.every(row => row.headers.authorization === "Bearer synthetic-private-token" && row.redirect === "error")).toBe(true);
  expect(requests[1].url).not.toContain("pageSize");
  expect(requests[1].method).toBe("DELETE");
  expect(launches).toEqual([{ program: "npx", args: ["--no-install", "firebase", "functions:delete", "oldHandler", "--project", "njpbs-site", "--region", "us-central1", "--force", "--non-interactive"] }]);
  expect(JSON.stringify(launches)).not.toContain("synthetic-private-token");
});

it.each([
  () => ({ jobs: [], nextPageToken: "repeat" }),
  () => ({ jobs: "partial" }),
  () => ({ jobs: [], unexpected: true }),
  () => ({ jobs: [], nextPageToken: 1 }),
])("refuses malformed or partial Scheduler inventories", body => {
  const provider = retirementProvider(scope, async () => ({ access_token: "synthetic-token" }), async () => new Response(JSON.stringify(body())));
  return expect(provider.listSchedules()).rejects.toThrow("original attempt or provider proof");
});

it("keeps provider failures value-free and rejects a foreign Scheduler deletion", async () => {
  const provider = retirementProvider(scope, async () => ({ access_token: "synthetic-token" }), async () => { throw Error("synthetic-private-body"); }, undefined, async () => {});
  await expect(provider.listSchedules()).rejects.toThrow("Functions retirement original attempt or provider proof is unavailable");
  expect(() => provider.deleteSchedule("projects/foreign-project/locations/us-central1/jobs/firebase-schedule-oldHandler-us-central1")).toThrow();
});
