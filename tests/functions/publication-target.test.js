// Functions test group: unit
import { describe, expect, it } from "vitest";
import { deploymentPublicationTarget, publicationTarget } from "../../functions/lib/publication-target";

const demo = { projectId: "demo-njpbs" };
const loopback = "127.0.0.1:8080";

describe("deploymentPublicationTarget", () => {
  it("uses the configured target, and production when none is set", () => {
    expect(deploymentPublicationTarget(demo, {})).toBe(publicationTarget("production"));
    expect(deploymentPublicationTarget(demo, { CMS_DEPLOYMENT_ENVIRONMENT: "development" })).toBe(
      publicationTarget("development"),
    );
  });

  it("gives the local emulator the production-shaped target", () => {
    expect(
      deploymentPublicationTarget(demo, { CMS_DEPLOYMENT_ENVIRONMENT: "emulator", FIRESTORE_EMULATOR_HOST: loopback }),
    ).toBe(publicationTarget("production"));
  });

  it.each([
    ["a real project", { projectId: "njpbs-site" }, loopback],
    ["a demo project off the loopback emulator", demo, "firestore.example.org:8080"],
    ["a demo project with no emulator", demo, undefined],
  ])("refuses the emulator name for %s", (_label, firestore, host) => {
    const env = { CMS_DEPLOYMENT_ENVIRONMENT: "emulator", ...(host ? { FIRESTORE_EMULATOR_HOST: host } : {}) };
    expect(() => deploymentPublicationTarget(firestore, env)).toThrow("Invalid publication environment");
  });
});
