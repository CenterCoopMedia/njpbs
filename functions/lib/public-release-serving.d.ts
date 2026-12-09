import type { Firestore } from "firebase-admin/firestore";
import type { SelectorReceipt } from "../../packages/content-core/src/public-release-routing";
export function readPublicReleaseSelector(input: {
  firestore: Firestore;
  environment: "production" | "development";
  now?: () => number;
}): Promise<SelectorReceipt>;
