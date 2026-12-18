import { afterAll, beforeAll, it } from "vitest";
import { doc, setDoc } from "firebase/firestore";
import { LIVE_PRODUCTION_COLLECTION } from "../../packages/content-core/src/live-production";
import { admitStaff, expectServerOnly, rulesEnvironment, STAFF_TIERS, staffFirestore } from "./staff-fixture.js";

let environment;
const paths = [
  `${LIVE_PRODUCTION_COLLECTION}/fixture-session`,
  `${LIVE_PRODUCTION_COLLECTION}/fixture-session/banners/fixture-banner`,
  `${LIVE_PRODUCTION_COLLECTION}/fixture-session/mappings/3`,
  `${LIVE_PRODUCTION_COLLECTION}/fixture-session/commands/fixture-command`,
  `${LIVE_PRODUCTION_COLLECTION}/fixture-session/commands/fixture-command/receipts/fixture-receipt`,
  `${LIVE_PRODUCTION_COLLECTION}/fixture-session/observations/7`,
  `${LIVE_PRODUCTION_COLLECTION}/fixture-session/audit/fixture-event`,
];
const changed = { private: "Changed synthetic text" };

beforeAll(async () => {
  environment = await rulesEnvironment("demo-live-production");
  await environment.withSecurityRulesDisabled(async context => {
    for (const path of paths) await setDoc(doc(context.firestore(), path), { private: "Synthetic studio text" });
    await admitStaff(context.firestore());
  });
}, 20_000);
afterAll(async () => { await environment?.cleanup(); });

it("keeps every production path server-only for anonymous", async () => {
  await expectServerOnly(environment.unauthenticatedContext().firestore(), paths, changed);
});
it.each(STAFF_TIERS)("keeps every production path server-only for an admitted %s", async tier => {
  await expectServerOnly(await staffFirestore(environment, tier), paths, changed);
});
