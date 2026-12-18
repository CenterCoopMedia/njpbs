import { afterAll, beforeAll, it } from "vitest";
import { doc, setDoc } from "firebase/firestore";
import { admitStaff, expectServerOnly, rulesEnvironment, STAFF_TIERS, staffFirestore } from "./staff-fixture.js";

const paths = ["wordpressArchiveItems/synthetic", "wordpressArchiveItems/synthetic/archiveImportReceipts/staged"];
let environment;

beforeAll(async () => {
  environment = await rulesEnvironment("demo-wordpress-archive-rules");
  await environment.withSecurityRulesDisabled(async context => {
    for (const path of paths) await setDoc(doc(context.firestore(), path), { version: 1 });
    await admitStaff(context.firestore());
  });
}, 20_000);

afterAll(async () => environment?.cleanup());

it("denies direct staging and receipt access for anonymous", async () => {
  await expectServerOnly(environment.unauthenticatedContext().firestore(), paths, { version: 2 });
});
it.each(STAFF_TIERS)("denies direct staging and receipt access for an admitted %s", async tier => {
  await expectServerOnly(await staffFirestore(environment, tier), paths, { version: 2 });
});
