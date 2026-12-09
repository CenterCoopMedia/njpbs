import type { PublicReleasePair } from "../../packages/content-core/src/public-release";
import type { PairTaskIdentity } from "./public-release-pair-work";
export const VIEW_PAGE_OUTPUT_LIMIT: 256;
export const VIEW_PAGE_BYTES_LIMIT: number;
export const VIEW_ROOT_BYTES_LIMIT: number;
export const VIEW_OUTPUT_LIMIT: 100000;
export const VIEW_TOTAL_BYTES_LIMIT: number;
export const BODY_BYTES_LIMIT: number;
export type PairViewCursor = Readonly<{ baselineDigest: string; sequence: number; lastDigest: string }>;
export type PairViewOutput = Readonly<{
  path: string;
  status: 200 | 302 | 308 | 410;
  headers: Readonly<Record<string, string>>;
  bodyDigest: string;
  bytes: number;
  objectKey: string;
}>;
export type PairViewPage = Readonly<{
  schemaVersion: 2;
  pairDigest: string;
  taskId: string;
  claimDigest: string;
  index: number;
  outputs: readonly PairViewOutput[];
}>;
export type PairViewNamespaceLink = Readonly<{
  namespace: "/pagefind/" | "/api/v1/content/";
  namespaceRootDigest: string;
  descriptor: Readonly<{ digest: string; key: string; bytes: number }>;
}>;
export type PairViewRoot = Readonly<{
  schemaVersion: 2;
  kind: "private-pair-view";
  pairDigest: string;
  identity: PairTaskIdentity;
  claimDigest: string;
  cursor: PairViewCursor;
  pages: readonly Readonly<{
    index: number;
    digest: string;
    count: number;
    bytes: number;
    firstPath: string;
    lastPath: string;
  }>[];
  outputCount: number;
  outputBytes: number;
  namespaces?: Readonly<{ search: PairViewNamespaceLink; contentFeed: PairViewNamespaceLink }>;
  composite?: Readonly<{
    descriptor: Readonly<{ digest: string; key: string; bytes: number }>;
    memberCount: number;
    memberBytes: number;
  }>;
  catalogImages?: Readonly<{
    descriptor: Readonly<{ digest: string; key: string; bytes: number }>;
    memberCount: number;
    memberBytes: number;
  }>;
}>;
export function isPrivatePairArtifactPath(value: unknown): value is string;
export function comparePrivatePairArtifactPaths(a: string, b: string): -1 | 0 | 1;
export function parseViewIdentity(value: unknown, pair: PublicReleasePair): PairTaskIdentity;
export function publicReleasePairViewPrefix(
  pair: PublicReleasePair,
  identity: PairTaskIdentity,
  claimDigest: string,
): string;
export function publicReleasePairViewObjectKey(
  pair: PublicReleasePair,
  identity: PairTaskIdentity,
  claimDigest: string,
  bodyDigest: string,
): string;
export function parsePublicReleasePairViewOutput(
  value: unknown,
  pair: PublicReleasePair,
  identity: PairTaskIdentity,
  claimDigest: string,
): PairViewOutput;
export function parsePublicReleasePairViewPage(
  value: unknown,
  pair: PublicReleasePair,
  identity: PairTaskIdentity,
  claimDigest: string,
): PairViewPage;
export function parsePublicReleasePairViewCursor(value: unknown, identity: PairTaskIdentity): PairViewCursor;
export function parsePublicReleasePairViewRoot(value: unknown, pair: PublicReleasePair): PairViewRoot;
