import { afterAll, beforeAll, it } from "vitest";
import { doc, setDoc } from "firebase/firestore";
import { admitStaff, expectServerOnly, rulesEnvironment, STAFF_TIERS, staffFirestore } from "./staff-fixture.js";

let environment;
const paths = ["cmsDatasetUses/synthetic-use", "cmsDatasetRefreshJobs/synthetic-job", "cmsDatasetRefreshJobs/synthetic-job/owners/synthetic-owner", "cmsDatasets/synthetic", "cmsDatasets/synthetic/releases/september",
  "cmsDatasets/synthetic/releases/september/revisions/1", "cmsDatasets/synthetic/requests/synthetic-request"];
beforeAll(async () => {
  environment = await rulesEnvironment("demo-datasets-rules");
  await environment.withSecurityRulesDisabled(async context => {
    for (const path of paths) await setDoc(doc(context.firestore(), path), { private: "Synthetic rights evidence" });
    await admitStaff(context.firestore());
  });
}, 20_000);
afterAll(async () => environment?.cleanup());
it("refuses every direct dataset read and write for anonymous", async () => {
  await expectServerOnly(environment.unauthenticatedContext().firestore(), paths);
});
it.each(STAFF_TIERS)("refuses every direct dataset read and write for an admitted %s", async tier => {
  await expectServerOnly(await staffFirestore(environment, tier), paths);
});
