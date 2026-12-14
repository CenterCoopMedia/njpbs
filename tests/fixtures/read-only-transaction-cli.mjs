// Runs the read-only Article and Post inventory CLI against the installed
// Firestore SDK. Only the SDK's network reads are replaced: they reject with a
// synthetic error, so the SDK's own lazy transaction start and read-only
// rollback produce the promise shape from #289.
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { runArticlePostInventoryCli } from "../../scripts/inventory-article-posts-read-only.mjs";

const require = createRequire(import.meta.url);
const { Firestore } = require("@google-cloud/firestore");
// The package exports map hides the module; its entry point sits beside it.
const { Transaction } = require(join(dirname(require.resolve("@google-cloud/firestore")), "transaction.js"));

const [cleanupMarker, secret] = process.argv.slice(2);
const reject = async () => {
  const error = new Error(`synthetic SDK failure ${secret}`);
  error.code = 14;
  error.details = { payload: secret };
  throw error;
};
for (const name of ["getSingleFn", "getBatchFn", "getQueryFn"]) Transaction.prototype[name] = reject;

const firestore = new Firestore({ projectId: "njpbs-site", host: "127.0.0.1:9", ssl: false });
process.exitCode = await runArticlePostInventoryCli({
  argv: [],
  env: { GOOGLE_APPLICATION_CREDENTIALS: "/synthetic/adc.json" },
  readCredentialFile: () =>
    JSON.stringify({
      type: "service_account",
      project_id: "njpbs-site",
      client_email: "inventory@example.org",
      private_key_id: "synthetic-key-id",
      private_key: "synthetic-key",
    }),
  openFirestore: async () => ({
    firestore,
    // Cleanup waits a timer turn, after Node would report an orphaned rejection.
    close: async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      writeFileSync(cleanupMarker, "closed");
    },
  }),
  generatedAt: "2026-12-14T00:00:00.000Z",
});
