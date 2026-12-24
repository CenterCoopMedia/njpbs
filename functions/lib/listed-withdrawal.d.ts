export function listedWithdrawalRevision(state: unknown): number;
export function validWithdrawalRevisions(state: unknown): boolean;
export function outputWithdrawalDelta(context: unknown, receipt: unknown, output: string): number | null;
export function outputWithdrawalPending(context: unknown, receipt: unknown, output: string): boolean;
export function postWithdrawalsCover(context: unknown, receipt: unknown, output: string): boolean;
export function recordWithdrawalsCover(context: unknown, receipt: unknown, output: string): boolean;
export function requiredPostWithdrawalRevision(context: unknown, receipt: unknown, output: string): number | null;
export type DeclaredWithdrawals = {
  revision: number;
  posts: { postId: string; slugs: string[] }[];
  pages: string[];
  links?: string[];
};
export type WithdrawalReader = { recordReaderSha?: string; removesLinks?: boolean };
export function declaredWithdrawals(
  context: unknown,
  receipt: unknown,
  output: string,
  reader?: WithdrawalReader,
): DeclaredWithdrawals | null;
declare const listedWithdrawal: {
  listedWithdrawalRevision: typeof listedWithdrawalRevision;
  validWithdrawalRevisions: typeof validWithdrawalRevisions;
  outputWithdrawalDelta: typeof outputWithdrawalDelta;
  outputWithdrawalPending: typeof outputWithdrawalPending;
  postWithdrawalsCover: typeof postWithdrawalsCover;
  recordWithdrawalsCover: typeof recordWithdrawalsCover;
  requiredPostWithdrawalRevision: typeof requiredPostWithdrawalRevision;
  declaredWithdrawals: typeof declaredWithdrawals;
};
export default listedWithdrawal;
