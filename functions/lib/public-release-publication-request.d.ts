import type { Firestore, Transaction, DocumentReference } from "firebase-admin/firestore";
import type { PublicReleaseSelector } from "../../packages/content-core/src/public-release";
export type PairPublicationRequest = Readonly<{ operationId: string; queueRef: DocumentReference; selector: PublicReleaseSelector;
  replay: Readonly<{ action: unknown; before: Record<string, unknown> | null; after: Record<string, unknown>; metadata: Record<string, unknown> }> | null;
  write(input: { historyRef: DocumentReference; version: number; metadata: Record<string, unknown> }): void }>;
export function preparePairPublicationRequestInTransaction(input: { firestore: Firestore; transaction: Transaction;
  endpoint: "save" | "transition"; actorUid: string; body: Record<string, unknown>;
  collection: "cmsPages" | "cmsPosts"; documentId: string }): Promise<PairPublicationRequest | null>;
export function readPendingPairWithdrawalInTransaction(input: unknown): Promise<never>;
