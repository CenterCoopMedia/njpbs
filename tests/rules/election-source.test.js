import { afterAll, beforeAll, it } from "vitest";
import { doc, setDoc } from "firebase/firestore";
import { admitStaff, expectServerOnly, rulesEnvironment, STAFF_TIERS, staffFirestore } from "./staff-fixture.js";

let environment;
const paths = ["cmsElectionResultConnections/synthetic", "cmsElectionResultConnections/synthetic/publications/1",
  "cmsElectionResultConnections/synthetic/configurations/1", "cmsElectionResultEditorialOwners/synthetic"];
const forged = { paused: false, lastGoodDigest: "forged" };
beforeAll(async () => {
  environment = await rulesEnvironment("demo-election-source-rules");
  await environment.withSecurityRulesDisabled(async context => {
    for (const path of paths) await setDoc(doc(context.firestore(), path), { lastGoodDigest: "synthetic", paused: false });
    await admitStaff(context.firestore());
  });
}, 20_000);
afterAll(async () => environment?.cleanup());
it("refuses direct connection reads and writes for anonymous", async () => {
  await expectServerOnly(environment.unauthenticatedContext().firestore(), paths, forged);
});
it.each(STAFF_TIERS)("refuses direct connection reads and writes for an admitted %s", async tier => {
  await expectServerOnly(await staffFirestore(environment, tier), paths, forged);
});
