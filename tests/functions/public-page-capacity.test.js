// Functions test group: unit
import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";

it.each([
  ["public Page reader", "public-content.js", "cmsGetPublicPage", { minInstances: 0, memory: 1024 }],
  ["staff save", "save.js", "cmsSaveContent", { memory: 512 }],
  ["scheduled publish", "scheduled-publish.js", "onScheduledPublish", { memory: 512 }],
  ["lifecycle change", "lifecycle-transition.js", "cmsTransitionContent", { memory: 512 }],
  ["public video withdrawal after a Post change", "source-video-publication.js", "onPublicVideoPostWithdrawal", { memory: 512 }],
])("gives the %s its memory in production and development", (_name, file, name, expected) => {
  const capacities = Object.fromEntries(["production", "development"].map(environment => {
    // Separate processes exercise deployment-time options without a CommonJS cache.
    const result = spawnSync(process.execPath, ["-e", `
      const { ${name} } = require("./functions/${file}");
      process.stdout.write(JSON.stringify({
        minInstances: ${name}.__endpoint.minInstances,
        memory: ${name}.__endpoint.availableMemoryMb,
      }));
    `], {
      cwd: new URL("../../", import.meta.url),
      env: { ...process.env, CMS_DEPLOYMENT_ENVIRONMENT: environment,
        GCLOUD_PROJECT: environment === "production" ? "njpbs-site" : "njpbs-site-dev",
        FUNCTIONS_EMULATOR: "false" },
      encoding: "utf8",
      timeout: 5_000,
    });
    expect(result.status, result.stderr).toBe(0);
    return [environment, JSON.parse(result.stdout)];
  }));
  expect(capacities).toMatchObject({ production: expected, development: expected });
});
