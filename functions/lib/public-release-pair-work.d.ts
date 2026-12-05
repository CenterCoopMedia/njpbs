import type { Firestore } from "firebase-admin/firestore";
import type { PublicReleasePair, PublicReleasePairReference } from "../../packages/content-core/src/public-release";
export type PairTaskInput = Readonly<{
  kind: "accepted" | "qualification" | "recovery";
  sourceOperationId: string;
  sourceVersion: number;
  snapshotDigest: string;
  contextSequence: number;
  inputManifestDigest: string;
}>;
export type PairTaskIdentity = PairTaskInput & Readonly<{ schemaVersion: 2; pair: PublicReleasePairReference }>;
export function assertPrivatePairResources(pair: PublicReleasePair): void;
export function publicReleasePairPath(pairId: string): string;
export function assertPublicReleasePairDatabase(firestore: Firestore, pair: PublicReleasePair): void;
