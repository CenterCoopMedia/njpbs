// One selection/operation table. Provider and original-attempt state stay in
// their existing adapters. Pair installation remains an explicit separate task.
import { RECEIPT_INPUT_PATHS as INPUT_PATHS } from "./cms-component-receipt.mjs";

// Policy changes have their own immutable input identities.
export const INDEPENDENT_INPUTS = Object.freeze({
  firestoreRules: Object.freeze(["firestore.rules"]),
  firestoreIndexes: Object.freeze(["firestore.indexes.json"]),
  storageRules: Object.freeze(["storage.rules"]),
});

// deploy-cms.mjs records the development renderer's receipt through these.
const rendererReceiptOperations = Object.fromEntries(
  ["start", "complete", "read"].map((operation) => [
    operation,
    { module: "cms-component-receipt.mjs", args: [operation, "--component", "renderer"] },
  ]),
);

export const DEPLOYMENT_COMPONENTS = Object.freeze(
  Object.fromEntries(
    Object.entries({ ...INPUT_PATHS, ...INDEPENDENT_INPUTS }).map(([component, inputPaths]) => [
      component,
      Object.freeze({
        inputPaths,
        configuration: Object.freeze(
          component === "functions"
            ? [
                "firebase.json",
                "firebase.dev.json",
                ".firebaserc",
                "config/functions-deployment.json",
                "config/functions-deployment.development.json",
                "config/functions-configuration.json",
              ]
            : component === "renderer"
              ? ["preview-renderer/wrangler.jsonc", "preview-renderer/wrangler.dev.jsonc"]
              : component === "cmsApi"
                ? ["cms-api/wrangler.jsonc", "cms-api/wrangler.dev.jsonc"]
                : [],
        ),
        operations: Object.freeze(
          Object.fromEntries(
            Object.entries({
              inputs: { args: [] },
              ...(component === "renderer" ? rendererReceiptOperations : {}),
              ...(component === "functions"
                ? {
                    configure: { module: "configure-cms-functions.mjs", args: ["configure"] },
                    "verify-config": { module: "configure-cms-functions.mjs", args: ["verify"] },
                    "verify-deployed-config": { module: "configure-cms-functions.mjs", args: ["verify-deployed"] },
                    "provision-config": { module: "configure-cms-functions.mjs", args: ["provision"] },
                    plan: { module: "cms-release-plan.mjs", args: [] },
                  }
                : component === "cmsApi"
                  ? {
                      plan: { module: "cms-component-receipt.mjs", args: ["plan", "--component", component] },
                    }
                  : {}),
            }).map(([operation, adapter]) => [
              operation,
              Object.freeze({ ...adapter, args: Object.freeze(adapter.args) }),
            ]),
          ),
        ),
      }),
    ]),
  ),
);

export { RECEIPT_INPUT_PATHS } from "./cms-component-receipt.mjs";
