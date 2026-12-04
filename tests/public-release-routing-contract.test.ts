import { expect, it } from "vitest";
import protocol from "../functions/lib/public-release-pair.js";
import { parseSelectorReceipt } from "../packages/content-core/src/public-release-routing";
import { releaseSelector } from "./helpers/private-public-release-pair.js";

it("keeps Worker receipt parsing strict and compatible with the Node selector contract", () => {
  const selector = releaseSelector();
  expect(parseSelectorReceipt({ environment: "development", selector, readStartedAt: 1 }, "development").selector)
    .toEqual(protocol.parseStoredPublicReleaseSelector(selector));
  for (const key of Object.keys(selector)) {
    const invalid: any = structuredClone(selector); delete invalid[key];
    expect(() => parseSelectorReceipt({ environment: "development", selector: invalid, readStartedAt: 1 }, "development")).toThrow();
  }
  for (const patch of [{ epoch: 0 }, { schemaVersion: 1 }, { state: "deploying" }, { extra: true },
    { activeCommitSha: "b".repeat(40) }, { recoveryPair: selector.selectedPair },
    { contentHead: { ...selector.contentHead, extra: true } }, { selectedPair: { ...selector.selectedPair, commitSha: [selector.activeCommitSha] } }]) {
    expect(() => parseSelectorReceipt({ environment: "development", selector: { ...selector, ...patch }, readStartedAt: 1 }, "development")).toThrow();
  }
});

